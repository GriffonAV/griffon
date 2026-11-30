use ipc_protocol::ipc_payload_interface::{
    alloc_request_id, ScheduleDefinition,
    parse_uuid_16, recv_interface_response, send_interface_request, InterfaceRequest,
    InterfaceResponse,
};
use serde::Deserialize;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;
use tauri::Manager;
use tauri::{Emitter, State};

mod daemon;
use crate::daemon::{get_daemon_status, DaemonConnection};
use logger::{LogLevel, Logger};

mod manifests;
mod path_placeholders;
mod plugin_history;
mod plugin_installer;

use manifests::load_plugin_manifest;
use manifests::PluginManifest;
use path_placeholders::expand_path_placeholders;

static LOGGER: Logger = Logger::new("GUI", LogLevel::Debug, None);
static LOGGER_NETWORK: Logger = Logger::new("GUI-NETWORK", LogLevel::Debug, None);

const PLUGIN_MANIFEST_DIR: &str = if cfg!(debug_assertions) {
    "../../.config/griffon"
} else {
    "/usr/lib/griffon/plugins"
};

#[derive(Serialize)]
struct Plugin {
    file_name: String,
    uuid: String,
    display_name: String,
    version: String,
    author: String,
    description: String,
    notifications_enabled: bool,
}

const DAEMON_SOCK_PATH: &str = if cfg!(debug_assertions) {
    // "/tmp/griffon-dev.sock"
    // Use a fixed path in the Griffon directory to avoid issues with some IDEs that create random temp directories
    "../../griffon.sock"
} else {
    "/run/griffon/griffon.sock"
};

fn default_true() -> bool {
    true
}

#[derive(Debug, Deserialize, Serialize, Default)]
struct GriffonDaemonConfig {
    #[serde(default)]
    general: GriffonGeneralConfig,

    #[serde(default)]
    plugins: HashMap<String, GriffonPluginConfig>,
}

#[derive(Debug, Deserialize, Serialize)]
struct GriffonGeneralConfig {
    #[serde(default = "default_true")]
    notifications_enabled: bool,
}

impl Default for GriffonGeneralConfig {
    fn default() -> Self {
        Self {
            notifications_enabled: true,
        }
    }
}

#[derive(Debug, Deserialize, Serialize, Default)]
struct GriffonPluginConfig {
    #[serde(default = "default_true")]
    notifications_enabled: bool,
}

fn daemon_config_path() -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from("../../daemon/config_griffon_daemon.json")
    } else {
        PathBuf::from("/etc/griffon/config_griffon_daemon.json")
    }
}

fn load_daemon_config() -> GriffonDaemonConfig {
    let path = daemon_config_path();

    match std::fs::read_to_string(&path) {
        Ok(content) => match serde_json::from_str::<GriffonDaemonConfig>(&content) {
            Ok(config) => config,
            Err(e) => {
                LOGGER.error(format!(
                    "Failed to parse daemon config '{}': {}",
                    path.display(),
                    e
                ));
                GriffonDaemonConfig::default()
            }
        },
        Err(e) => {
            LOGGER.error(format!(
                "Failed to read daemon config '{}': {}",
                path.display(),
                e
            ));
            GriffonDaemonConfig::default()
        }
    }
}

#[tauri::command]
fn get_global_notification_status() -> Result<bool, String> {
    let config = load_daemon_config(); // Read current config[cite: 5]
    Ok(config.general.notifications_enabled)
}

#[tauri::command]
fn toggle_global_notifications() -> Result<bool, String> {
    let path = daemon_config_path(); // Get config path[cite: 5]
    let mut config = load_daemon_config();

    config.general.notifications_enabled = !config.general.notifications_enabled;

    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("Failed to serialize config: {}", e))?;

    std::fs::write(&path, json)
        .map_err(|e| format!("Failed to write config to {}: {}", path.display(), e))?;

    Ok(config.general.notifications_enabled)
}

fn plugin_notifications_enabled(config: &GriffonDaemonConfig, plugin_uuid: &str) -> bool {
    let plugin_enabled = config
        .plugins
        .get(plugin_uuid)
        .map(|plugin| plugin.notifications_enabled)
        .unwrap_or(config.general.notifications_enabled);

    config.general.notifications_enabled && plugin_enabled
}

fn format_name(name: &str) -> String {
    name.replace(' ', "_").to_lowercase()
}

