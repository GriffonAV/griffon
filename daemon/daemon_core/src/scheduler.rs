use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Datelike, Days, Local, NaiveDate, NaiveDateTime, Offset, TimeZone, Utc};
use ipc_protocol::ipc_payload_interface::{
    ScheduleDefinition, ScheduleDto, ScheduleExecutionOutcome, ScheduleExecutionSummary,
    ScheduleIntervalUnit, ScheduleRecurrence,
};
use uuid::Uuid;

const MAX_ARGS_BYTES: usize = 4 * 1024;
const MAX_FUNCTION_BYTES: usize = 256;
const MAX_INTERVAL_MINUTES: u32 = 10_080;
const MAX_INTERVAL_HOURS: u32 = 168;
const WEEKLY_SEARCH_DAYS: u64 = 14;
const MAX_UTC_OFFSET_MS: i64 = 24 * 60 * 60 * 1_000;

pub(crate) type SchedulerError = io::Error;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DueOccurrence {
    pub key: String,
    pub scheduled_at_unix_ms: i64,
}

fn invalid(message: &'static str) -> SchedulerError {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn utc_timestamp(ms: i64) -> Result<DateTime<Utc>, SchedulerError> {
    DateTime::from_timestamp_millis(ms).ok_or_else(|| invalid("Schedule timestamp out of range"))
}

fn local_wall_time(ms: i64, zone: &impl TimeZone) -> Result<NaiveDateTime, SchedulerError> {
    let utc = utc_timestamp(ms)?;
    utc.naive_utc()
        .checked_add_offset(zone.offset_from_utc_datetime(&utc.naive_utc()).fix())
        .ok_or_else(|| invalid("Schedule local time out of range"))
}

fn validate_definition(definition: &ScheduleDefinition) -> Result<(), SchedulerError> {
    if Uuid::from_bytes(definition.plugin_uuid).is_nil() {
        return Err(invalid("A schedule requires a plugin UUID"));
    }
    if definition.function_name.trim().is_empty()
        || definition.function_name.contains('\0')
        || definition.function_name.len() > MAX_FUNCTION_BYTES
    {
        return Err(invalid(
            "Schedule function name must contain 1 to 256 bytes",
        ));
    }
    if serde_json::to_vec(&definition.args)?.len() > MAX_ARGS_BYTES {
        return Err(invalid("Schedule arguments exceed 4 KiB"));
    }
    match &definition.recurrence {
        ScheduleRecurrence::Weekly {
            weekdays,
            hour,
            minute,
        } => {
            let mut seen = [false; 7];
            if weekdays.is_empty() || *hour > 23 || *minute > 59 {
                return Err(invalid("Invalid weekly days or time"));
            }
            for &day in weekdays {
                if !(1..=7).contains(&day) || seen[usize::from(day - 1)] {
                    return Err(invalid(
                        "Weekly weekdays must be unique ISO days from 1 to 7",
                    ));
                }
                seen[usize::from(day - 1)] = true;
            }
            Ok(())
        }
        ScheduleRecurrence::Interval { every, unit } => interval_millis(*every, *unit).map(|_| ()),
    }
}

fn interval_millis(every: u32, unit: ScheduleIntervalUnit) -> Result<i64, SchedulerError> {
    let (maximum, milliseconds) = match unit {
        ScheduleIntervalUnit::Minutes => (MAX_INTERVAL_MINUTES, 60_000),
        ScheduleIntervalUnit::Hours => (MAX_INTERVAL_HOURS, 3_600_000),
    };
    if !(1..=maximum).contains(&every) {
        return Err(invalid("Schedule interval outside the supported range"));
    }
    Ok(i64::from(every) * milliseconds)
}

fn last_interval_index(schedule: &ScheduleDto) -> Option<i64> {
    let (anchor, index) = interval_key_parts(&schedule.last_execution.as_ref()?.occurrence_key)?;
    (anchor == schedule.anchor_unix_ms).then_some(index)
}

fn interval_timestamp(anchor: i64, index: i64, duration: i64) -> Result<i64, SchedulerError> {
    let timestamp = index
        .checked_mul(duration)
        .and_then(|elapsed| anchor.checked_add(elapsed))
        .ok_or_else(|| invalid("Schedule interval timestamp out of range"))?;
    utc_timestamp(timestamp)?;
    Ok(timestamp)
}

fn weekly_key(wall: NaiveDateTime) -> String {
    format!("weekly:{}", wall.format("%Y-%m-%dT%H:%M"))
}

fn weekly_wall_on(day: NaiveDate, weekdays: &[u8], hour: u8, minute: u8) -> Option<NaiveDateTime> {
    if weekdays.contains(&(day.weekday().number_from_monday() as u8)) {
        day.and_hms_opt(u32::from(hour), u32::from(minute), 0)
    } else {
        None
    }
}

fn weekly_run_at(wall: NaiveDateTime, zone: &impl TimeZone) -> Option<i64> {
    zone.from_local_datetime(&wall)
        .earliest()
        .map(|time| time.timestamp_millis())
}

fn next_after(
    schedule: &ScheduleDto,
    after: i64,
    zone: &impl TimeZone,
) -> Result<DueOccurrence, SchedulerError> {
    let after = after.max(schedule.anchor_unix_ms);
    let ScheduleRecurrence::Interval { every, unit } = schedule.definition.recurrence else {
        return next_weekly_after(schedule, after, zone, None);
    };
    let interval = interval_millis(every, unit)?;
    let anchor = schedule.anchor_unix_ms;
    let elapsed = after
        .checked_sub(anchor)
        .ok_or_else(|| invalid("Schedule interval elapsed time out of range"))?;
    let index = (elapsed / interval)
        .max(last_interval_index(schedule).unwrap_or(0))
        .checked_add(1)
        .ok_or_else(|| invalid("Next schedule index out of range"))?;
    Ok(DueOccurrence {
        key: format!("interval:{anchor}:{index}"),
        scheduled_at_unix_ms: interval_timestamp(anchor, index, interval)?,
    })
}

fn next_weekly_after(
    schedule: &ScheduleDto,
    after: i64,
    zone: &impl TimeZone,
    after_wall: Option<NaiveDateTime>,
) -> Result<DueOccurrence, SchedulerError> {
    let ScheduleRecurrence::Weekly {
        weekdays,
        hour,
        minute,
    } = &schedule.definition.recurrence
    else {
        return Err(invalid("Expected a weekly schedule"));
    };
    let lower_bound = last_weekly_wall(schedule).max(after_wall);
    let local_date = local_wall_time(after, zone)?.date();
    let first_day = lower_bound.map_or(local_date, |wall| local_date.max(wall.date()));
    // A selected weekday can fall in a DST gap. Check the following week as well.
    for offset in 0..=WEEKLY_SEARCH_DAYS {
        let day = first_day
            .checked_add_days(Days::new(offset))
            .ok_or_else(|| invalid("Next schedule date out of range"))?;
        if let Some(wall) = weekly_wall_on(day, weekdays, *hour, *minute)
            && lower_bound.is_none_or(|last| wall > last)
            && let Some(next) = weekly_run_at(wall, zone)
            && next > after
        {
            return Ok(DueOccurrence {
                key: weekly_key(wall),
                scheduled_at_unix_ms: next,
            });
        }
    }
    Err(invalid("Could not find the next weekly schedule time"))
}

