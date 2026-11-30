use nix::unistd::{Gid, Group, Uid, chown};
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};

use uuid::Uuid;

use ipc_protocol::ipc_payload_interface::{
    InterfaceRequest, InterfaceResponse, recv_interface_request, send_interface_response,
};
use logger::Logger;

use crate::types::DaemonTask;

static LOGGER_NETWORK: Logger = if cfg!(debug_assertions) {
    Logger::new("DAEMON-INTERFACE-NETWORK", logger::LogLevel::Debug, None)
} else {
    Logger::new(
        "DAEMON-INTERFACE-NETWORK",
        logger::LogLevel::Debug,
        Some("/var/log/griffon/griffon-daemon.log"),
    )
};

static LOGGER_CORE: Logger = if cfg!(debug_assertions) {
    Logger::new("DAEMON-CORE", logger::LogLevel::Debug, None)
} else {
    Logger::new(
        "DAEMON-CORE",
        logger::LogLevel::Debug,
        Some("/var/log/griffon/griffon-daemon.log"),
    )
};

pub const DAEMON_SOCK_PATH: &str = if cfg!(debug_assertions) {
    "./griffon.sock"
} else {
    "/run/griffon/griffon.sock"
};

fn configure_socket_permissions(path: &Path) -> io::Result<()> {
    let group = Group::from_name("griffon")
        .map_err(|e| io::Error::other(format!("failed to lookup group 'griffon': {e}")))?
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "group 'griffon' does not exist"))?;

    chown(
        path,
        Some(Uid::from_raw(0)),
        Some(Gid::from_raw(group.gid.as_raw())),
    )
    .map_err(|e| {
        io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("failed to chown socket to root:griffon: {e}"),
        )
    })?;

    fs::set_permissions(path, fs::Permissions::from_mode(0o660))?;

    LOGGER_NETWORK.debug(format!(
        "Socket permissions set to root:griffon 660 for {}",
        path.display()
    ));

    Ok(())
}

pub fn setup_listener() -> io::Result<UnixListener> {
    let path = Path::new(DAEMON_SOCK_PATH);

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        LOGGER_NETWORK.debug(format!(
            "Socket parent directory ready: {}",
            parent.display()
        ));
    }

    match fs::remove_file(path) {
        Ok(_) => LOGGER_NETWORK.debug("Old socket file removed"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            LOGGER_NETWORK.debug("No old socket file to remove")
        }
        Err(e) => return Err(e),
    }

    let listener = UnixListener::bind(path)?;
    LOGGER_NETWORK.debug(format!("Socket bound on {}", path.display()));

    #[cfg(not(debug_assertions))]
    configure_socket_permissions(path)?;

    #[cfg(debug_assertions)]
    if let Err(e) = configure_socket_permissions(path) {
        LOGGER_NETWORK.warn(format!(
            "Could not configure socket permissions in debug mode: {}",
            e
        ));
    }

    Ok(listener)
}

