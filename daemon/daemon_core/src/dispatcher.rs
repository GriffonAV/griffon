use std::collections::HashMap;
use std::collections::VecDeque;
use std::io;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ipc_protocol::ipc_payload_interface::{
    InterfaceResponse, ScheduleDefinition, ScheduleExecutionOutcome, format_uuid_bytes,
};
use ipc_protocol::ipc_payload_runner::CallPayload;
use logger::Logger;

use crate::notification::{NotificationConfig, send_plugin_response_notification};
use crate::scheduler::{DueOccurrence, SchedulerStore, due_occurrence, scheduler_data_path};
use crate::types::DaemonTask;

static LOGGER_DISPATCHER: Logger = if cfg!(debug_assertions) {
    Logger::new("DISPATCHER", logger::LogLevel::Debug, None)
} else {
    Logger::new(
        "DISPATCHER",
        logger::LogLevel::Debug,
        Some("/var/log/griffon/griffon-daemon.log"),
    )
};

struct PendingCall {
    request_id: u32,
    plugin_uuid: [u8; 16],
    plugin_name: String,
    function_name: String,
    runner_pid: u32,
    reply_tx: Sender<InterfaceResponse>,
}

#[derive(Clone)]
struct ScheduledCall {
    schedule_id: String,
    occurrence_key: String,
    plugin_uuid: [u8; 16],
    plugin_name: String,
    function_name: String,
    runner_pid: u32,
}

struct SchedulerRuntime {
    store: SchedulerStore,
    path: std::path::PathBuf,
}

struct ScheduledCompletion {
    call: ScheduledCall,
    outcome: ScheduleExecutionOutcome,
    message: String,
    finished_at: i64,
}

