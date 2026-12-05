use std::io;
use std::io::{Read, Write};

use crate::ipc_header::{Frame, MsgType};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct PluginInfoDto {
    pub pid: u32,
    pub status: bool,
    pub plugin_uuid: [u8; 16],
    pub name: String,
    pub path: String,
    pub functions: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(tag = "kind")]
pub enum ScheduleRecurrence {
    Weekly {
        /// ISO weekdays, from Monday (1) through Sunday (7).
        weekdays: Vec<u8>,
        hour: u8,
        minute: u8,
    },
    Interval {
        every: u32,
        unit: ScheduleIntervalUnit,
    },
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleIntervalUnit {
    Minutes,
    Hours,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct ScheduleDefinition {
    pub plugin_uuid: [u8; 16],
    pub function_name: String,
    pub args: Vec<String>,
    pub recurrence: ScheduleRecurrence,
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
pub enum ScheduleExecutionOutcome {
    Running,
    Succeeded,
    Failed,
    Skipped,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct ScheduleExecutionSummary {
    pub occurrence_key: String,
    pub started_at_unix_ms: i64,
    pub finished_at_unix_ms: Option<i64>,
    pub outcome: ScheduleExecutionOutcome,
    pub message: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct ScheduleDto {
    pub id: String,
    pub definition: ScheduleDefinition,
    pub enabled: bool,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    pub anchor_unix_ms: i64,
    pub next_run_unix_ms: Option<i64>,
    /// The pending occurrence's stable wall-clock or interval identity.
    pub next_occurrence_key: Option<String>,
    pub last_execution: Option<ScheduleExecutionSummary>,
}

#[derive(Debug, Serialize, Deserialize)]
pub enum InterfaceRequest {
    RefreshPlugins,
    SwitchStatusPlugin {
        plugin_uuid: [u8; 16],
    },
    KillPlugin {
        plugin_uuid: [u8; 16],
    },
    CallPlugin {
        plugin_uuid: [u8; 16],
        fn_name: String,
        args: Vec<String>,
    },
    SwitchStatusNotification {
        plugin_uuid: [u8; 16],
    },

    TestUnimplemented,
    ListSchedules,
    SaveSchedule {
        id: Option<String>,
        definition: ScheduleDefinition,
    },
    SetScheduleEnabled {
        id: String,
        enabled: bool,
    },
    DeleteSchedule {
        id: String,
    },
}

#[derive(Debug, Serialize, Deserialize)]
pub enum InterfaceResponse {
    Ok {
        request_id: u32,
    },
    Error {
        request_id: u32,
        message: String,
    },
    Plugins {
        request_id: u32,
        plugins: Vec<PluginInfoDto>,
    },
    CallAccepted {
        request_id: u32,
    },
    CallResult {
        request_id: u32,
        ok: bool,
        output: String,
    },
    SwitchDone {
        request_id: u32,
        enable: bool, // true = on | false = off
    },
    Schedules {
        request_id: u32,
        schedules: Vec<ScheduleDto>,
    },
    ScheduleSaved {
        request_id: u32,
        schedule: Box<ScheduleDto>,
    },
    ScheduleDeleted {
        request_id: u32,
    },
}

pub fn format_uuid_bytes(uuid: &[u8; 16]) -> String {
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        uuid[0],
        uuid[1],
        uuid[2],
        uuid[3],
        uuid[4],
        uuid[5],
        uuid[6],
        uuid[7],
        uuid[8],
        uuid[9],
        uuid[10],
        uuid[11],
        uuid[12],
        uuid[13],
        uuid[14],
        uuid[15],
    )
}

pub fn parse_uuid_16(plugin_uuid_str: Option<&str>) -> Option<[u8; 16]> {
    match plugin_uuid_str {
        Some(uuid_str) => match Uuid::parse_str(uuid_str) {
            Ok(uuid) => Some(*uuid.as_bytes()),
            Err(_) => None,
        },
        None => None,
    }
}

pub fn alloc_request_id(mut id_request: u32) -> u32 {
    id_request = id_request.wrapping_add(1);
    if id_request == 0 {
        id_request = 1;
    }
    id_request
}

pub fn send_interface_request<W: Write>(
    w: &mut W,
    req: &InterfaceRequest,
    request_id: u32,
) -> io::Result<()> {
    let payload = to_cbor(req)?;
    let frame = Frame::new(MsgType::InterfaceRequest, request_id, payload);
    frame.write_to(w)
}

pub fn recv_interface_request<R: Read>(r: &mut R) -> io::Result<(Frame, InterfaceRequest)> {
    let frame = Frame::read_from(r)?;

    let req = match frame.mtype {
        MsgType::InterfaceRequest => from_cbor(&frame.payload)?,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "expected InterfaceRequest",
            ));
        }
    };

    Ok((frame, req))
}

pub fn send_interface_response<W: Write>(w: &mut W, resp: &InterfaceResponse) -> io::Result<()> {
    let payload = to_cbor(resp)?;
    let frame = Frame::new(MsgType::InterfaceResponse, 0, payload);
    frame.write_to(w)
}

pub fn recv_interface_response<R: Read>(r: &mut R) -> io::Result<InterfaceResponse> {
    let frame = Frame::read_from(r)?;

    match frame.mtype {
        MsgType::InterfaceResponse => from_cbor(&frame.payload),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "expected InterfaceResponse",
        )),
    }
}