pub fn handle_client(mut stream: UnixStream, task_tx: mpsc::Sender<DaemonTask>) -> io::Result<()> {
    LOGGER_NETWORK.debug("Client handler started");

    let writer = Arc::new(Mutex::new(stream.try_clone()?));

    loop {
        let (frame, req) = match recv_interface_request(&mut stream) {
            Ok(v) => v,
            Err(e) => {
                LOGGER_NETWORK.warn(format!("Client disconnected or invalid request: {e}"));
                return Ok(());
            }
        };

        let request_id = frame.request_id;

        LOGGER_NETWORK.debug(format!(
            "Header: version={}, mtype={:?}, request_id={} BODY: data={:?}",
            frame.version, frame.mtype, request_id, req
        ));

        let (reply_tx, reply_rx) = mpsc::channel();

        let task = match req {
            InterfaceRequest::SwitchStatusNotification { plugin_uuid } => {
                LOGGER_CORE.debug(format!(
                    "Switch notification status for plugin {}",
                    Uuid::from_bytes(plugin_uuid)
                ));

                DaemonTask::SwitchStatusNotification {
                    request_id,
                    plugin_uuid,
                    reply_tx,
                }
            }

            InterfaceRequest::SwitchStatusPlugin { plugin_uuid } => {
                LOGGER_CORE.debug(format!(
                    "Switch status plugin {}",
                    Uuid::from_bytes(plugin_uuid)
                ));

                DaemonTask::SwitchStatusPlugin {
                    request_id,
                    plugin_uuid,
                    reply_tx,
                }
            }

            InterfaceRequest::RefreshPlugins => DaemonTask::RefreshPlugins {
                request_id,
                reply_tx,
            },

            InterfaceRequest::CallPlugin {
                plugin_uuid,
                fn_name,
                args,
            } => {
                LOGGER_CORE.debug(format!(
                    "Function {} requested for plugin {} with args {:?}",
                    fn_name,
                    Uuid::from_bytes(plugin_uuid),
                    args
                ));

                DaemonTask::CallPlugin {
                    request_id,
                    plugin_uuid,
                    fn_name,
                    args,
                    reply_tx,
                }
            }

            InterfaceRequest::SaveSchedule { id, definition } => DaemonTask::SaveSchedule {
                request_id,
                id,
                definition,
                reply_tx,
            },

            InterfaceRequest::ListSchedules => DaemonTask::ListSchedules {
                request_id,
                reply_tx,
            },

            InterfaceRequest::SetScheduleEnabled { id, enabled } => {
                DaemonTask::SetScheduleEnabled {
                    request_id,
                    id,
                    enabled,
                    reply_tx,
                }
            }

            InterfaceRequest::DeleteSchedule { id } => DaemonTask::DeleteSchedule {
                request_id,
                id,
                reply_tx,
            },

            _ => {
                let response = InterfaceResponse::Error {
                    request_id,
                    message: "Request not implemented yet".to_string(),
                };

                send_interface_response(&mut stream, &response)?;
                continue;
            }
        };

        if let Err(e) = task_tx.send(task) {
            LOGGER_CORE.error(format!("Failed to queue task: {e}"));

            let response = InterfaceResponse::Error {
                request_id,
                message: format!("Failed to queue task: {e}"),
            };

            let mut socket = writer
                .lock()
                .map_err(|_| io::Error::other("Socket writer mutex poisoned"))?;

            send_interface_response(&mut *socket, &response)?;
            continue;
        }

        let response_writer = Arc::clone(&writer);

        std::thread::spawn(move || {
            let response = reply_rx
                .recv()
                .unwrap_or_else(|e| InterfaceResponse::Error {
                    request_id,
                    message: format!("Dispatcher response channel closed: {e}"),
                });

            match response_writer.lock() {
                Ok(mut socket) => {
                    if let Err(e) = send_interface_response(&mut *socket, &response) {
                        LOGGER_NETWORK.error(format!(
                            "Failed to send response for request {}: {}",
                            request_id, e
                        ));
                    } else {
                        LOGGER_NETWORK.debug(format!(
                            "Response sent for request {}: {:?}",
                            request_id, response
                        ));
                    }
                }
                Err(e) => {
                    LOGGER_NETWORK.error(format!(
                        "Socket writer mutex poisoned for request {}: {}",
                        request_id, e
                    ));
                }
            }
        });
    }
}