pub fn start_dispatcher(task_rx: Receiver<DaemonTask>, plugin_dir_path: &'static str) {
    thread::spawn(move || {
        LOGGER_DISPATCHER.debug("Started");

        let mut pm = plugin_manager::PluginManager::new(plugin_dir_path);
        pm.scan_dir();

        let mut pending_calls: HashMap<u32, PendingCall> = HashMap::new();
        let mut scheduled_calls: HashMap<u32, ScheduledCall> = HashMap::new();
        let mut scheduled_completions = VecDeque::new();
        let mut scheduler = match initialize_scheduler() {
            Ok(scheduler) => Some(scheduler),
            Err(error) => {
                LOGGER_DISPATCHER.error(format!("Scheduler unavailable: {error}"));
                None
            }
        };

        loop {
            match task_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(task) => match task {
                    DaemonTask::SwitchStatusNotification {
                        request_id,
                        plugin_uuid,
                        reply_tx,
                    } => {
                        let response = handle_switch_notification(request_id, plugin_uuid);

                        send_response(reply_tx, response, "notification switch");
                    }

                    DaemonTask::SwitchStatusPlugin {
                        request_id,
                        plugin_uuid,
                        reply_tx,
                    } => {
                        let response = handle_switch_plugin(&mut pm, request_id, plugin_uuid);

                        send_response(reply_tx, response, "plugin switch");
                    }

                    DaemonTask::RefreshPlugins {
                        request_id,
                        reply_tx,
                    } => {
                        let response = handle_refresh_plugins(&mut pm, request_id);

                        send_response(reply_tx, response, "plugin refresh");
                    }

                    DaemonTask::ListSchedules {
                        request_id,
                        reply_tx,
                    } => {
                        let response = with_scheduler(&mut scheduler, request_id, |runtime| {
                            list_schedules(runtime, request_id)
                        });
                        send_response(reply_tx, response, "scheduler list");
                    }
                    DaemonTask::SaveSchedule {
                        request_id,
                        id,
                        definition,
                        reply_tx,
                    } => {
                        let response = with_scheduler(&mut scheduler, request_id, |runtime| {
                            save_schedule(runtime, &pm, request_id, id.as_deref(), definition)
                        });
                        send_response(reply_tx, response, "scheduler save");
                    }
                    DaemonTask::SetScheduleEnabled {
                        request_id,
                        id,
                        enabled,
                        reply_tx,
                    } => {
                        let response = with_scheduler(&mut scheduler, request_id, |runtime| {
                            set_schedule_enabled(runtime, request_id, &id, enabled)
                        });
                        send_response(reply_tx, response, "scheduler enable");
                    }
                    DaemonTask::DeleteSchedule {
                        request_id,
                        id,
                        reply_tx,
                    } => {
                        let response = with_scheduler(&mut scheduler, request_id, |runtime| {
                            delete_schedule(runtime, request_id, &id)
                        });
                        send_response(reply_tx, response, "scheduler delete");
                    }

                    DaemonTask::CallPlugin {
                        request_id,
                        plugin_uuid,
                        fn_name,
                        args,
                        reply_tx,
                    } => {
                        let function_name = fn_name.clone();
                        let call = CallPayload { fn_name, args };
                        let runner_pid = pm
                            .list_plugins()
                            .into_iter()
                            .find(|plugin| plugin.plugin_uuid == plugin_uuid)
                            .map_or(0, |plugin| plugin.pid);

                        let plugin_name = pm
                            .get_plugin_name(plugin_uuid)
                            .unwrap_or_else(|| format_uuid_bytes(&plugin_uuid));

                        match pm.send_call(plugin_uuid, call) {
                            Ok(plugin_request_id) => {
                                LOGGER_DISPATCHER.debug(format!(
                                    "Plugin call sent: client request={}, plugin request={}",
                                    request_id, plugin_request_id,
                                ));

                                pending_calls.insert(
                                    plugin_request_id,
                                    PendingCall {
                                        request_id,
                                        plugin_uuid,
                                        plugin_name,
                                        function_name,
                                        runner_pid,
                                        reply_tx,
                                    },
                                );
                            }

                            Err(e) => {
                                LOGGER_DISPATCHER.error(format!("Send call failed: {e}"));

                                send_response(
                                    reply_tx,
                                    InterfaceResponse::Error {
                                        request_id,
                                        message: format!("send_call failed: {e}"),
                                    },
                                    "plugin call",
                                );
                            }
                        }
                    }
                },

                Err(RecvTimeoutError::Timeout) => {}

                Err(RecvTimeoutError::Disconnected) => {
                    LOGGER_DISPATCHER.warn("Task channel disconnected; stopping dispatcher");
                    break;
                }
            }

            while let Some(event) = pm.try_recv_event() {
                let plugin_request_id = match &event {
                    plugin_manager::PluginEvent::Result { request_id, .. }
                    | plugin_manager::PluginEvent::Error { request_id, .. } => Some(*request_id),
                    _ => None,
                };

                if let Some(plugin_request_id) = plugin_request_id {
                    if let Some(scheduled) = scheduled_calls.remove(&plugin_request_id) {
                        queue_scheduled_event(&mut scheduled_completions, &scheduled, event);
                        continue;
                    }

                    match pending_calls.remove(&plugin_request_id) {
                        Some(pending) => {
                            let response = handle_plugin_event_response(
                                pending.request_id,
                                pending.plugin_uuid,
                                &pending.plugin_name,
                                &pending.function_name,
                                event,
                            );

                            send_response(pending.reply_tx, response, "plugin call");
                        }
                        None => {
                            LOGGER_DISPATCHER.warn(format!(
                                "Received an event for unknown plugin request {}",
                                plugin_request_id,
                            ));
                        }
                    }

                    continue;
                }

                match event {
                    plugin_manager::PluginEvent::Closed { pid, reason } => {
                        LOGGER_DISPATCHER.error(format!("Plugin runner {pid} closed: {reason}",));
                        fail_runner_calls(
                            &mut scheduled_calls,
                            &mut scheduled_completions,
                            pid,
                            &reason,
                            current_unix_ms(),
                        );
                        fail_interactive_runner_calls(&mut pending_calls, pid, &reason);
                    }

                    plugin_manager::PluginEvent::Heartbeat { pid } => {
                        LOGGER_DISPATCHER.debug(format!("Heartbeat received from runner {pid}",));
                    }

                    _ => {}
                }
            }

            if let Some(runtime) = scheduler.as_mut() {
                retry_scheduled_completions(runtime, &mut scheduled_completions);
                process_scheduler_tick(
                    runtime,
                    &mut pm,
                    &mut scheduled_calls,
                    &mut scheduled_completions,
                );
            }
        }
    });
}

fn initialize_scheduler() -> io::Result<SchedulerRuntime> {
    let path = scheduler_data_path()?;
    let mut prepared = SchedulerStore::load(&path)?;
    prepared.prepare_startup(current_unix_ms())?;
    prepared.save_atomic(&path)?;
    Ok(SchedulerRuntime {
        store: prepared,
        path,
    })
}

fn current_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