fn to_cbor<T: Serialize>(v: &T) -> io::Result<Vec<u8>> {
    serde_cbor::to_vec(v).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

fn from_cbor<T: for<'de> Deserialize<'de>>(bytes: &[u8]) -> io::Result<T> {
    serde_cbor::from_slice(bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn weekly_definition() -> ScheduleDefinition {
        ScheduleDefinition {
            plugin_uuid: *b"test-plugin-uuid",
            function_name: "report".into(),
            args: vec!["first".into(), "an argument with spaces".into()],
            recurrence: ScheduleRecurrence::Weekly {
                weekdays: vec![1, 7],
                hour: 23,
                minute: 45,
            },
        }
    }

    #[test]
    fn schedule_recurrence_serializes_with_a_kind_tag() {
        use serde_cbor::Value;

        for (recurrence, kind) in [
            (weekly_definition().recurrence, "Weekly"),
            (interval_definition().recurrence, "Interval"),
        ] {
            let encoded = to_cbor(&recurrence).unwrap();
            let Value::Map(fields) = from_cbor(&encoded).unwrap() else {
                panic!("expected a CBOR map for {recurrence:?}");
            };
            assert_eq!(
                fields.get(&Value::Text("kind".into())),
                Some(&Value::Text(kind.into()))
            );
        }
    }

    fn interval_definition() -> ScheduleDefinition {
        ScheduleDefinition {
            recurrence: ScheduleRecurrence::Interval {
                every: 12,
                unit: ScheduleIntervalUnit::Hours,
            },
            ..weekly_definition()
        }
    }

    fn round_trip_request(request: &InterfaceRequest, request_id: u32) -> InterfaceRequest {
        let mut wire = Vec::new();
        send_interface_request(&mut wire, request, request_id).unwrap();
        let (frame, decoded) = recv_interface_request(&mut wire.as_slice()).unwrap();
        assert_eq!(frame.request_id, request_id);
        decoded
    }

    #[test]
    fn schedule_requests_round_trip_with_request_id() {
        assert!(matches!(
            round_trip_request(&InterfaceRequest::ListSchedules, 31),
            InterfaceRequest::ListSchedules
        ));

        for (request_id, id, definition) in [
            (32, None, weekly_definition()),
            (33, Some("schedule-1".to_string()), interval_definition()),
        ] {
            let decoded = round_trip_request(
                &InterfaceRequest::SaveSchedule {
                    id: id.clone(),
                    definition: definition.clone(),
                },
                request_id,
            );
            let InterfaceRequest::SaveSchedule {
                id: decoded_id,
                definition: decoded_definition,
            } = decoded
            else {
                panic!("expected SaveSchedule, got {decoded:?}");
            };
            assert_eq!(decoded_id, id);
            assert_eq!(decoded_definition, definition);
        }

        assert!(matches!(
            round_trip_request(
                &InterfaceRequest::SetScheduleEnabled {
                    id: "schedule-2".into(),
                    enabled: true,
                },
                34
            ),
            InterfaceRequest::SetScheduleEnabled { id, enabled: true } if id == "schedule-2"
        ));

        assert!(matches!(
            round_trip_request(
                &InterfaceRequest::DeleteSchedule { id: "schedule-3".into() },
                35
            ),
            InterfaceRequest::DeleteSchedule { id } if id == "schedule-3"
        ));
    }

    fn round_trip_response(response: &InterfaceResponse) -> InterfaceResponse {
        let mut wire = Vec::new();
        send_interface_response(&mut wire, response).unwrap();
        recv_interface_response(&mut wire.as_slice()).unwrap()
    }

    #[test]
    fn schedule_responses_round_trip_with_request_id() {
        let weekly = ScheduleDto {
            id: "schedule-1".into(),
            definition: weekly_definition(),
            enabled: true,
            created_at_unix_ms: 100,
            updated_at_unix_ms: 200,
            anchor_unix_ms: 300,
            next_run_unix_ms: Some(400),
            next_occurrence_key: Some("weekly:2026-06-08T23:45".into()),
            last_execution: Some(ScheduleExecutionSummary {
                occurrence_key: "weekly-1".into(),
                started_at_unix_ms: 350,
                finished_at_unix_ms: Some(351),
                outcome: ScheduleExecutionOutcome::Succeeded,
                message: "Finished".into(),
            }),
        };
        let interval = ScheduleDto {
            id: "schedule-2".into(),
            definition: interval_definition(),
            next_run_unix_ms: Some(43_200_300),
            next_occurrence_key: Some("interval:300:1".into()),
            last_execution: None,
            ..weekly.clone()
        };
        let disabled = ScheduleDto {
            id: "schedule-3".into(),
            enabled: false,
            next_run_unix_ms: None,
            next_occurrence_key: None,
            ..interval.clone()
        };
        let schedules = vec![weekly, interval.clone(), disabled];

        assert!(matches!(
            round_trip_response(&InterfaceResponse::Schedules {
                request_id: 31,
                schedules: schedules.clone(),
            }),
            InterfaceResponse::Schedules { request_id: 31, schedules: decoded }
                if decoded == schedules
        ));
        assert!(matches!(
            round_trip_response(&InterfaceResponse::ScheduleSaved {
                request_id: 33,
                schedule: Box::new(interval.clone()),
            }),
            InterfaceResponse::ScheduleSaved { request_id: 33, schedule } if *schedule == interval
        ));
        assert!(matches!(
            round_trip_response(&InterfaceResponse::ScheduleDeleted { request_id: 35 }),
            InterfaceResponse::ScheduleDeleted { request_id: 35 }
        ));
        assert!(matches!(
            round_trip_response(&InterfaceResponse::Error {
                request_id: 36,
                message: "Schedule not found".into(),
            }),
            InterfaceResponse::Error { request_id: 36, message } if message == "Schedule not found"
        ));
    }
}