#[cfg(test)]
mod client_handling {
    use super::*;
    use ipc_protocol::ipc_payload_interface::{
        InterfaceRequest, InterfaceResponse, recv_interface_response, send_interface_request,
    };
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn handle_client_refresh_plugins_success() {
        let (mut client_socket, server_socket) =
            UnixStream::pair().expect("Failed to create socket pair");

        let (task_tx, task_rx) = mpsc::channel();

        let handle = thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        let request_id = 42;
        let req = InterfaceRequest::RefreshPlugins;
        send_interface_request(&mut client_socket, &req, request_id)
            .expect("Failed to send interface request from client");

        let received_task = task_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("Timeout waiting for DaemonTask");

        match received_task {
            DaemonTask::RefreshPlugins {
                request_id: req_id,
                reply_tx,
            } => {
                assert_eq!(req_id, request_id);

                let dummy_response = InterfaceResponse::Plugins {
                    request_id: req_id,
                    plugins: vec![],
                };
                reply_tx
                    .send(dummy_response)
                    .expect("Failed to send reply to client handler");
            }
            other => panic!("Unexpected DaemonTask variant received: {:?}", other),
        }

        let response = recv_interface_response(&mut client_socket)
            .expect("Failed to receive interface response on client");

        match response {
            InterfaceResponse::Plugins {
                request_id: resp_req_id,
                plugins,
            } => {
                assert_eq!(resp_req_id, request_id);
                assert!(plugins.is_empty());
            }
            other => panic!("Unexpected InterfaceResponse received: {:?}", other),
        }

        drop(client_socket);
        let _ = handle.join();
    }

    #[test]
    fn handle_client_routes_save_schedule_with_payload_and_request_id() {
        use ipc_protocol::ipc_payload_interface::{
            ScheduleDefinition, ScheduleIntervalUnit, ScheduleRecurrence,
        };

        let (mut client_socket, server_socket) = UnixStream::pair().unwrap();
        let (task_tx, task_rx) = mpsc::channel();
        let handle = thread::spawn(move || handle_client(server_socket, task_tx));

        let request_id = 1234;
        let id = Some("schedule-edit".to_string());
        let definition = ScheduleDefinition {
            plugin_uuid: *b"test-plugin-uuid",
            function_name: "report".into(),
            args: vec!["source".into(), "a value with spaces".into()],
            recurrence: ScheduleRecurrence::Interval {
                every: 15,
                unit: ScheduleIntervalUnit::Minutes,
            },
        };
        let request = InterfaceRequest::SaveSchedule {
            id: id.clone(),
            definition: definition.clone(),
        };
        send_interface_request(&mut client_socket, &request, request_id).unwrap();

        let task = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        let DaemonTask::SaveSchedule {
            request_id: task_request_id,
            id: task_id,
            definition: task_definition,
            reply_tx,
        } = task
        else {
            panic!("expected SaveSchedule, got {task:?}");
        };
        assert_eq!(task_request_id, request_id);
        assert_eq!(task_id, id);
        assert_eq!(task_definition, definition);

        reply_tx
            .send(InterfaceResponse::Error {
                request_id: task_request_id,
                message: "Schedule not found".into(),
            })
            .unwrap();
        assert!(matches!(
            recv_interface_response(&mut client_socket).unwrap(),
            InterfaceResponse::Error { request_id: response_id, message }
                if response_id == request_id && message == "Schedule not found"
        ));

        drop(client_socket);
        handle.join().unwrap().unwrap();
    }