fn with_scheduler(
    scheduler: &mut Option<SchedulerRuntime>,
    request_id: u32,
    operation: impl FnOnce(&mut SchedulerRuntime) -> io::Result<InterfaceResponse>,
) -> InterfaceResponse {
    let result = scheduler
        .as_mut()
        .ok_or_else(|| io::Error::other("Scheduler is unavailable"))
        .and_then(operation);
    result.unwrap_or_else(|error| InterfaceResponse::Error {
        request_id,
        message: format!("Scheduler request failed: {error}"),
    })
}

fn commit_store(runtime: &mut SchedulerRuntime, candidate: SchedulerStore) -> io::Result<()> {
    candidate.save_atomic(&runtime.path)?;
    runtime.store = candidate;
    Ok(())
}

fn list_schedules(runtime: &SchedulerRuntime, request_id: u32) -> io::Result<InterfaceResponse> {
    Ok(InterfaceResponse::Schedules {
        request_id,
        schedules: runtime.store.schedules().to_vec(),
    })
}

fn plugin_exposes_definition(
    pm: &plugin_manager::PluginManager,
    definition: &ScheduleDefinition,
) -> bool {
    pm.list_plugins().iter().any(|plugin| {
        plugin.plugin_uuid == definition.plugin_uuid
            && plugin.status
            && plugin
                .functions
                .iter()
                .any(|function| function == &definition.function_name)
    })
}

fn save_schedule(
    runtime: &mut SchedulerRuntime,
    pm: &plugin_manager::PluginManager,
    request_id: u32,
    id: Option<&str>,
    definition: ScheduleDefinition,
) -> io::Result<InterfaceResponse> {
    if !plugin_exposes_definition(pm, &definition) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Plugin must be enabled and expose the selected function",
        ));
    }
    let mut candidate = runtime.store.clone();
    let schedule = candidate.upsert(id, definition, current_unix_ms())?;
    commit_store(runtime, candidate)?;
    Ok(InterfaceResponse::ScheduleSaved {
        request_id,
        schedule: Box::new(schedule),
    })
}

fn set_schedule_enabled(
    runtime: &mut SchedulerRuntime,
    request_id: u32,
    id: &str,
    enabled: bool,
) -> io::Result<InterfaceResponse> {
    let mut candidate = runtime.store.clone();
    candidate.set_enabled(id, enabled, current_unix_ms())?;
    let schedule = candidate
        .schedules()
        .iter()
        .find(|schedule| schedule.id == id)
        .cloned()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Schedule not found"))?;
    commit_store(runtime, candidate)?;
    Ok(InterfaceResponse::ScheduleSaved {
        request_id,
        schedule: Box::new(schedule),
    })
}

fn delete_schedule(
    runtime: &mut SchedulerRuntime,
    request_id: u32,
    id: &str,
) -> io::Result<InterfaceResponse> {
    let mut candidate = runtime.store.clone();
    candidate.delete(id)?;
    commit_store(runtime, candidate)?;
    Ok(InterfaceResponse::ScheduleDeleted { request_id })
}

