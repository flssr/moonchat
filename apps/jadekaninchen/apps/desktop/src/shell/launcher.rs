//! Managed headless daemon launcher.
//!
//! Spawns the Node daemon on a loopback port with an in-memory control token,
//! verifies version lockstep and guarantees its process tree is stopped on exit.

pub use super::launcher_assets::{
    build_daemon_spawn_env, generate_control_token, kill_daemon_process_tree,
    kill_daemon_process_tree_sync, parse_ready_line, read_control_token_from_pid_file,
    resolve_home_dir, resolve_home_dir_from, resolve_runtime_assets, resolve_runtime_assets_with,
    resolve_runtime_assets_with_overrides, DaemonSpawnEnvExtra, ReadyInfo, RuntimeAssets,
    READY_PREFIX,
};
use super::launcher_assets::{
    control_url_for, format_optional_i32, format_timeout_secs, tail_suffix,
};
use super::launcher_types::{kill_owned_process_tree, lock_state, OwnedChild, SharedState};
pub use super::launcher_types::{
    verify_version_lockstep, DaemonLauncherOptions, DaemonStatusHandle, EnsureRunning,
    ExitCallback, ExitInfo, LauncherError, DEFAULT_STARTUP_TIMEOUT, GRACEFUL_SHUTDOWN_TIMEOUT,
    STDERR_TAIL_LIMIT,
};
use crate::shell::control::{is_loopback_host, ControlClient};
use std::collections::BTreeMap;
use std::fmt;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(80);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(120);

pub struct DaemonLauncher {
    host: String,
    requested_port: u16,
    home_dir: PathBuf,
    daemon_cli_path: PathBuf,
    node_exec_path: PathBuf,
    ws_proto_path: Option<PathBuf>,
    expected_version: String,
    startup_timeout: Duration,
    on_unexpected_exit: Option<ExitCallback>,
    shared: Arc<Mutex<SharedState>>,
    startup_done: Arc<AtomicBool>,
    owned: Option<OwnedChild>,
    active_url: String,
    active_token: String,
    spawned_by_desktop: bool,
}

impl fmt::Debug for DaemonLauncher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DaemonLauncher")
            .field("host", &self.host)
            .field("requested_port", &self.requested_port)
            .field("home_dir", &self.home_dir)
            .field("daemon_cli_path", &self.daemon_cli_path)
            .field("node_exec_path", &self.node_exec_path)
            .field("ws_proto_path", &self.ws_proto_path)
            .field("expected_version", &self.expected_version)
            .field("active_url", &self.active_url)
            .field("active_token", &"<redacted>")
            .field("spawned_by_desktop", &self.spawned_by_desktop)
            .finish_non_exhaustive()
    }
}

