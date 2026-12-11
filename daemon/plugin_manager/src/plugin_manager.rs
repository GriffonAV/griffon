mod plugin_history;
mod settings;

use nix::libc;
use nix::sys::socket::{AddressFamily, SockFlag, SockType, socketpair};
use std::collections::VecDeque;
use std::io;
use std::io::Write;
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::time::Duration;

use ipc_protocol::ipc_header::MAX_PAYLOAD;
use ipc_protocol::ipc_payload_interface::PluginInfoDto;
use ipc_protocol::ipc_payload_runner::{
    CallPayload, Message, format_uuid_bytes, recv_message, send_message,
};
use logger::Logger;
use settings::DaemonConfig;

static LOGGER_PM: Logger = if cfg!(debug_assertions) {
    Logger::new("PLUGIN_MANAGER", logger::LogLevel::Debug, None)
} else {
    Logger::new(
        "PLUGIN_MANAGER",
        logger::LogLevel::Debug,
        Some("/var/log/griffon/griffon-daemon.log"),
    )
};

static LOGGER_PM_NETWORK: Logger = if cfg!(debug_assertions) {
    Logger::new("PLUGIN_MANAGER-NETWORK", logger::LogLevel::Debug, None)
} else {
    Logger::new(
        "PLUGIN_MANAGER-NETWORK",
        logger::LogLevel::Debug,
        Some("/var/log/griffon/griffon-daemon.log"),
    )
};

#[derive(Debug, Clone)]
pub enum PluginEvent {
    Result {
        pid: u32,
        request_id: u32,
        ok: bool,
        output: String,
    },
    Error {
        pid: u32,
        request_id: u32,
        message: String,
    },
    Heartbeat {
        pid: u32,
    },
    Closed {
        pid: u32,
        reason: String,
    },
}

#[derive(Debug)]
struct ManagedPlugin {
    process: Option<Child>,
    fd: Option<UnixStream>,
    enabled: bool,
    pub plugin_info: PluginInfoDto,
}

pub struct PluginManager {
    pub plugins_dir: PathBuf,
    runner_binary: PathBuf,
    plugins_list: Vec<ManagedPlugin>,
    next_request_id: u32,

    events_tx: Sender<PluginEvent>,
    events_rx: Receiver<PluginEvent>,
    pending_events: VecDeque<PluginEvent>,
}

const RUNNER_ENV: &str = "GRIFFON_RUNNER_BINARY";
const RUNNER_WRITE_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Debug)]
enum RunnerSendError {
    TimeoutConfiguration(io::Error),
    FramePreparation(io::Error),
    Write(io::Error),
}

fn send_runner_message(stream: &mut UnixStream, message: Message) -> Result<(), RunnerSendError> {
    stream
        .set_write_timeout(Some(RUNNER_WRITE_TIMEOUT))
        .map_err(RunnerSendError::TimeoutConfiguration)?;
    write_runner_frame(stream, message)
}

fn write_runner_frame(stream: &mut impl Write, message: Message) -> Result<(), RunnerSendError> {
    let frame = message
        .into_frame()
        .map_err(RunnerSendError::FramePreparation)?;
    if frame.payload.len() > MAX_PAYLOAD as usize {
        return Err(RunnerSendError::FramePreparation(io::Error::new(
            io::ErrorKind::InvalidData,
            "payload too large",
        )));
    }
    // A failed write_all may have sent only part of the frame. The caller must
    // discard this stream and stop the runner instead of sending another frame.
    frame.write_to(stream).map_err(RunnerSendError::Write)
}

fn resolve_runner_binary() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var(RUNNER_ENV) {
        return Ok(PathBuf::from(p));
    }

    let exe = std::env::current_exe().map_err(|e| format!("current_exe: {e}"))?;
    let exe_dir = exe.parent().ok_or("exe has no parent")?;

    let candidate = if cfg!(debug_assertions) {
        exe_dir
            .join("../")
            .join("debug")
            .join("griffon-daemon-runner")
    } else {
        PathBuf::from("/usr/bin/griffon-daemon-runner")
    };

    if candidate.exists() {
        Ok(candidate)
    } else {
        Err(format!("runner not found at {:?}", candidate))
    }
}