fn process_scheduler_tick(
    runtime: &mut SchedulerRuntime,
    pm: &mut plugin_manager::PluginManager,
    pending: &mut HashMap<u32, ScheduledCall>,
    completions: &mut VecDeque<ScheduledCompletion>,
) {
    let now = current_unix_ms();
    let mut refreshed = runtime.store.clone();
    match refreshed.refresh_weekly_times(now) {
        Ok(true) => {
            if let Err(error) = commit_store(runtime, refreshed) {
                LOGGER_DISPATCHER.error(format!(
                    "Could not persist weekly scheduler refresh; execution paused: {error}"
                ));
                return;
            }
        }
        Ok(false) => {}
        Err(error) => {
            LOGGER_DISPATCHER.error(format!("Could not refresh weekly schedules: {error}"));
            return;
        }
    }

    let due: Vec<(String, DueOccurrence)> = runtime
        .store
        .schedules()
        .iter()
        .filter_map(|schedule| match due_occurrence(schedule, now) {
            Ok(Some(occurrence)) => Some((schedule.id.clone(), occurrence)),
            Ok(None) => None,
            Err(error) => {
                LOGGER_DISPATCHER.error(format!(
                    "Could not calculate schedule {}: {error}",
                    schedule.id
                ));
                None
            }
        })
        .collect();

    for (schedule_id, occurrence) in due {
        if completions
            .iter()
            .any(|completion| completion.call.schedule_id == schedule_id)
        {
            continue;
        }
        let mut candidate = runtime.store.clone();
        let claimed = match candidate.claim_occurrence(&schedule_id, occurrence.clone(), now) {
            Ok(claimed) => claimed,
            Err(error) => {
                LOGGER_DISPATCHER.error(format!("Could not claim schedule {schedule_id}: {error}"));
                continue;
            }
        };
        if !claimed {
            continue;
        }
        if let Err(error) = commit_store(runtime, candidate) {
            LOGGER_DISPATCHER.error(format!(
                "Could not persist schedule {schedule_id} claim; plugin was not called: {error}"
            ));
            continue;
        }

        if pending.values().any(|call| call.schedule_id == schedule_id) {
            finish_scheduled(
                completions,
                &ScheduledCall {
                    schedule_id: schedule_id.clone(),
                    occurrence_key: occurrence.key,
                    plugin_uuid: [0; 16],
                    plugin_name: String::new(),
                    function_name: String::new(),
                    runner_pid: 0,
                },
                ScheduleExecutionOutcome::Skipped,
                "Previous scheduled call is still running",
                now,
            );
            continue;
        }

        let Some(schedule) = runtime
            .store
            .schedules()
            .iter()
            .find(|schedule| schedule.id == schedule_id)
            .cloned()
        else {
            continue;
        };
        let Some(plugin) = pm.list_plugins().into_iter().find(|plugin| {
            plugin.plugin_uuid == schedule.definition.plugin_uuid
                && plugin.status
                && plugin
                    .functions
                    .iter()
                    .any(|function| function == &schedule.definition.function_name)
        }) else {
            finish_scheduled(
                completions,
                &ScheduledCall {
                    schedule_id,
                    occurrence_key: occurrence.key,
                    plugin_uuid: schedule.definition.plugin_uuid,
                    plugin_name: format_uuid_bytes(&schedule.definition.plugin_uuid),
                    function_name: schedule.definition.function_name,
                    runner_pid: 0,
                },
                ScheduleExecutionOutcome::Failed,
                "Plugin is missing, disabled, or no longer exposes the function",
                now,
            );
            continue;
        };

        let call = CallPayload {
            fn_name: schedule.definition.function_name.clone(),
            args: schedule.definition.args.clone(),
        };
        match pm.send_call(schedule.definition.plugin_uuid, call) {
            Ok(plugin_request_id) => {
                pending.insert(
                    plugin_request_id,
                    ScheduledCall {
                        schedule_id,
                        occurrence_key: occurrence.key,
                        plugin_uuid: schedule.definition.plugin_uuid,
                        plugin_name: plugin.name,
                        function_name: schedule.definition.function_name,
                        runner_pid: plugin.pid,
                    },
                );
            }
            Err(error) => {
                finish_scheduled(
                    completions,
                    &ScheduledCall {
                        schedule_id,
                        occurrence_key: occurrence.key,
                        plugin_uuid: schedule.definition.plugin_uuid,
                        plugin_name: plugin.name,
                        function_name: schedule.definition.function_name,
                        runner_pid: plugin.pid,
                    },
                    ScheduleExecutionOutcome::Failed,
                    &format!("Plugin call could not be sent: {error}"),
                    now,
                );
            }
        }
    }
}

fn queue_scheduled_event(
    completions: &mut VecDeque<ScheduledCompletion>,
    scheduled: &ScheduledCall,
    event: plugin_manager::PluginEvent,
) {
    match event {
        plugin_manager::PluginEvent::Result { ok, output, .. } => {
            send_plugin_notification(
                scheduled.plugin_uuid,
                &scheduled.plugin_name,
                &scheduled.function_name,
                ok,
            );
            queue_scheduled_completion(
                completions,
                scheduled,
                if ok {
                    ScheduleExecutionOutcome::Succeeded
                } else {
                    ScheduleExecutionOutcome::Failed
                },
                &output,
                current_unix_ms(),
            );
        }
        plugin_manager::PluginEvent::Error { message, .. } => {
            send_plugin_notification(
                scheduled.plugin_uuid,
                &scheduled.plugin_name,
                &scheduled.function_name,
                false,
            );
            queue_scheduled_completion(
                completions,
                scheduled,
                ScheduleExecutionOutcome::Failed,
                &message,
                current_unix_ms(),
            );
        }
        _ => {}
    }
}

fn fail_runner_calls(
    pending: &mut HashMap<u32, ScheduledCall>,
    completions: &mut VecDeque<ScheduledCompletion>,
    runner_pid: u32,
    reason: &str,
    finished_at: i64,
) {
    let affected: Vec<_> = pending
        .iter()
        .filter_map(|(request_id, call)| (call.runner_pid == runner_pid).then_some(*request_id))
        .collect();
    for request_id in affected {
        if let Some(scheduled) = pending.remove(&request_id) {
            queue_scheduled_completion(
                completions,
                &scheduled,
                ScheduleExecutionOutcome::Failed,
                &format!("Plugin runner closed: {reason}"),
                finished_at,
            );
        }
    }
}