impl DaemonLauncher {
    pub fn new(options: DaemonLauncherOptions) -> Self {
        let host = {
            let trimmed = options.host.trim();
            if trimmed.is_empty() {
                "127.0.0.1".to_string()
            } else {
                trimmed.to_string()
            }
        };
        let home_dir = resolve_home_dir(options.home_dir.as_deref());
        let executable = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("jadekaninchen"));
        let assets = resolve_runtime_assets(&executable);
        let daemon_cli_path = options.daemon_cli_path.unwrap_or(assets.daemon_cli_path);
        let ws_proto_path = options.ws_proto_path.or(assets.ws_proto_path);
        let node_exec_path = options.node_exec_path.unwrap_or(assets.node_exec_path);
        let expected_version = options
            .expected_version
            .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
        Self {
            host,
            requested_port: options.port,
            home_dir,
            daemon_cli_path,
            node_exec_path,
            ws_proto_path,
            expected_version,
            startup_timeout: options.startup_timeout,
            on_unexpected_exit: options.on_unexpected_exit,
            shared: Arc::new(Mutex::new(SharedState::default())),
            startup_done: Arc::new(AtomicBool::new(false)),
            owned: None,
            active_url: String::new(),
            active_token: String::new(),
            spawned_by_desktop: false,
        }
    }

    pub fn status_handle(&self) -> DaemonStatusHandle {
        DaemonStatusHandle {
            shared: Arc::clone(&self.shared),
        }
    }

    pub fn control_url(&self) -> &str {
        &self.active_url
    }

    pub fn control_token(&self) -> &str {
        &self.active_token
    }

    pub fn data_dir(&self) -> &Path {
        &self.home_dir
    }

    pub fn log_file_path(&self) -> PathBuf {
        self.home_dir.join("daemon.log")
    }

    pub fn owned_pid(&self) -> Option<u32> {
        lock_state(&self.shared).owned_pid
    }

    pub fn stderr_tail(&self) -> Vec<String> {
        lock_state(&self.shared)
            .stderr_tail
            .iter()
            .cloned()
            .collect()
    }

    pub fn take_unexpected_exit(&self) -> Option<ExitInfo> {
        lock_state(&self.shared).unexpected_exit.take()
    }

    pub fn is_owned(&self) -> bool {
        self.owned.is_some()
    }

    pub fn ensure_running(&mut self) -> Result<EnsureRunning, LauncherError> {
        if !is_loopback_host(&self.host) {
            return Err(LauncherError::launch(
                format!("Daemon host must be loopback, refused: {}", self.host),
                Vec::new(),
            ));
        }
        if self.requested_port > 0 {
            let fixed_url = control_url_for(&self.host, self.requested_port);
            let existing_token = read_control_token_from_pid_file(&self.home_dir);
            let probe = ControlClient::new(&fixed_url, &existing_token)
                .map_err(|error| LauncherError::launch(error.to_string(), Vec::new()))?;
            if let Ok(health) = probe.health() {
                verify_version_lockstep(&self.expected_version, Some(&health.version))?;
                self.active_url = fixed_url.clone();
                self.active_token = existing_token.clone();
                self.spawned_by_desktop = false;
                return Ok(EnsureRunning {
                    client: probe,
                    spawned_by_desktop: false,
                    control_url: fixed_url,
                    control_token: existing_token,
                    daemon_version: health.version,
                    pid: (health.pid > 0).then_some(health.pid),
                });
            }
        }
        self.spawn_and_wait()
    }

    fn spawn_and_wait(&mut self) -> Result<EnsureRunning, LauncherError> {
        if lock_state(&self.shared).cancel_requested {
            return Err(LauncherError::launch("Daemon start cancelled", Vec::new()));
        }
        if !self.daemon_cli_path.is_file() {
            return Err(LauncherError::launch(
                format!(
                    "Daemon entry script not found: {}",
                    self.daemon_cli_path.display()
                ),
                Vec::new(),
            ));
        }
        let ephemeral_token = generate_control_token()?;
        let mut base_env: BTreeMap<String, String> = std::env::vars().collect();
        let has_default_api_base = base_env
            .get("MONDCHAT_DEFAULT_API_BASE")
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
        if !has_default_api_base {
            base_env.insert(
                "MONDCHAT_DEFAULT_API_BASE".to_string(),
                crate::model::default_api_base().to_string(),
            );
        }
        let env = build_daemon_spawn_env(
            &base_env,
            &DaemonSpawnEnvExtra {
                ws_proto_path: self.ws_proto_path.clone(),
                control_token: Some(ephemeral_token.clone()),
                omit_token_from_pid_file: true,
                exit_on_stdin_close: true,
                video_call_program: crate::model::VIDEO_CALL_PROGRAM,
            },
        );
        let mut command = Command::new(&self.node_exec_path);
        command
            .arg(&self.daemon_cli_path)
            .arg("start")
            .arg("--host")
            .arg(&self.host)
            .arg("--port")
            .arg(self.requested_port.to_string())
            .arg("--home")
            .arg(&self.home_dir)
            .env_clear()
            .envs(&env)
            // Held open by `Child` and never written: the OS closes it however this process
            // ends, which tells the daemon to exit instead of living on without a window.
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        #[cfg(windows)]
        super::launcher_assets::hide_console_window(&mut command);
        let mut child = command.spawn().map_err(|error| {
            LauncherError::launch(format!("Failed to start daemon: {error}"), Vec::new())
        })?;
        let pid = Some(child.id());
        if lock_state(&self.shared).cancel_requested {
            let _ = child.kill();
            return Err(LauncherError::launch("Daemon start cancelled", Vec::new()));
        }
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            let mut guard = lock_state(&self.shared);
            guard.owned_pid = pid;
            guard.ready = None;
            guard.stderr_tail.clear();
            guard.exit = None;
            guard.unexpected_exit = None;
            guard.intentional_stop = false;
        }
        self.startup_done.store(false, Ordering::SeqCst);
        self.active_url.clear();
        self.active_token.clear();
        self.spawned_by_desktop = true;

        if let Some(stdout) = stdout {
            let shared = Arc::clone(&self.shared);
            spawn_line_reader(stdout, move |line| {
                if let Some(ready) = parse_ready_line(line) {
                    lock_state(&shared).ready = Some(ready);
                }
            });
        }
        if let Some(stderr) = stderr {
            let shared = Arc::clone(&self.shared);
            spawn_line_reader(stderr, move |line| {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    return;
                }
                let mut guard = lock_state(&shared);
                guard.stderr_tail.push_back(trimmed.to_string());
                while guard.stderr_tail.len() > STDERR_TAIL_LIMIT {
                    guard.stderr_tail.pop_front();
                }
            });
        }

        let child = Arc::new(Mutex::new(child));
        let monitor = spawn_monitor(
            pid,
            Arc::clone(&child),
            Arc::clone(&self.shared),
            Arc::clone(&self.startup_done),
            self.on_unexpected_exit.clone(),
        );
        self.owned = Some(OwnedChild {
            pid,
            _child: child,
            _monitor: monitor,
        });

        let mut ready_port: Option<u16> = (self.requested_port > 0).then_some(self.requested_port);
        let deadline = Instant::now() + self.startup_timeout;
        loop {
            if lock_state(&self.shared).cancel_requested {
                if let Some(owned) = self.owned.take() {
                    kill_owned_process_tree(&owned);
                }
                return Err(LauncherError::launch("Daemon start cancelled", Vec::new()));
            }
            let exit_snapshot = lock_state(&self.shared).exit.clone();
            if let Some(exit_info) = exit_snapshot {
                self.owned = None;
                let detail = tail_suffix(&exit_info.stderr_tail, 5);
                return Err(LauncherError::launch(
                    format!(
                        "Daemon exited before becoming ready (code={}, signal={}){}",
                        format_optional_i32(exit_info.code),
                        format_optional_i32(exit_info.signal),
                        detail
                    ),
                    exit_info.stderr_tail,
                ));
            }
            let ready_snapshot = lock_state(&self.shared).ready.clone();
            if let Some(port) = ready_snapshot
                .and_then(|ready| ready.port)
                .filter(|port| *port > 0)
            {
                ready_port = Some(port);
            }
            if let Some(port) = ready_port {
                let url = control_url_for(&self.host, port);
                if let Ok(client) = ControlClient::new(&url, &ephemeral_token) {
                    if let Ok(health) = client.health() {
                        let ready_version = lock_state(&self.shared)
                            .ready
                            .as_ref()
                            .and_then(|ready| ready.version.clone());
                        let daemon_version = if health.version.trim().is_empty() {
                            ready_version.unwrap_or_default()
                        } else {
                            health.version.trim().to_string()
                        };
                        if let Err(error) =
                            verify_version_lockstep(&self.expected_version, Some(&daemon_version))
                        {
                            self.stop_if_owned();
                            return Err(error);
                        }
                        self.startup_done.store(true, Ordering::SeqCst);
                        self.active_url = url.clone();
                        self.active_token = ephemeral_token.clone();
                        let daemon_pid = (health.pid > 0).then_some(health.pid).or(pid);
                        return Ok(EnsureRunning {
                            client,
                            spawned_by_desktop: true,
                            control_url: url,
                            control_token: ephemeral_token.clone(),
                            daemon_version,
                            pid: daemon_pid,
                        });
                    }
                }
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(HEALTH_POLL_INTERVAL);
        }

        let stderr_tail = self.stderr_tail();
        let detail = tail_suffix(&stderr_tail, 5);
        let timeout_secs = format_timeout_secs(self.startup_timeout);
        self.stop_if_owned();
        Err(LauncherError::launch(
            format!("Daemon did not pass health check within {timeout_secs}s{detail}"),
            stderr_tail,
        ))
    }

    pub fn stop_if_owned(&mut self) {
        let Some(owned) = self.owned.take() else {
            let mut guard = lock_state(&self.shared);
            guard.cancel_requested = true;
            guard.intentional_stop = true;
            return;
        };
        let active_url = std::mem::take(&mut self.active_url);
        let active_token = std::mem::take(&mut self.active_token);
        {
            let mut guard = lock_state(&self.shared);
            guard.intentional_stop = true;
            guard.owned_pid = None;
            if guard.exit.is_some() {
                return;
            }
        }
        if !active_url.is_empty() && !active_token.is_empty() {
            if let Ok(client) = ControlClient::new(&active_url, &active_token) {
                let _ = client.shutdown_daemon();
                if wait_for_exit(&self.shared, GRACEFUL_SHUTDOWN_TIMEOUT) {
                    return;
                }
            }
        }
        kill_owned_process_tree(&owned);
        let _ = wait_for_exit(&self.shared, Duration::from_millis(500));
        let mut guard = lock_state(&self.shared);
        if guard.exit.is_none() {
            let stderr_tail: Vec<String> = guard.stderr_tail.iter().cloned().collect();
            guard.exit = Some(ExitInfo {
                pid: owned.pid,
                code: None,
                signal: None,
                stderr_tail,
            });
        }
    }

    pub fn stop_if_owned_sync(&mut self) {
        let Some(owned) = self.owned.take() else {
            let mut guard = lock_state(&self.shared);
            guard.cancel_requested = true;
            guard.intentional_stop = true;
            return;
        };
        self.active_url.clear();
        self.active_token.clear();
        let already_exited = {
            let mut guard = lock_state(&self.shared);
            guard.intentional_stop = true;
            guard.owned_pid = None;
            guard.exit.is_some()
        };
        if !already_exited {
            kill_owned_process_tree(&owned);
        }
    }
}