impl PluginManager {
    pub fn new<P: AsRef<Path>>(dir: P) -> Self {
        let runner_binary = resolve_runner_binary().expect("runner binary not found");
        Self::new_with_runner_binary(dir, runner_binary)
    }

    fn new_with_runner_binary<P: AsRef<Path>>(dir: P, runner_binary: PathBuf) -> Self {
        let (events_tx, events_rx) = mpsc::channel();

        Self {
            plugins_dir: dir.as_ref().to_path_buf(),
            runner_binary,
            plugins_list: Vec::new(),
            next_request_id: 0,
            events_tx,
            events_rx,
            pending_events: VecDeque::new(),
        }
    }

    fn alloc_request_id(&mut self) -> u32 {
        self.next_request_id = self.next_request_id.wrapping_add(1);

        if self.next_request_id == 0 {
            self.next_request_id = 1;
        }

        self.next_request_id
    }

    pub fn list_plugins(&self) -> Vec<PluginInfoDto> {
        self.plugins_list
            .iter()
            .map(|plugin| plugin.plugin_info.clone())
            .collect()
    }

    pub fn scan_dir(&mut self) {
        let mut current_paths = Vec::new();
        use std::{env, fs};

        LOGGER_PM.debug(format!("Scanning dir {:?}", env::current_dir().unwrap()));

        if let Err(e) = fs::create_dir_all(&self.plugins_dir) {
            LOGGER_PM.error(format!(
                "Failed to ensure plugin directory {:?}: {}",
                self.plugins_dir, e
            ));
            return;
        }

        LOGGER_PM.debug(format!(
            "Plugin dir {:?} | Exists {}",
            self.plugins_dir,
            self.plugins_dir.exists()
        ));

        let entries = match fs::read_dir(&self.plugins_dir) {
            Ok(entries) => entries,
            Err(e) => {
                LOGGER_PM.error(format!(
                    "Failed to read plugin directory {:?}: {}",
                    self.plugins_dir, e
                ));
                return;
            }
        };

        for entry in entries {
            let path = match entry {
                Ok(entry) => entry.path(),
                Err(e) => {
                    LOGGER_PM.warn(format!("Failed to read a directory entry: {}", e));
                    continue;
                }
            };

            if Self::is_shared_library(&path) {
                current_paths.push(path.clone());
                self.check_plugin(&path);
            }
        }

        let mut i = 0;
        while i < self.plugins_list.len() {
            let path = PathBuf::from(&self.plugins_list[i].plugin_info.path);

            if !current_paths.contains(&path) {
                self.remove_plugin_at(i);
            } else {
                i += 1;
            }
        }
    }