#[allow(dead_code)]
fn sanitize_plugin_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();

    if trimmed.is_empty() {
        return Err("Plugin name cannot be empty".to_string());
    }

    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("Invalid plugin name".to_string());
    }

    let stem = Path::new(trimmed)
        .file_stem()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "Invalid plugin name".to_string())?;

    let formatted_stem = format_name(stem);

    if formatted_stem.is_empty() {
        return Err("Plugin name cannot be empty".to_string());
    }

    if !formatted_stem
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Invalid plugin name".to_string());
    }

    Ok(formatted_stem)
}

#[tauri::command]
fn get_plugin_manifest(name: String) -> Result<PluginManifest, String> {
    LOGGER.info(format!("Loading plugin manifest of: {}", name));
    let name = format_name(&name);
    let path = format!("{PLUGIN_MANIFEST_DIR}/{name}.toml");
    load_plugin_manifest(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_plugins() -> Result<Vec<Plugin>, String> {
    LOGGER.debug(format!(
        "Listing plugins from directory: {}",
        PLUGIN_MANIFEST_DIR
    ));

    let entries = std::fs::read_dir(PLUGIN_MANIFEST_DIR).map_err(|e| e.to_string())?;
    let mut plugins = Vec::new();

    let daemon_config = load_daemon_config();

    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();

        if !path.is_file() {
            continue;
        }

        if path.extension().and_then(|s| s.to_str()) != Some("toml") {
            continue;
        }

        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };

        let Some(path_str) = path.to_str() else {
            LOGGER.error(format!("Invalid manifest path: {:?}", path));
            continue;
        };

        let manifest = match load_plugin_manifest(path_str) {
            Ok(manifest) => manifest,
            Err(e) => {
                LOGGER.error(format!(
                    "Failed to load plugin manifest {}: {}",
                    path.display(),
                    e
                ));
                continue;
            }
        };

        plugins.push(Plugin {
            file_name: stem.to_string(),
            uuid: manifest.plugin.uuid.clone(),
            display_name: manifest.plugin.name.clone(),
            version: manifest.plugin.version.clone(),
            author: manifest.plugin.author.clone(),
            description: manifest.plugin.description.clone(),
            notifications_enabled: plugin_notifications_enabled(
                &daemon_config,
                &manifest.plugin.uuid,
            ),
        });
    }

    LOGGER.debug(format!(
        "Found plugins: {:?}",
        plugins
            .iter()
            .map(|p| format!("{} ({})", p.display_name, p.file_name))
            .collect::<Vec<_>>()
    ));

    plugins.sort_by(|a, b| a.display_name.cmp(&b.display_name));

    Ok(plugins)
}
#[tauri::command]
fn call_plugin(
    app: tauri::AppHandle,
    state: State<'_, DaemonConnection>,
    plugin_uuid: String,
    fn_name: String,
    args: Vec<String>,
    request_id: u32,
) -> Result<(), String> {
    // The daemon runs as a system service and cannot resolve the user's
    // folders, so placeholders are expanded here, as the GUI user.
    let args = expand_path_placeholders(args, || user_download_dir(&app)).map_err(|e| {
        LOGGER.error(format!("Failed to expand path placeholders: {e}"));
        e
    })?;
    call_plugin_inner(&state, &plugin_uuid, &fn_name, args, request_id)
}

/// The user's Downloads folder (XDG), falling back to `~/Downloads`.
fn user_download_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let paths = app.path();
    paths
        .download_dir()
        .or_else(|_| paths.home_dir().map(|home| home.join("Downloads")))
        .ok()
}

fn call_plugin_inner(
    conn: &DaemonConnection,
    plugin_uuid_str: &str,
    fn_name: &str,
    args: Vec<String>,
    request_id: u32,
) -> Result<(), String> {
    LOGGER.debug("CALL Sent");

    let mut sock_guard = conn.0.lock().map_err(|e| e.to_string())?;

    let mut sock = sock_guard
        .as_mut()
        .ok_or_else(|| "Daemon not connected".to_string())?;

    let plugin_uuid = match parse_uuid_16(Some(plugin_uuid_str)) {
        Some(uuid) => uuid,
        None => {
            LOGGER.error("Invalid UUID format");
            return Err("Invalid UUID".to_string());
        }
    };

    if fn_name.trim().is_empty() {
        LOGGER.error("Function name cannot be empty");
        return Err("Function name cannot be empty".to_string());
    }

    send_interface_request(
        &mut sock,
        &InterfaceRequest::CallPlugin {
            plugin_uuid,
            fn_name: fn_name.to_string(),
            args,
        },
        request_id,
    )
    .map_err(|e| e.to_string())?;

    LOGGER_NETWORK.debug(format!("Call request sent with request_id={request_id}"));

    Ok(())
}