fn fail_interactive_runner_calls(
    pending: &mut HashMap<u32, PendingCall>,
    runner_pid: u32,
    reason: &str,
) {
    let affected: Vec<_> = pending
        .iter()
        .filter_map(|(request_id, call)| (call.runner_pid == runner_pid).then_some(*request_id))
        .collect();
    for plugin_request_id in affected {
        if let Some(call) = pending.remove(&plugin_request_id) {
            send_response(
                call.reply_tx,
                InterfaceResponse::Error {
                    request_id: call.request_id,
                    message: format!("Plugin runner closed: {reason}"),
                },
                "plugin call",
            );
        }
    }
}

fn finish_scheduled(
    completions: &mut VecDeque<ScheduledCompletion>,
    scheduled: &ScheduledCall,
    outcome: ScheduleExecutionOutcome,
    message: &str,
    finished_at: i64,
) {
    queue_scheduled_completion(completions, scheduled, outcome, message, finished_at);
}

fn queue_scheduled_completion(
    completions: &mut VecDeque<ScheduledCompletion>,
    call: &ScheduledCall,
    outcome: ScheduleExecutionOutcome,
    message: &str,
    finished_at: i64,
) {
    completions.push_back(ScheduledCompletion {
        call: call.clone(),
        outcome,
        message: message.to_string(),
        finished_at,
    });
}

fn retry_scheduled_completions(
    runtime: &mut SchedulerRuntime,
    completions: &mut VecDeque<ScheduledCompletion>,
) {
    let retry_count = completions.len();
    for _ in 0..retry_count {
        let Some(completion) = completions.pop_front() else {
            break;
        };
        let still_latest_running = runtime.store.schedules().iter().any(|schedule| {
            schedule.id == completion.call.schedule_id
                && schedule.last_execution.as_ref().is_some_and(|last| {
                    last.occurrence_key == completion.call.occurrence_key
                        && last.outcome == ScheduleExecutionOutcome::Running
                })
        });
        if !still_latest_running {
            continue;
        }

        let mut candidate = runtime.store.clone();
        let result = candidate.finish_occurrence(
            &completion.call.schedule_id,
            &completion.call.occurrence_key,
            completion.finished_at,
            completion.outcome,
            &completion.message,
        );
        if let Err(error) = result {
            LOGGER_DISPATCHER.error(format!(
                "Could not stage completion for schedule {}: {error}",
                completion.call.schedule_id
            ));
            completions.push_back(completion);
            continue;
        }
        if let Err(error) = commit_store(runtime, candidate) {
            LOGGER_DISPATCHER.error(format!(
                "Could not persist completion for schedule {}; will retry: {error}",
                completion.call.schedule_id
            ));
            completions.push_back(completion);
        }
    }
}

fn handle_switch_notification(request_id: u32, plugin_uuid: [u8; 16]) -> InterfaceResponse {
    LOGGER_DISPATCHER.debug(format!(
        "Switching notification status for plugin {}",
        format_uuid_bytes(&plugin_uuid)
    ));

    match NotificationConfig::switch_plugin_notification(plugin_uuid) {
        Ok(enable) => InterfaceResponse::SwitchDone { request_id, enable },
        Err(e) => InterfaceResponse::Error {
            request_id,
            message: format!(
                "Failed to switch notification status for plugin {}: {e}",
                format_uuid_bytes(&plugin_uuid)
            ),
        },
    }
}

fn handle_switch_plugin(
    pm: &mut plugin_manager::PluginManager,
    request_id: u32,
    plugin_uuid: [u8; 16],
) -> InterfaceResponse {
    LOGGER_DISPATCHER.debug(format!(
        "Switch status plugin {}",
        format_uuid_bytes(&plugin_uuid)
    ));

    match pm.switch_status_plugin(plugin_uuid) {
        Ok(enable) => InterfaceResponse::SwitchDone { request_id, enable },
        Err(e) => InterfaceResponse::Error {
            request_id,
            message: format!(
                "Failed to switch plugin {}: {e}",
                format_uuid_bytes(&plugin_uuid)
            ),
        },
    }
}