fn set_pending(schedule: &mut ScheduleDto, occurrence: Option<DueOccurrence>) {
    match occurrence {
        Some(next) => {
            schedule.next_run_unix_ms = Some(next.scheduled_at_unix_ms);
            schedule.next_occurrence_key = Some(next.key);
        }
        None => {
            schedule.next_run_unix_ms = None;
            schedule.next_occurrence_key = None;
        }
    }
}

fn weekly_key_wall(key: &str) -> Option<NaiveDateTime> {
    let wall =
        NaiveDateTime::parse_from_str(key.strip_prefix("weekly:")?, "%Y-%m-%dT%H:%M").ok()?;
    (weekly_key(wall) == key).then_some(wall)
}

fn last_weekly_wall(schedule: &ScheduleDto) -> Option<NaiveDateTime> {
    weekly_key_wall(&schedule.last_execution.as_ref()?.occurrence_key)
}

fn already_claimed(schedule: &ScheduleDto, key: &str) -> bool {
    let Some(last) = &schedule.last_execution else {
        return false;
    };
    if let Some(wall) = weekly_key_wall(key) {
        return weekly_key_wall(&last.occurrence_key).is_some_and(|last| wall <= last);
    }
    last.occurrence_key == key
}

pub(crate) fn due_occurrence(
    schedule: &ScheduleDto,
    now: i64,
) -> Result<Option<DueOccurrence>, SchedulerError> {
    due_in_zone(schedule, now, &Local)
}

fn due_in_zone(
    schedule: &ScheduleDto,
    now: i64,
    zone: &impl TimeZone,
) -> Result<Option<DueOccurrence>, SchedulerError> {
    let Some(next) = schedule
        .next_run_unix_ms
        .filter(|next| schedule.enabled && *next <= now)
    else {
        return Ok(None);
    };
    let key = schedule
        .next_occurrence_key
        .as_deref()
        .ok_or_else(|| invalid("Pending schedule is missing its occurrence key"))?;
    validate_definition(&schedule.definition)?;
    validate_pending(schedule, next, key)?;
    if already_claimed(schedule, key)
        || weekly_key_wall(key).is_some_and(|wall| weekly_run_at(wall, zone) != Some(next))
    {
        return Ok(None);
    }
    Ok(Some(DueOccurrence {
        key: key.into(),
        scheduled_at_unix_ms: next,
    }))
}

fn remap_weekly_pending(
    schedule: &ScheduleDto,
    replacement_after: i64,
    zone: &impl TimeZone,
) -> Result<Option<DueOccurrence>, SchedulerError> {
    if !schedule.enabled
        || !matches!(
            schedule.definition.recurrence,
            ScheduleRecurrence::Weekly { .. }
        )
    {
        return Ok(None);
    }
    let key = schedule
        .next_occurrence_key
        .as_deref()
        .ok_or_else(|| invalid("Pending weekly schedule is missing its occurrence key"))?;
    let wall =
        weekly_key_wall(key).ok_or_else(|| invalid("Invalid pending weekly occurrence key"))?;
    let anchor = schedule.anchor_unix_ms;
    if let Some(next) = weekly_run_at(wall, zone).filter(|next| *next > anchor) {
        return Ok(
            (schedule.next_run_unix_ms != Some(next)).then(|| DueOccurrence {
                key: key.into(),
                scheduled_at_unix_ms: next,
            }),
        );
    }
    // The stored wall minute can disappear in the new zone or now precede
    // the anchor. Keep its calendar position when finding a replacement.
    next_weekly_after(schedule, replacement_after.max(anchor), zone, Some(wall)).map(Some)
}

const MAX_SCHEDULES: usize = 100;
const MAX_OCCURRENCE_KEY_BYTES: usize = 64;
// The GUI detects truncated results with the same limit:
// keep SCHEDULED_MESSAGE_LIMIT_BYTES in gui/src/lib/scheduledResult.ts in sync.
const MAX_MESSAGE_BYTES: usize = 4 * 1024;
// A JSON string may escape each message byte as six bytes. Keep enough room
// for 100 maximal schedules even at that expansion, and reject unbounded input.
const MAX_STORE_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone, Debug, Default)]
pub(crate) struct SchedulerStore {
    schedules: Vec<ScheduleDto>,
}

impl SchedulerStore {
    pub(crate) fn load(path: &Path) -> Result<Self, SchedulerError> {
        let file = match OpenOptions::new()
            .read(true)
            .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK)
            .open(path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(error) => return Err(error),
        };
        if !file.metadata()?.is_file() {
            return Err(invalid("Scheduler data path must be a regular file"));
        }

        let mut bytes = Vec::new();
        file.take(MAX_STORE_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_STORE_BYTES {
            return Err(invalid("Scheduler data file exceeds 4 MiB"));
        }
        let schedules: Vec<ScheduleDto> = serde_json::from_slice(&bytes)?;
        if schedules.len() > MAX_SCHEDULES {
            return Err(invalid("Scheduler data contains more than 100 schedules"));
        }
        let mut ids = HashSet::with_capacity(schedules.len());
        for schedule in &schedules {
            validate_stored(schedule)?;
            if !ids.insert(&schedule.id) {
                return Err(invalid("Scheduler data contains duplicate schedule IDs"));
            }
        }
        Ok(Self { schedules })
    }

    pub(crate) fn save_atomic(&self, path: &Path) -> Result<(), SchedulerError> {
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        fs::create_dir_all(parent)?;
        let directory = File::open(parent)?;
        let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(temporary.as_file_mut(), &self.schedules)?;
        temporary.as_file().sync_all()?;
        temporary.persist(path).map_err(|error| error.error)?;

        // Rename commits the update. Report a later directory-sync failure
        // without rolling back the caller's view of the already-replaced file.
        if let Err(error) = directory.sync_all() {
            crate::LOGGER_NETWORK.warn(format!("Could not sync scheduler data directory: {error}"));
        }
        Ok(())
    }

    pub(crate) fn schedules(&self) -> &[ScheduleDto] {
        &self.schedules
    }