#[tauri::command]
fn switch_status_plugin(
    state: State<'_, DaemonConnection>,
    plugin_uuid: String,
    request_id: u32,
) -> Result<(), String> {
    switch_status_plugin_inner(&state, &plugin_uuid, request_id)
}

fn switch_status_plugin_inner(
    conn: &DaemonConnection,
    plugin_uuid_str: &str,
    request_id: u32,
) -> Result<(), String> {
    LOGGER.debug("SWITCH STATUS");

    let mut sock_guard = conn.0.lock().map_err(|e| e.to_string())?;

    let mut sock = sock_guard
        .as_mut()
        .ok_or_else(|| "Daemon not connected".to_string())?;

    let plugin_uuid = parse_uuid_16(Some(plugin_uuid_str)).ok_or_else(|| {
        LOGGER.error("Invalid UUID format");
        "Invalid UUID".to_string()
    })?;

    send_interface_request(
        &mut sock,
        &InterfaceRequest::SwitchStatusPlugin { plugin_uuid },
        request_id,
    )
    .map_err(|e| e.to_string())?;

    LOGGER_NETWORK.debug(format!(
        "Switch status plugins sent with request_id={request_id}"
    ));

    Ok(())
}

#[tauri::command]
fn switch_status_notification(
    state: State<'_, DaemonConnection>,
    plugin_uuid: String,
    request_id: u32,
) -> Result<(), String> {
    switch_status_notification_inner(&state, &plugin_uuid, request_id)
}

fn switch_status_notification_inner(
    conn: &DaemonConnection,
    plugin_uuid_str: &str,
    request_id: u32,
) -> Result<(), String> {
    LOGGER.debug("SWITCH NOTIFICATION STATUS");

    let mut sock_guard = conn.0.lock().map_err(|e| e.to_string())?;

    let mut sock = sock_guard
        .as_mut()
        .ok_or_else(|| "Daemon not connected".to_string())?;

    let plugin_uuid = parse_uuid_16(Some(plugin_uuid_str)).ok_or_else(|| {
        LOGGER.error("Invalid UUID format");
        "Invalid UUID".to_string()
    })?;

    send_interface_request(
        &mut sock,
        &InterfaceRequest::SwitchStatusNotification { plugin_uuid },
        request_id,
    )
    .map_err(|e| e.to_string())?;

    LOGGER_NETWORK.debug(format!(
        "Switch notification status sent with request_id={request_id}"
    ));

    Ok(())
}

#[tauri::command]
fn refresh_plugin(state: State<'_, DaemonConnection>, request_id: u32) -> Result<(), String> {
    refresh_plugin_inner(&state, request_id)
}

fn refresh_plugin_inner(conn: &DaemonConnection, request_id: u32) -> Result<(), String> {
    LOGGER.debug("REFRESH");

    let mut sock_guard = conn.0.lock().map_err(|e| e.to_string())?;

    let mut sock = sock_guard
        .as_mut()
        .ok_or_else(|| "Daemon not connected".to_string())?;

    send_interface_request(&mut sock, &InterfaceRequest::RefreshPlugins {}, request_id)
        .map_err(|e| e.to_string())?;

    LOGGER_NETWORK.debug(format!("Refresh plugins sent with request_id={request_id}"));

    Ok(())
}

struct SchedulerRequestIds(Mutex<HashSet<u32>>);

fn send_scheduler_request(
    conn: &DaemonConnection,
    scheduler_requests: &SchedulerRequestIds,
    request: &InterfaceRequest,
    request_id: u32,
) -> Result<(), String> {
    scheduler_requests
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(request_id);

    let result = (|| {
        let mut sock_guard = conn.0.lock().map_err(|e| e.to_string())?;
        let sock = sock_guard
            .as_mut()
            .ok_or_else(|| "Daemon not connected".to_string())?;

        send_interface_request(sock, request, request_id).map_err(|e| e.to_string())
    })();

    if result.is_err() {
        if let Ok(mut requests) = scheduler_requests.0.lock() {
            requests.remove(&request_id);
        }
    }

    result
}

#[tauri::command]
fn list_schedules(
    state: State<'_, DaemonConnection>,
    scheduler_requests: State<'_, SchedulerRequestIds>,
    request_id: u32,
) -> Result<(), String> {
    send_scheduler_request(
        &state,
        &scheduler_requests,
        &InterfaceRequest::ListSchedules,
        request_id,
    )
}