fn handle_refresh_plugins(
    pm: &mut plugin_manager::PluginManager,
    request_id: u32,
) -> InterfaceResponse {
    LOGGER_DISPATCHER.debug("Refreshing plugins");

    pm.scan_dir();

    InterfaceResponse::Plugins {
        request_id,
        plugins: pm.list_plugins(),
    }
}

fn handle_plugin_event_response(
    request_id: u32,
    plugin_uuid: [u8; 16],
    plugin_name: &str,
    function_name: &str,
    plugin_event: plugin_manager::PluginEvent,
) -> InterfaceResponse {
    match plugin_event {
        plugin_manager::PluginEvent::Result { ok, output, .. } => {
            send_plugin_notification(plugin_uuid, plugin_name, function_name, ok);

            InterfaceResponse::CallResult {
                request_id,
                ok,
                output,
            }
        }

        plugin_manager::PluginEvent::Error { message, .. } => {
            send_plugin_notification(plugin_uuid, plugin_name, function_name, false);

            InterfaceResponse::CallResult {
                request_id,
                ok: false,
                output: message,
            }
        }

        plugin_manager::PluginEvent::Closed { reason, .. } => InterfaceResponse::Error {
            request_id,
            message: format!("Plugin closed: {reason}"),
        },

        _ => InterfaceResponse::Error {
            request_id,
            message: "Unexpected message type while waiting for response".to_string(),
        },
    }
}

fn send_plugin_notification(
    plugin_uuid: [u8; 16],
    plugin_name: &str,
    function_name: &str,
    ok: bool,
) {
    if let Err(e) = send_plugin_response_notification(plugin_uuid, plugin_name, function_name, ok) {
        LOGGER_DISPATCHER.error(format!("Failed to send notification: {e}"));
    }
}

fn send_response(reply_tx: Sender<InterfaceResponse>, response: InterfaceResponse, context: &str) {
    LOGGER_DISPATCHER.debug(format!("Sending {context} response: {response:?}"));

    if let Err(e) = reply_tx.send(response) {
        LOGGER_DISPATCHER.error(format!(
            "Failed to send {context} response to client thread: {e}"
        ));
    }
}

#[cfg(test)]
mod notification_switch {
    use super::*;

    #[test]
    fn returns_a_response_with_the_request_id() {
        let _guard = crate::notification::TEST_CONFIG_LOCK.lock().unwrap();
        let response = handle_switch_notification(102, [8u8; 16]);

        match response {
            InterfaceResponse::SwitchDone { request_id, .. }
            | InterfaceResponse::Error { request_id, .. } => assert_eq!(request_id, 102),
            _ => panic!("Unexpected response type"),
        }
    }
}

#[cfg(test)]
mod plugin_events {
    use super::*;
    use plugin_manager::PluginEvent;

    #[test]
    fn converts_plugin_events_into_interface_responses() {
        let uuid = [0u8; 16];

        let result = PluginEvent::Result {
            pid: 1,
            request_id: 1,
            ok: true,
            output: "ok".into(),
        };
        assert!(matches!(
            handle_plugin_event_response(10, uuid, "p", "f", result),
            InterfaceResponse::CallResult {
                request_id: 10,
                ok: true,
                output
            } if output == "ok"
        ));

        let error = PluginEvent::Error {
            pid: 1,
            request_id: 1,
            message: "err".into(),
        };
        assert!(matches!(
            handle_plugin_event_response(11, uuid, "p", "f", error),
            InterfaceResponse::CallResult {
                request_id: 11,
                ok: false,
                output
            } if output == "err"
        ));

        let closed = PluginEvent::Closed {
            pid: 1,
            reason: "exit".into(),
        };
        assert!(matches!(
            handle_plugin_event_response(12, uuid, "p", "f", closed),
            InterfaceResponse::Error { request_id: 12, message }
                if message == "Plugin closed: exit"
        ));

        assert!(matches!(
            handle_plugin_event_response(13, uuid, "p", "f", PluginEvent::Heartbeat { pid: 1 }),
            InterfaceResponse::Error { request_id: 13, message }
                if message == "Unexpected message type while waiting for response"
        ));
    }
}

#[cfg(test)]
mod response_delivery {
    use super::*;

    #[test]
    fn sends_response_to_client() {
        let (tx, rx) = std::sync::mpsc::channel();
        send_response(
            tx,
            InterfaceResponse::Error {
                request_id: 1,
                message: "test".into(),
            },
            "test_context",
        );

        assert!(matches!(
            rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            InterfaceResponse::Error { request_id: 1, .. }
        ));
    }