    #[test]
    fn handle_client_routes_list_enable_and_delete_schedule_requests() {
        let (mut client_socket, server_socket) = UnixStream::pair().unwrap();
        let (task_tx, task_rx) = mpsc::channel();
        let handle = thread::spawn(move || handle_client(server_socket, task_tx));

        let id = "5e69fe33-6412-4172-bb05-7c573e75d412".to_string();
        let requests = [
            (InterfaceRequest::ListSchedules, 41),
            (
                InterfaceRequest::SetScheduleEnabled {
                    id: id.clone(),
                    enabled: false,
                },
                42,
            ),
            (InterfaceRequest::DeleteSchedule { id: id.clone() }, 43),
        ];

        for (request, expected_request_id) in requests {
            send_interface_request(&mut client_socket, &request, expected_request_id).unwrap();
            let task = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
            match task {
                DaemonTask::ListSchedules {
                    request_id,
                    reply_tx,
                } if expected_request_id == 41 => {
                    assert_eq!(request_id, expected_request_id);
                    reply_tx
                        .send(InterfaceResponse::Schedules {
                            request_id,
                            schedules: vec![],
                        })
                        .unwrap();
                }
                DaemonTask::SetScheduleEnabled {
                    request_id,
                    id: task_id,
                    enabled,
                    reply_tx,
                } if expected_request_id == 42 => {
                    assert_eq!(request_id, expected_request_id);
                    assert_eq!(task_id, id);
                    assert!(!enabled);
                    reply_tx
                        .send(InterfaceResponse::ScheduleSaved {
                            request_id,
                            schedule: Box::new(dummy_schedule(task_id)),
                        })
                        .unwrap();
                }
                DaemonTask::DeleteSchedule {
                    request_id,
                    id: task_id,
                    reply_tx,
                } if expected_request_id == 43 => {
                    assert_eq!(request_id, expected_request_id);
                    assert_eq!(task_id, id);
                    reply_tx
                        .send(InterfaceResponse::ScheduleDeleted { request_id })
                        .unwrap();
                }
                other => panic!("unexpected scheduler task: {other:?}"),
            }
            let response = recv_interface_response(&mut client_socket).unwrap();
            assert!(match (expected_request_id, response) {
                (
                    41,
                    InterfaceResponse::Schedules {
                        request_id,
                        schedules,
                    },
                ) => {
                    request_id == expected_request_id && schedules.is_empty()
                }
                (
                    42,
                    InterfaceResponse::ScheduleSaved {
                        request_id,
                        schedule,
                    },
                ) => {
                    request_id == expected_request_id && schedule.id == id
                }
                (43, InterfaceResponse::ScheduleDeleted { request_id }) => {
                    request_id == expected_request_id
                }
                _ => false,
            });
        }

        drop(client_socket);
        handle.join().unwrap().unwrap();
    }

    fn dummy_schedule(id: String) -> ipc_protocol::ipc_payload_interface::ScheduleDto {
        use ipc_protocol::ipc_payload_interface::{
            ScheduleDefinition, ScheduleDto, ScheduleIntervalUnit, ScheduleRecurrence,
        };
        ScheduleDto {
            id,
            definition: ScheduleDefinition {
                plugin_uuid: [1; 16],
                function_name: "report".into(),
                args: vec![],
                recurrence: ScheduleRecurrence::Interval {
                    every: 1,
                    unit: ScheduleIntervalUnit::Minutes,
                },
            },
            enabled: false,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 1,
            anchor_unix_ms: 1,
            next_run_unix_ms: None,
            next_occurrence_key: None,
            last_execution: None,
        }
    }

    #[test]
    fn handle_client_unimplemented_request() {
        let (mut client_socket, server_socket) =
            UnixStream::pair().expect("Failed to create socket pair");
        let (task_tx, _task_rx) = mpsc::channel();

        thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        let request_id = 100;

        let req = InterfaceRequest::TestUnimplemented;

        send_interface_request(&mut client_socket, &req, request_id)
            .expect("Failed to send interface request");

        let response = recv_interface_response(&mut client_socket)
            .expect("Failed to receive interface response on client");

        match response {
            InterfaceResponse::Error {
                request_id: resp_req_id,
                message,
            } => {
                assert_eq!(resp_req_id, request_id);
                assert!(
                    message.contains("Request not implemented"),
                    "Unexpected error message: {}",
                    message
                );
            }
            other => panic!("Expected InterfaceResponse::Error, got {:?}", other),
        }
    }