    fn index(&self, id: &str) -> Result<usize, SchedulerError> {
        validate_id(id)?;
        self.schedules
            .iter()
            .position(|schedule| schedule.id == id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Schedule not found"))
    }

    pub(crate) fn delete(&mut self, id: &str) -> Result<(), SchedulerError> {
        let index = self.index(id)?;
        self.schedules.remove(index);
        Ok(())
    }

    pub(crate) fn upsert(
        &mut self,
        id: Option<&str>,
        definition: ScheduleDefinition,
        now: i64,
    ) -> Result<ScheduleDto, SchedulerError> {
        validate_definition(&definition)?;
        utc_timestamp(now)?;
        if let Some(id) = id {
            let index = self.index(id)?;
            let mut updated = self.schedules[index].clone();
            let recurrence_changed = updated.definition.recurrence != definition.recurrence;
            updated.definition = definition;
            updated.updated_at_unix_ms = now;
            if recurrence_changed {
                updated.anchor_unix_ms = now;
                if updated.enabled {
                    let next = next_after(&updated, now, &Local)?;
                    set_pending(&mut updated, Some(next));
                }
            }
            self.schedules[index] = updated.clone();
            return Ok(updated);
        }

        if self.schedules.len() >= MAX_SCHEDULES {
            return Err(invalid("Scheduler limit of 100 schedules reached"));
        }
        let mut schedule = ScheduleDto {
            id: Uuid::new_v4().to_string(),
            definition,
            enabled: true,
            created_at_unix_ms: now,
            updated_at_unix_ms: now,
            anchor_unix_ms: now,
            next_run_unix_ms: None,
            next_occurrence_key: None,
            last_execution: None,
        };
        let next = next_after(&schedule, now, &Local)?;
        set_pending(&mut schedule, Some(next));
        self.schedules.push(schedule.clone());
        Ok(schedule)
    }

    pub(crate) fn set_enabled(
        &mut self,
        id: &str,
        enabled: bool,
        now: i64,
    ) -> Result<(), SchedulerError> {
        self.set_enabled_in_zone(id, enabled, now, &Local)
    }

    fn set_enabled_in_zone(
        &mut self,
        id: &str,
        enabled: bool,
        now: i64,
        zone: &impl TimeZone,
    ) -> Result<(), SchedulerError> {
        let index = self.index(id)?;
        let schedule = &mut self.schedules[index];
        if schedule.enabled != enabled {
            utc_timestamp(now)?;
            let next = if enabled {
                Some(next_after(schedule, now, zone)?)
            } else {
                None
            };
            set_pending(schedule, next);
            schedule.enabled = enabled;
            schedule.updated_at_unix_ms = now;
        }
        Ok(())
    }

    pub(crate) fn refresh_weekly_times(&mut self, now: i64) -> Result<bool, SchedulerError> {
        self.refresh_weekly_in_zone(now, &Local)
    }

    fn refresh_weekly_in_zone(
        &mut self,
        now: i64,
        zone: &impl TimeZone,
    ) -> Result<bool, SchedulerError> {
        let mut updates = Vec::new();
        for (index, schedule) in self.schedules.iter().enumerate() {
            if let Some(next) = remap_weekly_pending(schedule, now, zone)? {
                updates.push((index, next));
            }
        }
        let changed = !updates.is_empty();
        for (index, next) in updates {
            set_pending(&mut self.schedules[index], Some(next));
        }
        Ok(changed)
    }

    pub(crate) fn prepare_startup(&mut self, now: i64) -> Result<(), SchedulerError> {
        self.prepare_startup_in_zone(now, &Local)
    }

    fn prepare_startup_in_zone(
        &mut self,
        now: i64,
        zone: &impl TimeZone,
    ) -> Result<(), SchedulerError> {
        utc_timestamp(now)?;
        let mut prepared = self.clone();
        for schedule in &mut prepared.schedules {
            // A replacement may already be overdue at startup. Find it
            // from the anchor and persisted wall time before checking due.
            if let Some(next) = remap_weekly_pending(schedule, schedule.anchor_unix_ms, zone)? {
                set_pending(schedule, Some(next));
            }
            if let Some(due) = due_in_zone(schedule, now, zone)? {
                schedule.last_execution = Some(ScheduleExecutionSummary {
                    occurrence_key: due.key,
                    started_at_unix_ms: due.scheduled_at_unix_ms,
                    finished_at_unix_ms: Some(now),
                    outcome: ScheduleExecutionOutcome::Skipped,
                    message: "Scheduled run missed while the daemon was stopped".into(),
                });
                let next = next_after(schedule, now, zone)?;
                set_pending(schedule, Some(next));
            } else if let Some(last) = schedule.last_execution.as_mut()
                && last.outcome == ScheduleExecutionOutcome::Running
            {
                last.outcome = ScheduleExecutionOutcome::Failed;
                last.finished_at_unix_ms = Some(now);
                last.message = "Daemon restarted before the run reported a result".into();
            }
        }
        *self = prepared;
        Ok(())
    }

    /// Stage an occurrence claim. Save the candidate before submitting the plugin call.
    pub(crate) fn claim_occurrence(
        &mut self,
        id: &str,
        occurrence: DueOccurrence,
        started_at: i64,
    ) -> Result<bool, SchedulerError> {
        self.claim_in_zone(id, occurrence, started_at, &Local)
    }

    fn claim_in_zone(
        &mut self,
        id: &str,
        occurrence: DueOccurrence,
        started_at: i64,
        zone: &impl TimeZone,
    ) -> Result<bool, SchedulerError> {
        validate_occurrence_key(&occurrence.key)?;
        utc_timestamp(started_at)?;
        let index = self.index(id)?;
        let schedule = &mut self.schedules[index];
        if due_in_zone(schedule, started_at, zone)?.as_ref() != Some(&occurrence) {
            return Ok(false);
        }
        let next = next_after(schedule, started_at, zone)?;
        set_pending(schedule, Some(next));
        schedule.last_execution = Some(ScheduleExecutionSummary {
            occurrence_key: occurrence.key,
            started_at_unix_ms: started_at,
            finished_at_unix_ms: None,
            outcome: ScheduleExecutionOutcome::Running,
            message: String::new(),
        });
        Ok(true)
    }

    pub(crate) fn finish_occurrence(
        &mut self,
        id: &str,
        occurrence_key: &str,
        finished_at: i64,
        outcome: ScheduleExecutionOutcome,
        message: &str,
    ) -> Result<(), SchedulerError> {
        validate_id(id)?;
        validate_occurrence_key(occurrence_key)?;
        utc_timestamp(finished_at)?;
        if outcome == ScheduleExecutionOutcome::Running {
            return Err(invalid("A finished schedule run needs a terminal outcome"));
        }
        if let Some(last) = self
            .schedules
            .iter_mut()
            .find(|schedule| schedule.id == id)
            .and_then(|schedule| schedule.last_execution.as_mut())
            .filter(|last| {
                last.occurrence_key == occurrence_key
                    && last.outcome == ScheduleExecutionOutcome::Running
            })
        {
            last.finished_at_unix_ms = Some(finished_at);
            last.outcome = outcome;
            last.message = message[..message.floor_char_boundary(MAX_MESSAGE_BYTES)].into();
        }
        Ok(())
    }
}

fn validate_id(id: &str) -> Result<(), SchedulerError> {
    let uuid = Uuid::parse_str(id).map_err(|_| invalid("Invalid schedule ID"))?;
    if uuid.is_nil() || id != uuid.to_string() {
        return Err(invalid("Invalid schedule ID"));
    }
    Ok(())
}

fn interval_key_parts(key: &str) -> Option<(i64, i64)> {
    let (anchor, index) = key.strip_prefix("interval:")?.split_once(':')?;
    let anchor: i64 = anchor.parse().ok()?;
    let index: i64 = index.parse().ok()?;
    (index > 0 && format!("interval:{anchor}:{index}") == key).then_some((anchor, index))
}

fn validate_occurrence_key(key: &str) -> Result<(), SchedulerError> {
    if key.len() <= MAX_OCCURRENCE_KEY_BYTES
        && (interval_key_parts(key).is_some() || weekly_key_wall(key).is_some())
    {
        Ok(())
    } else {
        Err(invalid(
            "Invalid schedule occurrence key (maximum 64 bytes)",
        ))
    }
}

fn validate_pending(schedule: &ScheduleDto, next: i64, key: &str) -> Result<(), SchedulerError> {
    utc_timestamp(next)?;
    if next <= schedule.anchor_unix_ms || key.len() > MAX_OCCURRENCE_KEY_BYTES {
        return Err(invalid("Invalid pending schedule occurrence"));
    }
    let matches = match &schedule.definition.recurrence {
        ScheduleRecurrence::Interval { every, unit } => {
            let duration = interval_millis(*every, *unit)?;
            if let Some((anchor, index)) = interval_key_parts(key) {
                anchor == schedule.anchor_unix_ms
                    && interval_timestamp(anchor, index, duration)? == next
            } else {
                false
            }
        }
        ScheduleRecurrence::Weekly {
            weekdays,
            hour,
            minute,
        } => {
            weekly_key_wall(key).is_some_and(|wall| {
                // Compare against any valid former UTC offset so loading
                // can precede reconciliation in a different local zone.
                let offset_ms = wall.and_utc().timestamp_millis() - next;
                weekly_wall_on(wall.date(), weekdays, *hour, *minute) == Some(wall)
                    && offset_ms.abs() < MAX_UTC_OFFSET_MS
                    && offset_ms % 1_000 == 0
            })
        }
    };
    if !matches {
        return Err(invalid(
            "Pending occurrence does not match the schedule's recurrence or timestamp",
        ));
    }
    Ok(())
}

fn validate_stored(schedule: &ScheduleDto) -> Result<(), SchedulerError> {
    validate_id(&schedule.id)?;
    validate_definition(&schedule.definition)?;
    utc_timestamp(schedule.created_at_unix_ms)?;
    utc_timestamp(schedule.updated_at_unix_ms)?;
    utc_timestamp(schedule.anchor_unix_ms)?;
    match (
        schedule.next_run_unix_ms,
        schedule.next_occurrence_key.as_deref(),
    ) {
        (Some(next), Some(key)) if schedule.enabled => {
            validate_pending(schedule, next, key)?;
            if already_claimed(schedule, key) {
                return Err(invalid(
                    "Next schedule occurrence must follow the latest claimed one",
                ));
            }
        }
        (None, None) if !schedule.enabled => {}
        _ => {
            return Err(invalid(
                "Schedule enabled state does not match its pending occurrence",
            ));
        }
    }
    if let ScheduleRecurrence::Interval { every, unit } = schedule.definition.recurrence {
        let duration = interval_millis(every, unit)?;
        if let Some(index) = last_interval_index(schedule) {
            let last = interval_timestamp(schedule.anchor_unix_ms, index, duration)?;
            if schedule.next_run_unix_ms.is_some_and(|next| next <= last) {
                return Err(invalid(
                    "Next schedule time must follow the latest claimed interval",
                ));
            }
        }
    }
    if let Some(last) = &schedule.last_execution {
        validate_occurrence_key(&last.occurrence_key)?;
        utc_timestamp(last.started_at_unix_ms)?;
        if let Some(finished_at) = last.finished_at_unix_ms {
            utc_timestamp(finished_at)?;
        }
        if last.message.len() > MAX_MESSAGE_BYTES
            || (last.outcome == ScheduleExecutionOutcome::Running)
                != last.finished_at_unix_ms.is_none()
        {
            return Err(invalid("Invalid schedule execution summary"));
        }
    }
    Ok(())
}

pub(crate) fn scheduler_data_path() -> Result<PathBuf, SchedulerError> {
    if cfg!(debug_assertions) {
        let daemon_dir = Path::new(env!("CARGO_MANIFEST_DIR")).canonicalize()?;
        let root = daemon_dir
            .parent()
            .and_then(Path::parent)
            .filter(|root| {
                root.join("Cargo.toml").is_file()
                    && root.join("daemon/daemon_core") == daemon_dir
                    && daemon_dir.join("Cargo.toml").is_file()
            })
            .ok_or_else(|| invalid("Could not verify the Griffon daemon checkout"))?;
        Ok(root.join(".data/griffon/scheduler/schedules.json"))
    } else {
        Ok(PathBuf::from("/var/lib/griffon/scheduler/schedules.json"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{FixedOffset, MappedLocalTime, NaiveDateTime, TimeZone, Utc};

    fn date(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> i64 {
        Utc.with_ymd_and_hms(year, month, day, hour, minute, 0)
            .unwrap()
            .timestamp_millis()
    }

    fn interval(every: u32, unit: ScheduleIntervalUnit) -> ScheduleRecurrence {
        ScheduleRecurrence::Interval { every, unit }
    }

    fn weekly(weekdays: Vec<u8>, hour: u8, minute: u8) -> ScheduleRecurrence {
        ScheduleRecurrence::Weekly {
            weekdays,
            hour,
            minute,
        }
    }

    fn definition(recurrence: ScheduleRecurrence) -> ScheduleDefinition {
        ScheduleDefinition {
            plugin_uuid: [1; 16],
            function_name: "inspect".into(),
            args: vec!["fixture".into()],
            recurrence,
        }
    }

    fn schedule(recurrence: ScheduleRecurrence, anchor: i64, next: i64) -> ScheduleDto {
        let key = match &recurrence {
            ScheduleRecurrence::Interval { every, unit } => {
                let duration = interval_millis(*every, *unit).unwrap();
                let index = (next - anchor) / duration;
                format!("interval:{anchor}:{index}")
            }
            ScheduleRecurrence::Weekly { hour, minute, .. } => {
                let day = utc_timestamp(next).unwrap().date_naive();
                weekly_key(
                    day.and_hms_opt(u32::from(*hour), u32::from(*minute), 0)
                        .unwrap(),
                )
            }
        };
        ScheduleDto {
            id: "5e69fe33-6412-4172-bb05-7c573e75d412".into(),
            definition: definition(recurrence),
            enabled: true,
            created_at_unix_ms: anchor,
            updated_at_unix_ms: anchor,
            anchor_unix_ms: anchor,
            next_run_unix_ms: Some(next),
            next_occurrence_key: Some(key),
            last_execution: None,
        }
    }

    #[derive(Clone)]
    struct SpringAndFall2026;

    impl TimeZone for SpringAndFall2026 {
        type Offset = FixedOffset;

        fn from_offset(_: &Self::Offset) -> Self {
            Self
        }

        fn offset_from_local_date(
            &self,
            local: &chrono::NaiveDate,
        ) -> MappedLocalTime<Self::Offset> {
            self.offset_from_local_datetime(&local.and_hms_opt(0, 0, 0).unwrap())
        }

        fn offset_from_local_datetime(
            &self,
            local: &NaiveDateTime,
        ) -> MappedLocalTime<Self::Offset> {
            let wall = local.and_utc().timestamp_millis();
            let standard = FixedOffset::west_opt(5 * 3600).unwrap();
            let daylight = FixedOffset::west_opt(4 * 3600).unwrap();
            if (date(2026, 3, 8, 2, 0)..date(2026, 3, 8, 3, 0)).contains(&wall) {
                MappedLocalTime::None
            } else if (date(2026, 11, 1, 1, 0)..date(2026, 11, 1, 2, 0)).contains(&wall) {
                MappedLocalTime::Ambiguous(daylight, standard)
            } else if (date(2026, 3, 8, 3, 0)..date(2026, 11, 1, 2, 0)).contains(&wall) {
                MappedLocalTime::Single(daylight)
            } else {
                MappedLocalTime::Single(standard)
            }
        }

        fn offset_from_utc_date(&self, utc: &chrono::NaiveDate) -> Self::Offset {
            self.offset_from_utc_datetime(&utc.and_hms_opt(0, 0, 0).unwrap())
        }

        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> Self::Offset {
            let instant = utc.and_utc().timestamp_millis();
            let in_daylight = (date(2026, 3, 8, 7, 0)..date(2026, 11, 1, 6, 0)).contains(&instant);
            FixedOffset::west_opt(if in_daylight { 4 * 3600 } else { 5 * 3600 }).unwrap()
        }
    }

    #[test]
    fn weekly_recurs_only_on_selected_local_weekdays() {
        let tz = FixedOffset::east_opt(2 * 3600).unwrap();
        let rule = weekly(vec![1, 4], 9, 15);
        let monday_at_run = date(2026, 6, 1, 7, 15);
        let schedule = schedule(rule, monday_at_run - 90_000_000, monday_at_run);
        assert_eq!(
            next_after(&schedule, monday_at_run - 1, &tz)
                .unwrap()
                .scheduled_at_unix_ms,
            monday_at_run
        );
        assert_eq!(
            next_after(&schedule, monday_at_run, &tz)
                .unwrap()
                .scheduled_at_unix_ms,
            date(2026, 6, 4, 7, 15)
        );
    }

    #[test]
    fn intervals_use_the_anchor_and_a_strict_future_boundary() {
        let minutes = schedule(interval(2, ScheduleIntervalUnit::Minutes), 1_000, 121_000);
        assert_eq!(
            next_after(&minutes, 0, &Utc).unwrap().scheduled_at_unix_ms,
            121_000
        );
        assert_eq!(
            next_after(&minutes, 120_999, &Utc)
                .unwrap()
                .scheduled_at_unix_ms,
            121_000
        );
        assert_eq!(
            next_after(&minutes, 121_000, &Utc)
                .unwrap()
                .scheduled_at_unix_ms,
            241_000
        );
        assert_eq!(
            next_after(&minutes, 661_000, &Utc)
                .unwrap()
                .scheduled_at_unix_ms,
            721_000
        );
        let hours = schedule(interval(2, ScheduleIntervalUnit::Hours), 1_000, 7_201_000);
        assert_eq!(
            next_after(&hours, 7_201_000, &Utc)
                .unwrap()
                .scheduled_at_unix_ms,
            14_401_000
        );
    }

    #[test]
    fn due_returns_only_the_persisted_occurrence_even_after_missed_intervals() {
        let schedule = schedule(interval(2, ScheduleIntervalUnit::Minutes), 1_000, 121_000);
        assert_eq!(due_occurrence(&schedule, 120_999).unwrap(), None);
        let due = due_occurrence(&schedule, 661_000).unwrap().unwrap();
        assert_eq!(due.scheduled_at_unix_ms, 121_000);
        assert_eq!(due.key, "interval:1000:1");
    }

    #[test]
    fn disabled_schedules_are_never_due() {
        let mut schedule = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 60_000);
        schedule.enabled = false;
        assert_eq!(due_occurrence(&schedule, 90_000).unwrap(), None);
    }

    #[test]
    fn an_already_claimed_occurrence_is_never_returned_again() {
        let mut schedule = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 60_000);
        schedule.last_execution = Some(ScheduleExecutionSummary {
            occurrence_key: "interval:0:1".into(),
            started_at_unix_ms: 60_000,
            finished_at_unix_ms: None,
            outcome: ScheduleExecutionOutcome::Running,
            message: String::new(),
        });
        assert_eq!(due_occurrence(&schedule, 60_000).unwrap(), None);
    }

    #[test]
    fn invalid_weekdays_clock_times_and_interval_counts_are_rejected() {
        for rule in [
            weekly(vec![], 9, 0),
            weekly(vec![0], 9, 0),
            weekly(vec![8], 9, 0),
            weekly(vec![1, 1], 9, 0),
            weekly(vec![1], 24, 0),
            weekly(vec![1], 9, 60),
            interval(0, ScheduleIntervalUnit::Minutes),
            interval(10_081, ScheduleIntervalUnit::Minutes),
            interval(169, ScheduleIntervalUnit::Hours),
        ] {
            assert!(validate_definition(&definition(rule)).is_err());
        }
        for rule in [
            interval(10_080, ScheduleIntervalUnit::Minutes),
            interval(168, ScheduleIntervalUnit::Hours),
        ] {
            assert!(validate_definition(&definition(rule)).is_ok());
        }
    }

    #[test]
    fn weekly_skips_a_nonexistent_local_time() {
        let schedule = schedule(weekly(vec![7], 2, 30), date(2026, 3, 1, 8, 0), 0);
        assert_eq!(
            next_after(&schedule, date(2026, 3, 8, 5, 0), &SpringAndFall2026)
                .unwrap()
                .scheduled_at_unix_ms,
            date(2026, 3, 15, 6, 30)
        );
    }

    #[test]
    fn weekly_uses_only_the_first_instant_of_a_repeated_local_time() {
        let first_fold = date(2026, 11, 1, 5, 30);
        let schedule = schedule(weekly(vec![7], 1, 30), date(2026, 10, 30, 0, 0), first_fold);
        assert_eq!(
            next_after(&schedule, first_fold - 1, &SpringAndFall2026)
                .unwrap()
                .scheduled_at_unix_ms,
            first_fold
        );
        assert_eq!(
            next_after(&schedule, first_fold, &SpringAndFall2026)
                .unwrap()
                .scheduled_at_unix_ms,
            date(2026, 11, 8, 6, 30)
        );
        let due = due_in_zone(&schedule, first_fold, &SpringAndFall2026)
            .unwrap()
            .unwrap();
        assert_eq!(due.key, "weekly:2026-11-01T01:30");
        validate_occurrence_key(&due.key).unwrap();
    }

    #[test]
    fn create_update_delete_and_reload_by_stable_id() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join("schedules.json");
        let mut store = SchedulerStore::load(&path).unwrap();
        let mut definition = definition(interval(1, ScheduleIntervalUnit::Minutes));
        let created = store.upsert(None, definition.clone(), 1_000).unwrap();
        assert!(!Uuid::parse_str(&created.id).unwrap().is_nil());
        assert!(created.enabled);
        assert_eq!(created.created_at_unix_ms, 1_000);
        assert_eq!(created.updated_at_unix_ms, 1_000);
        assert_eq!(created.next_run_unix_ms, Some(61_000));

        definition.args.push("changed".into());
        let edited = store
            .upsert(Some(&created.id), definition.clone(), 2_000)
            .unwrap();
        assert_eq!(edited.anchor_unix_ms, 1_000);
        assert_eq!(edited.next_run_unix_ms, Some(61_000));

        definition.recurrence = interval(2, ScheduleIntervalUnit::Minutes);
        let changed = store.upsert(Some(&created.id), definition, 3_000).unwrap();
        assert_eq!(changed.id, created.id);
        assert_eq!(changed.created_at_unix_ms, 1_000);
        assert_eq!(changed.updated_at_unix_ms, 3_000);
        assert_eq!(changed.anchor_unix_ms, 3_000);
        assert_eq!(changed.next_run_unix_ms, Some(123_000));
        assert!(
            store
                .upsert(Some("invalid"), changed.definition.clone(), 4_000)
                .is_err()
        );
        let unknown_id = Uuid::new_v4().to_string();
        assert!(
            store
                .upsert(Some(&unknown_id), changed.definition.clone(), 4_000)
                .is_err()
        );

        store.save_atomic(&path).unwrap();
        let mut loaded = SchedulerStore::load(&path).unwrap();
        assert_eq!(loaded.schedules(), &[changed]);
        loaded.delete(&created.id).unwrap();
        assert!(loaded.delete(&created.id).is_err());
        loaded.save_atomic(&path).unwrap();
        assert!(SchedulerStore::load(&path).unwrap().schedules().is_empty());
    }

    #[test]
    fn reenable_uses_the_next_future_interval_without_catchup() {
        let mut store = SchedulerStore::default();
        let created = store
            .upsert(
                None,
                definition(interval(2, ScheduleIntervalUnit::Minutes)),
                1_000,
            )
            .unwrap();
        store.set_enabled(&created.id, false, 2_000).unwrap();
        assert_eq!(store.schedules()[0].next_run_unix_ms, None);
        assert_eq!(store.schedules()[0].next_occurrence_key, None);
        assert_eq!(store.schedules()[0].updated_at_unix_ms, 2_000);
        store.prepare_startup(661_000).unwrap();
        assert_eq!(store.schedules()[0].last_execution, None);
        store.set_enabled(&created.id, true, 661_000).unwrap();
        assert_eq!(store.schedules()[0].anchor_unix_ms, 1_000);
        assert_eq!(store.schedules()[0].next_run_unix_ms, Some(721_000));
        assert_eq!(
            store.schedules()[0].next_occurrence_key.as_deref(),
            Some("interval:1000:6")
        );
        assert_eq!(store.schedules()[0].updated_at_unix_ms, 661_000);
    }

    #[test]
    fn reenable_after_clock_rollback_does_not_replay_an_attempted_interval() {
        let mut store = SchedulerStore::default();
        let schedule = store
            .upsert(
                None,
                definition(interval(1, ScheduleIntervalUnit::Minutes)),
                0,
            )
            .unwrap();
        let due = due_occurrence(&schedule, 60_000).unwrap().unwrap();
        assert!(store.claim_occurrence(&schedule.id, due, 60_000).unwrap());
        store.set_enabled(&schedule.id, false, 10_000).unwrap();
        store.set_enabled(&schedule.id, true, 15_000).unwrap();
        assert_eq!(store.schedules()[0].next_run_unix_ms, Some(120_000));
    }

    #[test]
    fn reenable_after_clock_rollback_does_not_replay_either_claimed_weekday() {
        let sunday = date(2026, 5, 31, 12, 0);
        let monday = date(2026, 6, 1, 9, 0);
        let tuesday = date(2026, 6, 2, 9, 0);
        let schedule = schedule(weekly(vec![1, 2], 9, 0), sunday, monday);
        let id = schedule.id.clone();
        let mut store = SchedulerStore {
            schedules: vec![schedule],
        };
        for now in [monday, tuesday] {
            let due = due_in_zone(&store.schedules()[0], now, &Utc)
                .unwrap()
                .unwrap();
            assert!(store.claim_in_zone(&id, due.clone(), now, &Utc).unwrap());
            store
                .finish_occurrence(&id, &due.key, now, ScheduleExecutionOutcome::Succeeded, "")
                .unwrap();
        }
        store.set_enabled_in_zone(&id, false, sunday, &Utc).unwrap();
        store.set_enabled_in_zone(&id, true, sunday, &Utc).unwrap();
        assert_eq!(
            store.schedules()[0].next_run_unix_ms,
            Some(date(2026, 6, 8, 9, 0))
        );
        assert!(
            due_in_zone(&store.schedules()[0], tuesday, &Utc)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn startup_records_a_missed_weekly_run_across_timezone_change() {
        let sunday = date(2026, 5, 31, 12, 0);
        let original_monday = date(2026, 6, 1, 9, 0);
        let restart = date(2026, 6, 1, 12, 0);
        let utc_plus_two = FixedOffset::east_opt(2 * 3600).unwrap();
        let schedule = schedule(weekly(vec![1], 9, 0), sunday, original_monday);
        let mut store = SchedulerStore {
            schedules: vec![schedule],
        };
        store
            .prepare_startup_in_zone(restart, &utc_plus_two)
            .unwrap();
        let schedule = &store.schedules()[0];
        assert_eq!(schedule.next_run_unix_ms, Some(date(2026, 6, 8, 7, 0)));
        let last = schedule
            .last_execution
            .as_ref()
            .expect("retained missed run");
        assert_eq!(last.occurrence_key, "weekly:2026-06-01T09:00");
        assert_eq!(last.started_at_unix_ms, date(2026, 6, 1, 7, 0));
        assert_eq!(last.finished_at_unix_ms, Some(restart));
        assert_eq!(last.outcome, ScheduleExecutionOutcome::Skipped);
    }

    #[test]
    fn startup_skips_the_pending_identity_when_multiple_wall_times_elapsed() {
        let sunday = date(2026, 5, 31, 12, 0);
        let original_monday = date(2026, 6, 1, 9, 0);
        let restart = date(2026, 6, 2, 8, 0);
        let utc_plus_two = FixedOffset::east_opt(2 * 3600).unwrap();
        let schedule = schedule(weekly(vec![1, 2], 9, 0), sunday, original_monday);
        let mut store = SchedulerStore {
            schedules: vec![schedule],
        };
        store
            .prepare_startup_in_zone(restart, &utc_plus_two)
            .unwrap();
        let schedule = &store.schedules()[0];
        assert_eq!(schedule.next_run_unix_ms, Some(date(2026, 6, 8, 7, 0)));
        let last = schedule
            .last_execution
            .as_ref()
            .expect("retained missed run");
        assert_eq!(last.occurrence_key, "weekly:2026-06-01T09:00");
        assert_eq!(last.started_at_unix_ms, date(2026, 6, 1, 7, 0));
        assert_eq!(last.outcome, ScheduleExecutionOutcome::Skipped);
    }

    #[test]
    fn startup_remaps_a_pending_wall_time_that_is_still_future_in_the_new_timezone() {
        let sunday = date(2026, 5, 31, 12, 0);
        let original_monday = date(2026, 6, 1, 9, 0);
        let restart = date(2026, 6, 1, 10, 0);
        let utc_minus_two = FixedOffset::west_opt(2 * 3600).unwrap();
        let schedule = schedule(weekly(vec![1], 9, 0), sunday, original_monday);
        let mut store = SchedulerStore {
            schedules: vec![schedule],
        };
        store
            .prepare_startup_in_zone(restart, &utc_minus_two)
            .unwrap();
        let schedule = &store.schedules()[0];
        assert_eq!(schedule.next_run_unix_ms, Some(date(2026, 6, 1, 11, 0)));
        assert_eq!(schedule.last_execution, None);
    }

    #[test]
    fn timezone_change_does_not_skip_a_weekday_before_the_pending_occurrence() {
        let monday_creation = date(2026, 6, 1, 10, 0);
        let tuesday_pending = date(2026, 6, 2, 9, 0);
        let monday_restart = date(2026, 6, 1, 12, 0);
        let utc_minus_two = FixedOffset::west_opt(2 * 3600).unwrap();
        let schedule = schedule(weekly(vec![1, 2], 9, 0), monday_creation, tuesday_pending);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        SchedulerStore {
            schedules: vec![schedule],
        }
        .save_atomic(&path)
        .unwrap();
        let mut store = SchedulerStore::load(&path).unwrap();
        store
            .prepare_startup_in_zone(monday_restart, &utc_minus_two)
            .unwrap();
        let schedule = &store.schedules()[0];
        assert!(
            schedule.last_execution.is_none(),
            "Monday was never pending"
        );
        assert_eq!(schedule.next_run_unix_ms, Some(date(2026, 6, 2, 11, 0)));
        assert_eq!(
            schedule.next_occurrence_key.as_deref(),
            Some("weekly:2026-06-02T09:00")
        );
    }

    #[test]
    fn startup_skips_the_first_eligible_run_when_the_pending_wall_time_moves_before_the_anchor() {
        let creation = date(2026, 6, 1, 8, 30);
        let original_monday = date(2026, 6, 1, 9, 0);
        let restart = date(2026, 6, 2, 12, 0);
        let next_monday = date(2026, 6, 8, 7, 0);
        let utc_plus_two = FixedOffset::east_opt(2 * 3600).unwrap();
        let schedule = schedule(weekly(vec![1, 2], 9, 0), creation, original_monday);
        let mut store = SchedulerStore {
            schedules: vec![schedule],
        };

        let mut running = store.clone();
        assert!(
            running
                .refresh_weekly_in_zone(restart, &utc_plus_two)
                .unwrap()
        );
        assert_eq!(running.schedules()[0].next_run_unix_ms, Some(next_monday));
        assert!(running.schedules()[0].last_execution.is_none());

        store
            .prepare_startup_in_zone(restart, &utc_plus_two)
            .unwrap();
        let schedule = &store.schedules()[0];
        let skipped = schedule
            .last_execution
            .as_ref()
            .expect("Tuesday's missed run");
        assert_eq!(skipped.occurrence_key, "weekly:2026-06-02T09:00");
        assert_eq!(skipped.started_at_unix_ms, date(2026, 6, 2, 7, 0));
        assert_eq!(skipped.finished_at_unix_ms, Some(restart));
        assert_eq!(skipped.outcome, ScheduleExecutionOutcome::Skipped);
        assert_eq!(schedule.next_run_unix_ms, Some(next_monday));
    }

    #[test]
    fn startup_skips_overdue_occurrences_in_one_summary() {
        let mut store = SchedulerStore::default();
        store
            .upsert(
                None,
                definition(interval(2, ScheduleIntervalUnit::Minutes)),
                1_000,
            )
            .unwrap();
        store.prepare_startup(661_000).unwrap();
        let schedule = &store.schedules()[0];
        assert_eq!(schedule.next_run_unix_ms, Some(721_000));
        let skipped = schedule.last_execution.clone().unwrap();
        assert_eq!(skipped.outcome, ScheduleExecutionOutcome::Skipped);
        assert_eq!(skipped.occurrence_key, "interval:1000:1");
        assert_eq!(skipped.finished_at_unix_ms, Some(661_000));
        assert_eq!(due_occurrence(schedule, 661_000).unwrap(), None);
        store.prepare_startup(661_000).unwrap();
        assert_eq!(store.schedules()[0].last_execution, Some(skipped));
    }

    #[test]
    fn claim_survives_reload_and_stale_finish_cannot_replace_the_latest_summary() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut store = SchedulerStore::default();
        let id = store
            .upsert(
                None,
                definition(interval(1, ScheduleIntervalUnit::Minutes)),
                0,
            )
            .unwrap()
            .id;
        let due = due_occurrence(&store.schedules()[0], 60_000)
            .unwrap()
            .unwrap();
        assert!(store.claim_occurrence(&id, due.clone(), 60_000).unwrap());
        store.save_atomic(&path).unwrap();

        let mut loaded = SchedulerStore::load(&path).unwrap();
        assert_eq!(loaded.schedules()[0].next_run_unix_ms, Some(120_000));
        assert_eq!(
            loaded.schedules()[0]
                .last_execution
                .as_ref()
                .unwrap()
                .outcome,
            ScheduleExecutionOutcome::Running
        );
        assert!(!loaded.claim_occurrence(&id, due.clone(), 60_000).unwrap());

        let newer = due_occurrence(&loaded.schedules()[0], 200_000)
            .unwrap()
            .unwrap();
        assert!(
            loaded
                .claim_occurrence(&id, newer.clone(), 200_000)
                .unwrap()
        );
        loaded
            .finish_occurrence(
                &id,
                &newer.key,
                200_000,
                ScheduleExecutionOutcome::Skipped,
                "Already running",
            )
            .unwrap();
        loaded
            .finish_occurrence(
                &id,
                &due.key,
                201_000,
                ScheduleExecutionOutcome::Succeeded,
                "Old result",
            )
            .unwrap();
        loaded.save_atomic(&path).unwrap();
        let reloaded = SchedulerStore::load(&path).unwrap();
        let schedule = &reloaded.schedules()[0];
        assert_eq!(schedule.next_run_unix_ms, Some(240_000));
        let last = schedule.last_execution.as_ref().unwrap();
        assert_eq!(last.occurrence_key, newer.key);
        assert_eq!(last.outcome, ScheduleExecutionOutcome::Skipped);
        assert_eq!(last.message, "Already running");
    }

    #[test]
    fn refresh_adjusts_weekly_times_only_when_they_no_longer_match_local_wall_time() {
        let utc_plus_two = FixedOffset::east_opt(2 * 3600).unwrap();
        let rule = weekly(vec![1], 9, 15);
        let originally_due = date(2026, 6, 1, 9, 15);
        let mut store = SchedulerStore {
            schedules: vec![schedule(rule, date(2026, 6, 1, 5, 0), originally_due)],
        };
        assert!(!store.refresh_weekly_in_zone(originally_due, &Utc).unwrap());
        assert_eq!(store.schedules()[0].next_run_unix_ms, Some(originally_due));
        assert!(
            store
                .refresh_weekly_in_zone(date(2026, 6, 1, 6, 0), &utc_plus_two)
                .unwrap()
        );
        let new_due = date(2026, 6, 1, 7, 15);
        assert_eq!(store.schedules()[0].next_run_unix_ms, Some(new_due));
        assert!(
            !store
                .refresh_weekly_in_zone(new_due, &utc_plus_two)
                .unwrap()
        );
        assert!(
            due_in_zone(&store.schedules()[0], new_due, &utc_plus_two)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn store_and_schedule_list_are_bounded_at_maximum_size() {
        use ipc_protocol::ipc_payload_interface::{
            InterfaceResponse, recv_interface_response, send_interface_response,
        };

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut store = SchedulerStore::default();
        let mut definition = definition(interval(1, ScheduleIntervalUnit::Minutes));
        definition.args = vec!["a".repeat(4092)];
        definition.function_name = "f".repeat(256);
        for _ in 0..100 {
            let schedule = store.upsert(None, definition.clone(), 0).unwrap();
            let due = due_occurrence(&schedule, 60_000).unwrap().unwrap();
            store
                .claim_occurrence(&schedule.id, due.clone(), 60_000)
                .unwrap();
            store
                .finish_occurrence(
                    &schedule.id,
                    &due.key,
                    60_001,
                    ScheduleExecutionOutcome::Succeeded,
                    &"\0".repeat(4096),
                )
                .unwrap();
        }
        assert!(store.upsert(None, definition, 0).is_err());
        store.save_atomic(&path).unwrap();
        let loaded = SchedulerStore::load(&path).unwrap();
        assert_eq!(loaded.schedules().len(), 100);
        let response = InterfaceResponse::Schedules {
            request_id: 1,
            schedules: loaded.schedules().to_vec(),
        };
        let mut frame = Vec::new();
        send_interface_response(&mut frame, &response).unwrap();
        assert!(frame.len() < 1 << 20);
        assert!(
            matches!(recv_interface_response(&mut frame.as_slice()).unwrap(),
            InterfaceResponse::Schedules { schedules, .. } if schedules.len() == 100)
        );
    }

    #[test]
    fn bounds_apply_to_serialized_arguments_and_utf8_output() {
        let mut store = SchedulerStore::default();
        let mut definition = definition(interval(1, ScheduleIntervalUnit::Minutes));
        definition.args = vec!["\n".repeat(2047)];
        assert!(store.upsert(None, definition.clone(), 0).is_err());
        definition.args = vec!["\n".repeat(2046)];
        definition.function_name = "é".repeat(129);
        assert!(store.upsert(None, definition.clone(), 0).is_err());
        definition.function_name = "é".repeat(128);
        let schedule = store.upsert(None, definition, 0).unwrap();
        let due = due_occurrence(&schedule, 60_000).unwrap().unwrap();
        store
            .claim_occurrence(&schedule.id, due.clone(), 60_000)
            .unwrap();
        for bad_key in ["x".repeat(65), String::new(), "garbage".into()] {
            assert!(
                store
                    .finish_occurrence(
                        &schedule.id,
                        &bad_key,
                        60_001,
                        ScheduleExecutionOutcome::Succeeded,
                        ""
                    )
                    .is_err()
            );
        }
        let message = format!("{}☃tail", "x".repeat(4095));
        store
            .finish_occurrence(
                &schedule.id,
                &due.key,
                60_001,
                ScheduleExecutionOutcome::Failed,
                &message,
            )
            .unwrap();
        assert_eq!(
            store.schedules()[0]
                .last_execution
                .as_ref()
                .unwrap()
                .message,
            "x".repeat(4095)
        );
    }

    #[test]
    fn load_rejects_a_missing_or_inconsistent_pending_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut invalid = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 120_000);
        for key in [None, Some("interval:0:1".into()), Some("x".repeat(65))] {
            invalid.next_occurrence_key = key;
            fs::write(&path, serde_json::to_vec(&[&invalid]).unwrap()).unwrap();
            assert!(SchedulerStore::load(&path).is_err());
        }
        let mut weekly = schedule(
            weekly(vec![1], 9, 0),
            date(2026, 5, 31, 12, 0),
            date(2026, 6, 1, 9, 0),
        );
        for key in ["weekly:2026-06-02T09:00", "weekly:2026-06-08T09:00"] {
            weekly.next_occurrence_key = Some(key.into());
            fs::write(&path, serde_json::to_vec(&[&weekly]).unwrap()).unwrap();
            assert!(SchedulerStore::load(&path).is_err());
        }
    }

    #[test]
    fn load_rejects_an_interval_pending_before_the_latest_claim() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut invalid = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 120_000);
        invalid.last_execution = Some(ScheduleExecutionSummary {
            occurrence_key: "interval:0:3".into(),
            started_at_unix_ms: 180_000,
            finished_at_unix_ms: Some(180_000),
            outcome: ScheduleExecutionOutcome::Succeeded,
            message: String::new(),
        });
        fs::write(&path, serde_json::to_vec(&[invalid]).unwrap()).unwrap();
        assert!(SchedulerStore::load(&path).is_err());
    }

    #[test]
    fn load_rejects_an_unrepresentable_claimed_interval_even_if_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut invalid = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 120_000);
        invalid.enabled = false;
        invalid.next_run_unix_ms = None;
        invalid.next_occurrence_key = None;
        invalid.last_execution = Some(ScheduleExecutionSummary {
            occurrence_key: format!("interval:0:{}", i64::MAX),
            started_at_unix_ms: 60_000,
            finished_at_unix_ms: Some(60_000),
            outcome: ScheduleExecutionOutcome::Succeeded,
            message: String::new(),
        });
        fs::write(&path, serde_json::to_vec(&[invalid]).unwrap()).unwrap();
        assert!(SchedulerStore::load(&path).is_err());
    }

    #[test]
    fn malformed_and_invalid_data_are_rejected_without_modifying_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        let mut invalid = schedule(interval(1, ScheduleIntervalUnit::Minutes), 0, 60_001);
        let invalid_next = serde_json::to_vec(&vec![invalid.clone()]).unwrap();
        invalid.next_run_unix_ms = Some(60_000);
        let duplicates = serde_json::to_vec(&vec![invalid.clone(), invalid.clone()]).unwrap();
        invalid.last_execution = Some(ScheduleExecutionSummary {
            outcome: ScheduleExecutionOutcome::Skipped,
            started_at_unix_ms: 0,
            finished_at_unix_ms: Some(0),
            occurrence_key: "x".repeat(65),
            message: String::new(),
        });
        let invalid_summary = serde_json::to_vec(&vec![invalid]).unwrap();
        for bytes in [b"[{".to_vec(), invalid_next, duplicates, invalid_summary] {
            fs::write(&path, &bytes).unwrap();
            assert!(SchedulerStore::load(&path).is_err());
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn failed_rename_preserves_the_destination_and_unlinks_the_temporary_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("schedules.json");
        fs::create_dir(&path).unwrap();
        let marker = path.join("existing");
        fs::write(&marker, b"preserve").unwrap();
        let mut store = SchedulerStore::default();
        store
            .upsert(
                None,
                definition(interval(1, ScheduleIntervalUnit::Minutes)),
                0,
            )
            .unwrap();
        assert!(store.save_atomic(&path).is_err());
        assert_eq!(fs::read(&marker).unwrap(), b"preserve");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn restart_resolves_a_running_summary_without_replaying_the_claim() {
        let mut store = SchedulerStore::default();
        let created = store
            .upsert(
                None,
                definition(interval(1, ScheduleIntervalUnit::Minutes)),
                0,
            )
            .unwrap();
        let due = due_occurrence(&store.schedules()[0], 60_000)
            .unwrap()
            .unwrap();
        assert!(store.claim_occurrence(&created.id, due, 60_000).unwrap());
        store.prepare_startup(60_500).unwrap();
        let schedule = &store.schedules()[0];
        let last = schedule.last_execution.as_ref().unwrap();
        assert_eq!(last.outcome, ScheduleExecutionOutcome::Failed);
        assert_eq!(last.finished_at_unix_ms, Some(60_500));
        assert_eq!(schedule.next_run_unix_ms, Some(120_000));
    }

    #[cfg(debug_assertions)]
    #[test]
    fn development_path_is_based_on_the_daemon_checkout() {
        let expected = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap()
            .join(".data/griffon/scheduler/schedules.json");
        assert_eq!(scheduler_data_path().unwrap(), expected);
    }
}
