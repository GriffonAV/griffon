use std::sync::mpsc;

use ipc_protocol::ipc_payload_interface::{InterfaceResponse, ScheduleDefinition};

#[derive(Debug)]
pub enum DaemonTask {
    CallPlugin {
        request_id: u32,
        plugin_uuid: [u8; 16],
        fn_name: String,
        args: Vec<String>,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    RefreshPlugins {
        request_id: u32,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    SwitchStatusPlugin {
        request_id: u32,
        plugin_uuid: [u8; 16],
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    SwitchStatusNotification {
        request_id: u32,
        plugin_uuid: [u8; 16],
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    ListSchedules {
        request_id: u32,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    SaveSchedule {
        request_id: u32,
        id: Option<String>,
        definition: ScheduleDefinition,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    SetScheduleEnabled {
        request_id: u32,
        id: String,
        enabled: bool,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
    DeleteSchedule {
        request_id: u32,
        id: String,
        reply_tx: mpsc::Sender<InterfaceResponse>,
    },
}