    pub fn switch_status_plugin(&mut self, uuid: [u8; 16]) -> io::Result<bool> {
        let pos = self
            .plugins_list
            .iter()
            .position(|plugin| plugin.plugin_info.plugin_uuid == uuid)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "plugin not found"))?;

        if self.plugins_list[pos].enabled {
            if let Some(process) = self.plugins_list[pos].process.as_mut() {
                process.kill()?;
            }

            self.plugins_list[pos].process = None;
            self.plugins_list[pos].fd = None;
            self.plugins_list[pos].enabled = false;
            self.plugins_list[pos].plugin_info.status = false;

            LOGGER_PM.info(format!(
                "Plugin {} {} disabled",
                self.plugins_list[pos].plugin_info.name,
                format_uuid_bytes(&uuid)
            ));

            plugin_history::plugin_disabled(&self.plugins_list[pos].plugin_info);

            return Ok(false);
        }

        let plugin_path = PathBuf::from(self.plugins_list[pos].plugin_info.path.clone());

        let (child, fd, mut info) = self.launch_runner(&plugin_path).map_err(io::Error::other)?;

        {
            let plugin = &mut self.plugins_list[pos];

            plugin.process = Some(child);
            plugin.fd = Some(fd);
            plugin.enabled = true;

            info.path = plugin.plugin_info.path.clone();
            plugin.plugin_info.pid = info.pid;
            plugin.plugin_info.name = info.name;
            plugin.plugin_info.status = true;
        }

        let handshake_res = {
            let plugin = &mut self.plugins_list[pos];
            read_plugin_messages(plugin, self.events_tx.clone())
        };

        if let Err(e) = handshake_res {
            LOGGER_PM_NETWORK.error(format!(
                "Plugin {} {} enable handshake failed: {e}",
                self.plugins_list[pos].plugin_info.name,
                format_uuid_bytes(&self.plugins_list[pos].plugin_info.plugin_uuid)
            ));

            plugin_history::plugin_enable_failed(
                &self.plugins_list[pos].plugin_info,
                &e.to_string(),
            );

            if let Some(process) = self.plugins_list[pos].process.as_mut() {
                let _ = process.kill();
            }

            self.plugins_list[pos].process = None;
            self.plugins_list[pos].fd = None;
            self.plugins_list[pos].enabled = false;
            self.plugins_list[pos].plugin_info.status = false;

            return Err(e);
        }

        LOGGER_PM.info(format!(
            "Plugin {} {} enabled",
            self.plugins_list[pos].plugin_info.name,
            format_uuid_bytes(&self.plugins_list[pos].plugin_info.plugin_uuid)
        ));

        ensure_plugin_exists_in_config(&self.plugins_list[pos]);
        plugin_history::plugin_enabled(&self.plugins_list[pos].plugin_info);

        Ok(true)
    }

    pub fn is_plugin_enabled(&self, uuid: [u8; 16]) -> bool {
        self.plugins_list
            .iter()
            .find(|plugin| plugin.plugin_info.plugin_uuid == uuid)
            .map(|plugin| plugin.enabled)
            .unwrap_or(false)
    }

    pub fn send_call(&mut self, uuid: [u8; 16], call: CallPayload) -> io::Result<u32> {
        let request_id = self.alloc_request_id();

        let msg = Message::Call {
            request_id,
            data: call.clone(),
        };

        let pos = self
            .plugins_list
            .iter()
            .position(|plugin| plugin.plugin_info.plugin_uuid == uuid)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "plugin not found"))?;

        let (plugin_info, send_result) = {
            let plugin = &mut self.plugins_list[pos];
            if !plugin.enabled {
                plugin_history::plugin_call_rejected(
                    &plugin.plugin_info,
                    request_id,
                    &call.fn_name,
                    "plugin_disabled",
                );

                return Err(io::Error::other("plugin is disabled"));
            }

            let plugin_info = plugin.plugin_info.clone();
            let send_result = match plugin.fd.as_mut() {
                Some(fd) => send_runner_message(fd, msg),
                None => Err(RunnerSendError::FramePreparation(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    "plugin fd missing",
                ))),
            };
            (plugin_info, send_result)
        };
        let plugin_name = plugin_info.name.clone();
        let function_name = call.fn_name.clone();
        let args_count = call.args.len();

        match send_result {
            Ok(()) => {
                plugin_history::plugin_call_requested(
                    &plugin_info,
                    request_id,
                    &function_name,
                    args_count,
                );
                Ok(request_id)
            }
            Err(error) => Err(self.handle_runner_send_error(pos, &plugin_name, error)),
        }
    }

    fn handle_runner_send_error(
        &mut self,
        pos: usize,
        plugin_name: &str,
        error: RunnerSendError,
    ) -> io::Error {
        match error {
            RunnerSendError::TimeoutConfiguration(error)
            | RunnerSendError::FramePreparation(error) => {
                LOGGER_PM_NETWORK.warn(format!(
                    "Could not prepare call for plugin {plugin_name}: {error}"
                ));
                error
            }
            RunnerSendError::Write(error) => {
                let reason = format!("Runner call write failed: {error}");
                LOGGER_PM_NETWORK.error(format!(
                    "Plugin {plugin_name} write failed; invalidating runner: {error}"
                ));
                self.invalidate_runner_after_write_failure(pos, reason.clone());
                io::Error::new(error.kind(), reason)
            }
        }
    }

    fn invalidate_runner_after_write_failure(&mut self, pos: usize, reason: String) {
        let plugin = &mut self.plugins_list[pos];
        let pid = plugin
            .process
            .as_ref()
            .map(Child::id)
            .unwrap_or(plugin.plugin_info.pid);
        if let Some(mut process) = plugin.process.take() {
            let kill_succeeded = match process.kill() {
                Ok(()) => true,
                Err(error) => {
                    LOGGER_PM_NETWORK.error(format!(
                        "Failed to kill runner {pid} after a write failure: {error}"
                    ));
                    false
                }
            };
            match process.try_wait() {
                Ok(Some(_)) => {}
                Ok(None) | Err(_) => {
                    if !kill_succeeded {
                        LOGGER_PM_NETWORK.warn(format!(
                            "Runner {pid} is still active after a failed kill; reaping in background"
                        ));
                    }
                    std::thread::spawn(move || {
                        if let Err(error) = process.wait() {
                            LOGGER_PM_NETWORK.error(format!(
                                "Failed to reap runner {pid} after a write failure: {error}"
                            ));
                        }
                    });
                }
            }
        }
        plugin.fd = None;
        plugin.enabled = false;
        plugin.plugin_info.status = false;
        let _ = self.events_tx.send(PluginEvent::Closed { pid, reason });
    }

    pub fn try_recv_event(&mut self) -> Option<PluginEvent> {
        if let Some(event) = self.pending_events.pop_front() {
            return Some(event);
        }

        match self.events_rx.try_recv() {
            Ok(event) => Some(event),
            Err(TryRecvError::Empty) | Err(TryRecvError::Disconnected) => None,
        }
    }

    pub fn wait_for_response(&mut self, request_id: u32) -> io::Result<PluginEvent> {
        if let Some(pos) = self.pending_events.iter().position(|event| {
            matches!(
                event,
                PluginEvent::Result { request_id: rid, .. }
                    | PluginEvent::Error { request_id: rid, .. }
                    if *rid == request_id
            )
        }) {
            return Ok(self.pending_events.remove(pos).unwrap());
        }

        loop {
            let event = self.events_rx.recv().map_err(|_| {
                io::Error::new(io::ErrorKind::BrokenPipe, "event channel disconnected")
            })?;

            let is_match = matches!(
                event,
                PluginEvent::Result { request_id: rid, .. }
                    | PluginEvent::Error { request_id: rid, .. }
                    if rid == request_id
            );

            if is_match {
                return Ok(event);
            }

            self.pending_events.push_back(event);
        }
    }

    pub fn get_plugin_name(&self, uuid: [u8; 16]) -> Option<String> {
        self.plugins_list
            .iter()
            .find(|plugin| plugin.plugin_info.plugin_uuid == uuid)
            .map(|plugin| plugin.plugin_info.name.clone())
    }

    fn check_plugin(&mut self, path: &Path) {
        let path_str = path.to_string_lossy();

        let already_known = self
            .plugins_list
            .iter()
            .any(|plugin| plugin.plugin_info.path == path_str);

        if already_known {
            LOGGER_PM.debug(format!("Plugin already known {}", path.display()));
            return;
        }

        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("unknown_plugin")
            .to_string();

        let managed = ManagedPlugin {
            process: None,
            fd: None,
            enabled: false,
            plugin_info: PluginInfoDto {
                pid: 0,
                name: file_name.clone(),
                plugin_uuid: [0; 16],
                status: false,
                path: path.display().to_string(),
                functions: Vec::new(),
            },
        };

        self.plugins_list.push(managed);

        LOGGER_PM.info(format!("New plugin discovered {}", path.display()));
        LOGGER_PM.info(format!(
            "event=plugin_discovered name=\"{}\" path=\"{}\"",
            file_name,
            path.display()
        ));

        if let Some(last) = self.plugins_list.last() {
            let uuid = last.plugin_info.plugin_uuid;

            if uuid == [0; 16] {
                let index = self.plugins_list.len() - 1;
                let plugin_path = PathBuf::from(&self.plugins_list[index].plugin_info.path);

                let enable_res = {
                    let (child, fd, info) =
                        match self.launch_runner(&plugin_path).map_err(io::Error::other) {
                            Ok(value) => value,
                            Err(e) => {
                                LOGGER_PM.error(format!(
                                    "Failed to launch runner: {}: {e}",
                                    plugin_path.display()
                                ));

                                plugin_history::plugin_enable_failed(
                                    &self.plugins_list[index].plugin_info,
                                    &e.to_string(),
                                );

                                return;
                            }
                        };

                    self.plugins_list[index].process = Some(child);
                    self.plugins_list[index].fd = Some(fd);
                    self.plugins_list[index].enabled = true;
                    self.plugins_list[index].plugin_info.pid = info.pid;
                    self.plugins_list[index].plugin_info.name = info.name;
                    self.plugins_list[index].plugin_info.status = true;

                    read_plugin_messages(&mut self.plugins_list[index], self.events_tx.clone())
                };

                if let Err(e) = enable_res {
                    LOGGER_PM_NETWORK.error(format!(
                        "Plugin {} handshake failed: {e}",
                        self.plugins_list[index].plugin_info.name
                    ));

                    plugin_history::plugin_enable_failed(
                        &self.plugins_list[index].plugin_info,
                        &e.to_string(),
                    );

                    if let Some(process) = self.plugins_list[index].process.as_mut() {
                        let _ = process.kill();
                    }

                    self.plugins_list[index].process = None;
                    self.plugins_list[index].fd = None;
                    self.plugins_list[index].enabled = false;
                    self.plugins_list[index].plugin_info.status = false;
                } else {
                    ensure_plugin_exists_in_config(&self.plugins_list[index]);
                    plugin_history::plugin_enabled(&self.plugins_list[index].plugin_info);
                }
            }
        }
    }

    fn remove_plugin_at(&mut self, index: usize) {
        let mut plugin = self.plugins_list.remove(index);

        LOGGER_PM.info(format!("Plugin {} removed", plugin.plugin_info.name));

        plugin_history::plugin_removed(&plugin.plugin_info, plugin.enabled);

        if plugin.enabled
            && let Some(process) = plugin.process.as_mut()
            && let Err(e) = process.kill()
        {
            LOGGER_PM.error(format!(
                "Failed to kill plugin {}: {}",
                plugin.plugin_info.name, e
            ));

            plugin_history::plugin_remove_kill_failed(&plugin.plugin_info, &e.to_string());
        }
    }

    fn is_shared_library(path: &Path) -> bool {
        path.is_file() && path.extension().is_some_and(|ext| ext == "so")
    }

    fn launch_runner(
        &self,
        plugin_path: &Path,
    ) -> Result<(Child, UnixStream, PluginInfoDto), String> {
        let path = plugin_path.display().to_string();
        let tmp_name = plugin_path.display().to_string();
        let name = tmp_name.rsplit('/').next().unwrap().to_string();

        let (core_fd, runner_fd) = socketpair(
            AddressFamily::Unix,
            SockType::Stream,
            None,
            SockFlag::empty(),
        )
        .map_err(|e| format!("socketpair failed: {e}"))?;

        let mut cmd = Command::new(&self.runner_binary);
        cmd.arg(path);

        unsafe {
            cmd.pre_exec(move || {
                if libc::dup2(runner_fd.as_raw_fd(), 3) == -1 {
                    return Err(io::Error::last_os_error());
                }

                Ok(())
            });
        }

        let child = cmd
            .spawn()
            .map_err(|e| format!("failed to spawn runner: {e}"))?;

        let core_stream = unsafe { UnixStream::from_raw_fd(core_fd.into_raw_fd()) };

        let plugin_info = PluginInfoDto {
            pid: child.id(),
            name,
            status: true,
            plugin_uuid: [0; 16],
            path: plugin_path.display().to_string(),
            functions: Vec::new(),
        };

        LOGGER_PM.info(format!(
            "Plugin {} ({}) has been started.",
            plugin_info.name, plugin_info.pid
        ));

        Ok((child, core_stream, plugin_info))
    }
}