    #[test]
    fn handle_client_task_tx_disconnected() {
        let (mut client_socket, server_socket) =
            UnixStream::pair().expect("Failed to create socket pair");

        let (task_tx, task_rx) = mpsc::channel::<DaemonTask>();
        drop(task_rx);

        let handle = thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        let request_id = 200;
        let req = InterfaceRequest::RefreshPlugins;
        send_interface_request(&mut client_socket, &req, request_id)
            .expect("Failed to send interface request");

        let response = recv_interface_response(&mut client_socket)
            .expect("Failed to receive response when channel is disconnected");

        match response {
            InterfaceResponse::Error {
                request_id: resp_req_id,
                message,
            } => {
                assert_eq!(resp_req_id, request_id);
                assert!(
                    message.contains("Failed to queue task"),
                    "The message should report that queuing the task failed: {}",
                    message
                );
            }
            other => panic!("Expected InterfaceResponse::Error, got {:?}", other),
        }

        drop(client_socket);
        let _ = handle.join();
    }

    #[test]
    fn setup_listener_removes_old_socket() {
        use std::path::Path;

        let path = Path::new(DAEMON_SOCK_PATH);
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        std::fs::write(path, b"old socket garbage data").expect("Failed to create fake old socket");
        assert!(path.exists());

        let listener = setup_listener();

        assert!(
            listener.is_ok(),
            "setup_listener failed with error: {:?}",
            listener.err()
        );
        assert!(path.exists());

        drop(listener);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn handle_client_all_request_types() {
        let (mut client_socket, server_socket) = UnixStream::pair().unwrap();
        let (task_tx, task_rx) = mpsc::channel();

        std::thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        let dummy_uuid = [1u8; 16];

        let req1 = InterfaceRequest::SwitchStatusNotification {
            plugin_uuid: dummy_uuid,
        };
        send_interface_request(&mut client_socket, &req1, 1).unwrap();
        let task1 = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(matches!(
            task1,
            DaemonTask::SwitchStatusNotification { request_id: 1, .. }
        ));

        let req2 = InterfaceRequest::SwitchStatusPlugin {
            plugin_uuid: dummy_uuid,
        };
        send_interface_request(&mut client_socket, &req2, 2).unwrap();
        let task2 = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(matches!(
            task2,
            DaemonTask::SwitchStatusPlugin { request_id: 2, .. }
        ));

        let req3 = InterfaceRequest::CallPlugin {
            plugin_uuid: dummy_uuid,
            fn_name: "fn".into(),
            args: vec!["arg1".into()],
        };
        send_interface_request(&mut client_socket, &req3, 3).unwrap();
        let task3 = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        assert!(matches!(
            task3,
            DaemonTask::CallPlugin { request_id: 3, .. }
        ));
    }

    #[test]
    fn handle_client_invalid_payload_disconnects() {
        let (mut client_socket, server_socket) =
            UnixStream::pair().expect("Failed to create socket pair");
        let (task_tx, _task_rx) = mpsc::channel();

        let handle = thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        use std::io::Write;
        let _ = client_socket.write_all(b"invalid garbage header payload data");

        let _ = handle.join();
    }

    #[test]
    fn handle_client_reply_channel_drop_sends_error() {
        let (mut client_socket, server_socket) =
            UnixStream::pair().expect("Failed to create socket pair");
        let (task_tx, task_rx) = mpsc::channel();

        let handle = thread::spawn(move || {
            let _ = handle_client(server_socket, task_tx);
        });

        let request_id = 999;
        let req = InterfaceRequest::RefreshPlugins;
        send_interface_request(&mut client_socket, &req, request_id).unwrap();

        let task = task_rx.recv_timeout(Duration::from_secs(1)).unwrap();
        match task {
            DaemonTask::RefreshPlugins { reply_tx, .. } => {
                drop(reply_tx);
            }
            _ => panic!("Expected RefreshPlugins task"),
        }

        let response = recv_interface_response(&mut client_socket)
            .expect("Failed to receive response when reply_tx is dropped");

        match response {
            InterfaceResponse::Error {
                request_id: resp_id,
                message,
            } => {
                assert_eq!(resp_id, request_id);
                assert!(message.contains("Dispatcher response channel closed"));
            }
            other => panic!("Expected InterfaceResponse::Error, got {:?}", other),
        }

        drop(client_socket);
        let _ = handle.join();
    }
}