impl Drop for DaemonLauncher {
    fn drop(&mut self) {
        if let Some(owned) = self.owned.take() {
            let already_exited = {
                let mut guard = lock_state(&self.shared);
                guard.intentional_stop = true;
                guard.owned_pid = None;
                guard.exit.is_some()
            };
            if !already_exited {
                kill_owned_process_tree(&owned);
            }
        }
    }
}

fn spawn_line_reader(
    stream: impl std::io::Read + Send + 'static,
    mut on_line: impl FnMut(&str) + Send + 'static,
) {
    thread::spawn(move || {
        let mut reader = BufReader::new(stream);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            match reader.read_until(b'\n', &mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buffer);
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    on_line(trimmed);
                }
            }
        }
    });
}

fn spawn_monitor(
    pid: Option<u32>,
    child: Arc<Mutex<Child>>,
    shared: Arc<Mutex<SharedState>>,
    startup_done: Arc<AtomicBool>,
    callback: Option<ExitCallback>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        let status = loop {
            let polled = match child.lock() {
                Ok(mut child) => child.try_wait(),
                Err(poisoned) => poisoned.into_inner().try_wait(),
            };
            match polled {
                Ok(Some(status)) => break Some(status),
                Ok(None) => thread::sleep(EXIT_POLL_INTERVAL),
                Err(_) => break None,
            }
        };
        // Let pipe readers drain final stderr lines before recording the tail.
        thread::sleep(Duration::from_millis(30));
        let code = status.as_ref().and_then(ExitStatus::code);
        let signal = status.as_ref().and_then(exit_signal);
        let unexpected = {
            let mut guard = lock_state(&shared);
            let info = ExitInfo {
                pid,
                code,
                signal,
                stderr_tail: guard.stderr_tail.iter().cloned().collect(),
            };
            guard.exit = Some(info.clone());
            guard.owned_pid = None;
            if guard.intentional_stop || !startup_done.load(Ordering::SeqCst) {
                None
            } else {
                guard.unexpected_exit = Some(info.clone());
                Some(info)
            }
        };
        if let Some(info) = unexpected {
            if let Some(callback) = callback {
                callback(info);
            }
        }
    })
}

#[cfg(unix)]
fn exit_signal(status: &ExitStatus) -> Option<i32> {
    use std::os::unix::process::ExitStatusExt;
    status.signal()
}

#[cfg(not(unix))]
fn exit_signal(_status: &ExitStatus) -> Option<i32> {
    None
}

fn wait_for_exit(shared: &Arc<Mutex<SharedState>>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if lock_state(shared).exit.is_some() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(40));
    }
}

#[cfg(test)]
#[path = "launcher_tests.rs"]
mod tests;