fn ensure_plugin_exists_in_config(plugin: &ManagedPlugin) {
    if let Err(e) = DaemonConfig::ensure_plugin_exists(plugin.plugin_info.plugin_uuid) {
        LOGGER_PM.error(format!(
            "Failed to sync plugin config for {} {}: {}",
            plugin.plugin_info.name,
            format_uuid_bytes(&plugin.plugin_info.plugin_uuid),
            e
        ));
    }
}

fn read_plugin_messages(
    plugin: &mut ManagedPlugin,
    events_tx: Sender<PluginEvent>,
) -> io::Result<()> {
    let fd = plugin
        .fd
        .as_mut()
        .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "plugin fd missing"))?;

    let mut fd_clone = fd
        .try_clone()
        .map_err(|e| io::Error::other(format!("Failed to clone fd: {e}")))?;

    let pid = plugin
        .process
        .as_ref()
        .map(|process| process.id())
        .unwrap_or(0);

    send_message(&mut fd_clone, Message::Hello)?;

    LOGGER_PM_NETWORK.debug("Send Hello done");

    let hello_ok = match recv_message(&mut fd_clone) {
        Ok(message) => match message {
            Message::HelloOk(payload) => {
                LOGGER_PM_NETWORK.debug(format!(
                    "HelloOk received from {:?} ({}) function = {:?}",
                    format_uuid_bytes(&payload.uuid),
                    payload.name,
                    payload.functions
                ));

                payload
            }
            other => {
                LOGGER_PM_NETWORK.error(format!(
                    "received unexpected message for hello: {:?}",
                    other
                ));

                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "expected HelloOk",
                ));
            }
        },
        Err(e) => {
            LOGGER_PM_NETWORK.error(format!("recv_message failed: {}", e));
            return Err(e);
        }
    };

    plugin.plugin_info.name = hello_ok.name;
    plugin.plugin_info.functions = hello_ok.functions;
    plugin.plugin_info.plugin_uuid = hello_ok.uuid;
    plugin.plugin_info.pid = pid;
    plugin.plugin_info.status = true;

    let name = plugin.plugin_info.name.clone();
    let plugin_uuid = plugin.plugin_info.plugin_uuid;

    LOGGER_PM_NETWORK.info(format!(
        "Plugin {name} {} ({pid}) handshake OK, functions={:?}",
        format_uuid_bytes(&plugin_uuid),
        plugin.plugin_info.functions
    ));

    std::thread::spawn(move || {
        loop {
            let msg = match recv_message(&mut fd_clone) {
                Ok(message) => message,
                Err(e) => {
                    LOGGER_PM_NETWORK.info(format!("{name} ({pid}) closed / recv error: {e}"));

                    plugin_history::plugin_closed(&name, plugin_uuid, pid, &e.to_string());

                    let _ = events_tx.send(PluginEvent::Closed {
                        pid,
                        reason: e.to_string(),
                    });

                    break;
                }
            };

            match msg {
                Message::Result { request_id, data } => {
                    LOGGER_PM_NETWORK.info(format!(
                        "Plugin {name} ({pid}) RESULT id={request_id} ok={} output={}",
                        data.ok, data.output
                    ));

                    plugin_history::plugin_result(
                        &name,
                        plugin_uuid,
                        pid,
                        request_id,
                        data.ok,
                        &data.output,
                    );

                    let _ = events_tx.send(PluginEvent::Result {
                        pid,
                        request_id,
                        ok: data.ok,
                        output: data.output,
                    });
                }

                Message::Error { request_id, data } => {
                    LOGGER_PM_NETWORK.error(format!(
                        "Plugin {name} ({pid}) ERROR id={request_id} code={} message={}",
                        data.code, data.message
                    ));

                    let message = data.message.clone();

                    plugin_history::plugin_error(&name, plugin_uuid, pid, request_id, &message);

                    let _ = events_tx.send(PluginEvent::Error {
                        pid,
                        request_id,
                        message: data.message,
                    });
                }

                Message::Heartbeat => {
                    LOGGER_PM_NETWORK.debug(format!("Plugin {name} ({pid}) HEARTBEAT OK"));

                    let _ = events_tx.send(PluginEvent::Heartbeat { pid });
                }

                other => {
                    LOGGER_PM_NETWORK.info(format!(
                        "Plugin {name} ({pid}) UNKNOWN message received : {:?}",
                        other
                    ));

                    plugin_history::plugin_unknown_message(
                        &name,
                        plugin_uuid,
                        pid,
                        &format!("{:?}", other),
                    );
                }
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod runner_launch {
    use super::PluginManager;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    fn fake_runner(dir: &Path) -> std::path::PathBuf {
        let runner = dir.join("fake-runner");
        fs::write(&runner, "#!/bin/sh\nexit 0\n").expect("write fake runner");
        let mut permissions = fs::metadata(&runner)
            .expect("read fake runner metadata")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&runner, permissions).expect("make fake runner executable");
        runner
    }

    #[test]
    fn launch_runner_uses_fake_runner_without_loading_a_plugin() {
        let temp_dir = tempfile::tempdir().expect("create temp directory");
        let runner = fake_runner(temp_dir.path());
        let plugin_path = temp_dir.path().join("example.so");

        let manager = PluginManager::new_with_runner_binary(temp_dir.path(), runner);

        let (mut child, _stream, info) = manager
            .launch_runner(&plugin_path)
            .expect("launch fake runner");

        assert_eq!(info.name, "example.so");
        assert_eq!(info.path, plugin_path.display().to_string());
        assert!(info.status);
        assert_eq!(info.pid, child.id());
        assert!(child.wait().expect("wait for fake runner").success());
    }
}

#[cfg(test)]
mod runner_write_timeout {
    use super::*;
    use std::time::Instant;

    #[test]
    fn blocked_runner_write_times_out_and_invalidates_the_stream() {
        let directory = tempfile::tempdir().unwrap();
        let mut manager = PluginManager::new_with_runner_binary(
            directory.path(),
            directory.path().join("runner"),
        );
        let plugin_uuid = [7; 16];
        let (writer, _reader_that_does_not_read) = UnixStream::pair().unwrap();
        manager.plugins_list.push(ManagedPlugin {
            process: None,
            fd: Some(writer),
            enabled: true,
            plugin_info: PluginInfoDto {
                pid: 1234,
                name: "fake-plugin".into(),
                status: true,
                plugin_uuid,
                path: "fake-plugin.so".into(),
                functions: vec!["work".into()],
            },
        });

        let started = Instant::now();
        let error = manager
            .send_call(
                plugin_uuid,
                CallPayload {
                    fn_name: "work".into(),
                    args: vec!["x".repeat(900_000)],
                },
            )
            .expect_err("the unread socket should fill and time out");
        match error.kind() {
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock => {
                assert!(!manager.plugins_list[0].enabled);
                assert!(manager.plugins_list[0].fd.is_none());
                assert!(matches!(
                    manager.try_recv_event(),
                    Some(PluginEvent::Closed { pid: 1234, .. })
                ));
            }
            // A sandbox may reject setting SO_SNDTIMEO. This happens before
            // the first frame byte and must leave the runner available.
            io::ErrorKind::PermissionDenied => {
                assert!(manager.plugins_list[0].enabled);
                assert!(manager.plugins_list[0].plugin_info.status);
                assert!(manager.plugins_list[0].fd.is_some());
                assert!(manager.try_recv_event().is_none());
            }
            other => panic!("unexpected blocked socket error: {other:?}"),
        }
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn timeout_configuration_failure_preserves_runner_and_pending_channel() {
        let directory = tempfile::tempdir().unwrap();
        let mut manager = PluginManager::new_with_runner_binary(
            directory.path(),
            directory.path().join("runner"),
        );
        let plugin_uuid = [7; 16];
        let (writer, _peer) = UnixStream::pair().unwrap();
        manager.plugins_list.push(ManagedPlugin {
            process: None,
            fd: Some(writer),
            enabled: true,
            plugin_info: PluginInfoDto {
                pid: 1234,
                name: "fake-plugin".into(),
                status: true,
                plugin_uuid,
                path: "fake-plugin.so".into(),
                functions: vec!["work".into()],
            },
        });

        let error = manager.handle_runner_send_error(
            0,
            "fake-plugin",
            RunnerSendError::TimeoutConfiguration(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "sandbox denied socket option",
            )),
        );

        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(manager.plugins_list[0].enabled);
        assert!(manager.plugins_list[0].plugin_info.status);
        assert!(manager.plugins_list[0].fd.is_some());
        assert!(manager.try_recv_event().is_none());
    }

    #[test]
    fn write_failure_after_timeout_setup_invalidates_runner() {
        struct PartialThenBrokenWriter {
            first_write: bool,
            bytes_written: usize,
        }
        impl Write for PartialThenBrokenWriter {
            fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
                if self.first_write {
                    self.first_write = false;
                    let count = buffer.len().min(5);
                    self.bytes_written += count;
                    Ok(count)
                } else {
                    Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "fake partial write",
                    ))
                }
            }

            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        let directory = tempfile::tempdir().unwrap();
        let mut manager = PluginManager::new_with_runner_binary(
            directory.path(),
            directory.path().join("runner"),
        );
        let plugin_uuid = [7; 16];
        let (writer, _peer) = UnixStream::pair().unwrap();
        manager.plugins_list.push(ManagedPlugin {
            process: None,
            fd: Some(writer),
            enabled: true,
            plugin_info: PluginInfoDto {
                pid: 1234,
                name: "fake-plugin".into(),
                status: true,
                plugin_uuid,
                path: "fake-plugin.so".into(),
                functions: vec!["work".into()],
            },
        });

        let mut writer = PartialThenBrokenWriter {
            first_write: true,
            bytes_written: 0,
        };
        let send_error = write_runner_frame(
            &mut writer,
            Message::Call {
                request_id: 1,
                data: CallPayload {
                    fn_name: "work".into(),
                    args: vec![],
                },
            },
        )
        .expect_err("the post-configuration write should fail");
        assert_eq!(writer.bytes_written, 5);
        assert!(matches!(send_error, RunnerSendError::Write(_)));
        let error = manager.handle_runner_send_error(0, "fake-plugin", send_error);

        assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
        assert!(!manager.plugins_list[0].enabled);
        assert!(!manager.plugins_list[0].plugin_info.status);
        assert!(manager.plugins_list[0].fd.is_none());
        assert!(matches!(
            manager.try_recv_event(),
            Some(PluginEvent::Closed { pid: 1234, reason }) if reason.contains("write failed")
        ));
    }
}