#[tauri::command]
fn save_schedule(
    state: State<'_, DaemonConnection>,
    scheduler_requests: State<'_, SchedulerRequestIds>,
    id: Option<String>,
    definition: ScheduleDefinition,
    request_id: u32,
) -> Result<(), String> {
    send_scheduler_request(
        &state,
        &scheduler_requests,
        &InterfaceRequest::SaveSchedule { id, definition },
        request_id,
    )
}

#[tauri::command]
fn set_schedule_enabled(
    state: State<'_, DaemonConnection>,
    scheduler_requests: State<'_, SchedulerRequestIds>,
    id: String,
    enabled: bool,
    request_id: u32,
) -> Result<(), String> {
    send_scheduler_request(
        &state,
        &scheduler_requests,
        &InterfaceRequest::SetScheduleEnabled { id, enabled },
        request_id,
    )
}

#[tauri::command]
fn delete_schedule(
    state: State<'_, DaemonConnection>,
    scheduler_requests: State<'_, SchedulerRequestIds>,
    id: String,
    request_id: u32,
) -> Result<(), String> {
    send_scheduler_request(
        &state,
        &scheduler_requests,
        &InterfaceRequest::DeleteSchedule { id },
        request_id,
    )
}

struct ReconnectSender(mpsc::Sender<()>);

#[tauri::command]
fn force_reconnect(
    conn: tauri::State<'_, DaemonConnection>,
    sender: tauri::State<'_, ReconnectSender>,
) {
    LOGGER_NETWORK.info("Manual reconnect triggered");

    if let Ok(mut sock_guard) = conn.0.lock() {
        if let Some(sock) = sock_guard.take() {
            let _ = sock.shutdown(std::net::Shutdown::Both);
        }
    }

    let _ = sender.0.send(());
}