    #[test]
    fn handles_disconnected_client() {
        let (tx, rx) = std::sync::mpsc::channel();
        drop(rx);

        send_response(
            tx,
            InterfaceResponse::Error {
                request_id: 7,
                message: "client disconnected".into(),
            },
            "test_context",
        );
    }
}

#[cfg(test)]
mod task_routing {
    use super::*;
    use std::sync::Mutex;

    static RUNNER_ENV_LOCK: Mutex<()> = Mutex::new(());

    struct RunnerEnvRestore(Option<std::ffi::OsString>);

    impl Drop for RunnerEnvRestore {
        fn drop(&mut self) {
            match self.0.take() {
                Some(path) => unsafe { std::env::set_var("GRIFFON_RUNNER_BINARY", path) },
                None => unsafe { std::env::remove_var("GRIFFON_RUNNER_BINARY") },
            }
        }
    }

    #[test]
    fn routes_plugin_tasks_without_launching_external_runner() {
        let _guard = RUNNER_ENV_LOCK.lock().unwrap();
        let _restore_env = RunnerEnvRestore(std::env::var_os("GRIFFON_RUNNER_BINARY"));
        let temp_dir = tempfile::tempdir().expect("create plugin directory");
        // The plugin directory is empty, so this path is only used to
        // construct PluginManager; the dispatcher never launches it.
        unsafe { std::env::set_var("GRIFFON_RUNNER_BINARY", temp_dir.path().join("fake-runner")) };

        let plugin_dir: &'static str = Box::leak(
            temp_dir
                .path()
                .to_string_lossy()
                .into_owned()
                .into_boxed_str(),
        );
        let (task_tx, task_rx) = std::sync::mpsc::channel();
        start_dispatcher(task_rx, plugin_dir);

        let (switch_tx, switch_rx) = std::sync::mpsc::channel();
        task_tx
            .send(crate::types::DaemonTask::SwitchStatusPlugin {
                request_id: 21,
                plugin_uuid: [2; 16],
                reply_tx: switch_tx,
            })
            .unwrap();

        let (refresh_tx, refresh_rx) = std::sync::mpsc::channel();
        task_tx
            .send(crate::types::DaemonTask::RefreshPlugins {
                request_id: 22,
                reply_tx: refresh_tx,
            })
            .unwrap();

        let (call_tx, call_rx) = std::sync::mpsc::channel();
        task_tx
            .send(crate::types::DaemonTask::CallPlugin {
                request_id: 23,
                plugin_uuid: [2; 16],
                fn_name: "missing_function".into(),
                args: Vec::new(),
                reply_tx: call_tx,
            })
            .unwrap();
        drop(task_tx);

        assert!(matches!(
            switch_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            InterfaceResponse::Error { request_id: 21, .. }
        ));
        assert!(matches!(
            refresh_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            InterfaceResponse::Plugins { request_id: 22, plugins } if plugins.is_empty()
        ));
        assert!(matches!(
            call_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            InterfaceResponse::Error { request_id: 23, .. }
        ));
    }
}

#[cfg(test)]
mod scheduler_dispatch_tests {
    use super::*;
    use ipc_protocol::ipc_payload_interface::{ScheduleIntervalUnit, ScheduleRecurrence};

    fn add_running_schedule(runtime: &mut SchedulerRuntime, runner_pid: u32) -> ScheduledCall {
        let now = 1_800_000_000_000;
        let definition = ScheduleDefinition {
            plugin_uuid: [runner_pid as u8; 16],
            function_name: "report".into(),
            args: vec!["fixture".into()],
            recurrence: ScheduleRecurrence::Interval {
                every: 1,
                unit: ScheduleIntervalUnit::Minutes,
            },
        };
        let mut candidate = runtime.store.clone();
        let schedule = candidate.upsert(None, definition, now).unwrap();
        let due = due_occurrence(&schedule, schedule.next_run_unix_ms.unwrap())
            .unwrap()
            .unwrap();
        assert!(
            candidate
                .claim_occurrence(&schedule.id, due.clone(), due.scheduled_at_unix_ms,)
                .unwrap()
        );
        commit_store(runtime, candidate).unwrap();
        ScheduledCall {
            schedule_id: schedule.id,
            occurrence_key: due.key,
            plugin_uuid: [runner_pid as u8; 16],
            plugin_name: format!("plugin-{runner_pid}"),
            function_name: "report".into(),
            runner_pid,
        }
    }