fn run_reader_loop(mut read_sock: UnixStream, app_handle: tauri::AppHandle) {
    LOGGER_NETWORK.debug("Reader loop started");

    loop {
        match recv_interface_response(&mut read_sock) {
            Ok(resp) => {
                let scheduler_request_id = match &resp {
                    InterfaceResponse::Schedules { request_id, .. }
                    | InterfaceResponse::ScheduleSaved { request_id, .. }
                    | InterfaceResponse::ScheduleDeleted { request_id } => {
                        let state = app_handle.state::<SchedulerRequestIds>();
                        if let Ok(mut requests) = state.0.lock() {
                            requests.remove(request_id);
                        }
                        Some(*request_id)
                    }
                    InterfaceResponse::Error { request_id, .. } => {
                        let state = app_handle.state::<SchedulerRequestIds>();
                        state
                            .0
                            .lock()
                            .map(|mut requests| requests.remove(request_id))
                            .unwrap_or(false)
                            .then_some(*request_id)
                    }
                    _ => None,
                };

                if let Some(request_id) = scheduler_request_id {
                    match serde_json::to_value(&resp) {
                        Ok(response) => {
                            let _ = app_handle.emit(
                                "scheduler-response",
                                serde_json::json!({ "request_id": request_id, "response": response }),
                            );
                        }
                        Err(error) => LOGGER_NETWORK.error(format!(
                            "Failed to serialize scheduler response {request_id}: {error}"
                        )),
                    }
                }

                match resp {
                    InterfaceResponse::SwitchDone { request_id, enable } => {
                        let _ = app_handle.emit(
                            "plugin-switch-done",
                            serde_json::json!({ "request_id": request_id, "enable": enable }),
                        );
                    }
                    InterfaceResponse::Ok { request_id: _ } => {}
                    InterfaceResponse::CallAccepted { request_id: _ } => {}
                    InterfaceResponse::Schedules { request_id, .. }
                    | InterfaceResponse::ScheduleSaved { request_id, .. }
                    | InterfaceResponse::ScheduleDeleted { request_id } => {
                        LOGGER_NETWORK.debug(format!(
                            "Forwarded scheduler response for request {request_id}"
                        ));
                    }
                    InterfaceResponse::Plugins {
                        request_id,
                        plugins,
                    } => {
                        let _ = app_handle.emit(
                            "plugins-updated",
                            serde_json::json!({
                                "request_id": request_id,
                                "plugins": plugins,
                            }),
                        );
                    }
                    InterfaceResponse::Error {
                        request_id: _,
                        message: _,
                    } => {}
                    InterfaceResponse::CallResult {
                        request_id,
                        ok,
                        output,
                    } => {
                        let _ = app_handle.emit("plugin-call-result", serde_json::json!({ "request_id": request_id, "ok": ok, "output": output }));
                    }
                }
                InterfaceResponse::Ok { request_id: _ } => {}
                InterfaceResponse::CallAccepted { request_id: _ } => {}
                InterfaceResponse::Plugins {
                    request_id,
                    plugins,
                } => {
                    let _ = app_handle.emit(
                        "plugins-updated",
                        serde_json::json!({
                            "request_id": request_id,
                            "plugins": plugins,
                        }),
                    );
                }
                InterfaceResponse::Error {
                    request_id,
                    message,
                } => {
                    LOGGER_NETWORK.error(&message);
                    let _ = app_handle.emit(
                        "plugin-error",
                        serde_json::json!({
                            "request_id": request_id,
                            "message": message
                        }),
                    );
                }
                InterfaceResponse::CallResult {
                    request_id,
                    ok,
                    output,
                } => {
                    let _ = app_handle.emit(
                        "plugin-call-result",
                        serde_json::json!({
                            "request_id": request_id,
                            "ok": ok, "output": output
                        }),
                    );
                }
            },
            Err(e) => {
                let error_msg = format!("Reader thread stopped, failed to receive response: {}", e);
                LOGGER_NETWORK.error(&error_msg);

                // 1. Emit the disconnect event to the frontend
                let _ = app_handle.emit(
                    "daemon-status",
                    serde_json::json!({
                        "status": "Disconnected",
                        "error": error_msg
                    }),
                );

                // 2. Clear the connection from the app state so commands know it's disconnected
                let state = app_handle.state::<DaemonConnection>();
                if let Ok(mut sock_guard) = state.0.lock() {
                    *sock_guard = None;
                }

                if let Ok(mut requests) = app_handle.state::<SchedulerRequestIds>().0.lock() {
                    for request_id in requests.drain() {
                        let _ = app_handle.emit(
                            "scheduler-response",
                            serde_json::json!({
                                "request_id": request_id,
                                "response": {
                                    "Error": {
                                        "request_id": request_id,
                                        "message": error_msg.clone()
                                    }
                                }
                            }),
                        );
                    }
                }

                // 3. Break the loop to trigger the reconnect sleep
                break;
            }
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .manage(DaemonConnection(Mutex::new(None), Mutex::new(0)))
        .manage(SchedulerRequestIds(Mutex::new(HashSet::new())))
        .setup(|app| {
            let app_handle = app.handle().clone();

            thread::spawn({
                let app_handle = app_handle.clone();
                move || loop {
                    LOGGER_NETWORK.debug(format!(
                        "Attempting to connect to daemon at: {}",
                        DAEMON_SOCK_PATH
                    ));

                    match UnixStream::connect(DAEMON_SOCK_PATH) {
                        Ok(stream) => {
                            let state = app_handle.state::<DaemonConnection>();

                            {
                                let mut sock_guard = state.0.lock().unwrap();
                                *sock_guard = Some(stream.try_clone().unwrap());
                                LOGGER_NETWORK.info("Successfully connected to Griffon Daemon");
                            }

                            let _ = app_handle.emit(
                                "daemon-status",
                                serde_json::json!({
                                    "status": "Connected"
                                }),
                            );

                            run_reader_loop(stream.try_clone().unwrap(), app_handle.clone());
                        }
                        Err(e) => {
                            let error_msg = format!("Failed to connect: {}", e);
                            LOGGER_NETWORK.error(&error_msg);

                            let _ = app_handle.emit(
                                "daemon-status",
                                serde_json::json!({
                                    "status": "Disconnected",
                                    "error": error_msg
                                }),
                            );
                        }
                    }

                    LOGGER_NETWORK.info("Waiting 10 seconds before reconnecting...");
                    thread::sleep(std::time::Duration::from_secs(10));
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_daemon_status,
            list_plugins,
            plugin_installer::delete_plugin,
            get_plugin_manifest,
            refresh_plugin,
            switch_status_plugin,
            switch_status_notification,
            call_plugin,
            list_schedules,
            save_schedule,
            set_schedule_enabled,
            delete_schedule,
            plugin_history::get_plugin_history,
            plugin_installer::install_plugin_zip,
            force_reconnect,
            get_global_notification_status,
            toggle_global_notifications,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tauri application");
}