    #[test]
    fn runner_close_fails_all_and_only_its_scheduled_calls() {
        let directory = tempfile::tempdir().unwrap();
        let mut runtime = SchedulerRuntime {
            store: SchedulerStore::default(),
            path: directory.path().join("schedules.json"),
        };
        let first = add_running_schedule(&mut runtime, 7);
        let second = add_running_schedule(&mut runtime, 7);
        let unrelated = add_running_schedule(&mut runtime, 8);
        let mut pending = HashMap::from([
            (101, first.clone()),
            (102, second.clone()),
            (103, unrelated.clone()),
        ]);
        let mut completions = VecDeque::new();
        let valid_path = runtime.path.clone();
        let blocked_parent = directory.path().join("blocked");
        std::fs::write(&blocked_parent, b"fixture").unwrap();
        runtime.path = blocked_parent.join("schedules.json");

        fail_runner_calls(
            &mut pending,
            &mut completions,
            7,
            "test runner exited",
            1_800_000_100_000,
        );
        retry_scheduled_completions(&mut runtime, &mut completions);

        assert_eq!(pending.len(), 1);
        assert!(pending.contains_key(&103));
        assert_eq!(completions.len(), 2);
        let before_retry = SchedulerStore::load(&valid_path).unwrap();
        assert_eq!(
            before_retry
                .schedules()
                .iter()
                .find(|schedule| schedule.id == first.schedule_id)
                .unwrap()
                .last_execution
                .as_ref()
                .unwrap()
                .outcome,
            ScheduleExecutionOutcome::Running
        );
        runtime.path = valid_path;
        retry_scheduled_completions(&mut runtime, &mut completions);
        assert!(completions.is_empty());

        let stored = SchedulerStore::load(&runtime.path).unwrap();
        for call in [&first, &second] {
            let summary = stored
                .schedules()
                .iter()
                .find(|schedule| schedule.id == call.schedule_id)
                .unwrap()
                .last_execution
                .as_ref()
                .unwrap();
            assert_eq!(summary.occurrence_key, call.occurrence_key);
            assert_eq!(summary.outcome, ScheduleExecutionOutcome::Failed);
            assert!(summary.message.contains("test runner exited"));
        }
        let unrelated_summary = stored
            .schedules()
            .iter()
            .find(|schedule| schedule.id == unrelated.schedule_id)
            .unwrap()
            .last_execution
            .as_ref()
            .unwrap();
        assert_eq!(unrelated_summary.outcome, ScheduleExecutionOutcome::Running);
    }

    #[test]
    fn failed_store_persistence_does_not_commit_candidate_in_memory() {
        let directory = tempfile::tempdir().unwrap();
        let blocked_parent = directory.path().join("not-a-directory");
        std::fs::write(&blocked_parent, b"fixture").unwrap();
        let mut runtime = SchedulerRuntime {
            store: SchedulerStore::default(),
            path: blocked_parent.join("schedules.json"),
        };
        let mut candidate = runtime.store.clone();
        candidate
            .upsert(
                None,
                ScheduleDefinition {
                    plugin_uuid: [1; 16],
                    function_name: "report".into(),
                    args: vec![],
                    recurrence: ScheduleRecurrence::Interval {
                        every: 1,
                        unit: ScheduleIntervalUnit::Minutes,
                    },
                },
                1_800_000_000_000,
            )
            .unwrap();

        assert!(commit_store(&mut runtime, candidate).is_err());
        assert!(runtime.store.schedules().is_empty());
    }

    #[test]
    fn runner_close_returns_errors_to_its_interactive_calls() {
        let (failed_tx, failed_rx) = std::sync::mpsc::channel();
        let (unrelated_tx, unrelated_rx) = std::sync::mpsc::channel();
        let mut pending = HashMap::from([
            (
                101,
                PendingCall {
                    request_id: 21,
                    plugin_uuid: [1; 16],
                    plugin_name: "one".into(),
                    function_name: "run".into(),
                    runner_pid: 7,
                    reply_tx: failed_tx,
                },
            ),
            (
                102,
                PendingCall {
                    request_id: 22,
                    plugin_uuid: [2; 16],
                    plugin_name: "two".into(),
                    function_name: "run".into(),
                    runner_pid: 8,
                    reply_tx: unrelated_tx,
                },
            ),
        ]);

        fail_interactive_runner_calls(&mut pending, 7, "write timeout");

        assert_eq!(pending.len(), 1);
        assert!(pending.contains_key(&102));
        assert!(matches!(
            failed_rx.recv().unwrap(),
            InterfaceResponse::Error { request_id: 21, message }
                if message.contains("write timeout")
        ));
        assert!(unrelated_rx.try_recv().is_err());
    }
}
