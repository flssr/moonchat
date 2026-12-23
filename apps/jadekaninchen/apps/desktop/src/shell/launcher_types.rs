//! Shared launcher types, errors, lockstep check and state handle.

use super::launcher_assets::{kill_daemon_process_tree, ReadyInfo};
use crate::shell::control::ControlClient;
use crate::shell::diagnostics::CrashPhase;
use std::collections::VecDeque;
use std::fmt;
use std::path::PathBuf;
use std::process::Child;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

pub const STDERR_TAIL_LIMIT: usize = 30;
pub const DEFAULT_STARTUP_TIMEOUT: Duration = Duration::from_secs(12);
pub const GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LauncherError {
    VersionMismatch {
        shell_version: String,
        daemon_version: String,
    },
    Launch {
        message: String,
        stderr_tail: Vec<String>,
    },
}

impl LauncherError {
    pub fn launch(message: impl Into<String>, stderr_tail: Vec<String>) -> Self {
        LauncherError::Launch {
            message: message.into(),
            stderr_tail,
        }
    }

    pub fn stderr_tail(&self) -> &[String] {
        match self {
            LauncherError::Launch { stderr_tail, .. } => stderr_tail,
            LauncherError::VersionMismatch { .. } => &[],
        }
    }

    pub fn phase(&self) -> CrashPhase {
        match self {
            LauncherError::VersionMismatch { .. } => CrashPhase::VersionLockstep,
            LauncherError::Launch { .. } => CrashPhase::DaemonStart,
        }
    }
}

impl fmt::Display for LauncherError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LauncherError::VersionMismatch {
                shell_version,
                daemon_version,
            } => write!(
                f,
                "Version lockstep check failed: desktop shell ({shell_version}) does not match daemon ({daemon_version}). Startup refused; please reinstall or update the full package."
            ),
            LauncherError::Launch { message, .. } => f.write_str(message),
        }
    }
}

impl std::error::Error for LauncherError {}

pub fn verify_version_lockstep(
    shell_version: &str,
    daemon_version: Option<&str>,
) -> Result<(), LauncherError> {
    let expected = shell_version.trim();
    if expected.is_empty() {
        return Ok(());
    }
    let actual = daemon_version.unwrap_or("").trim();
    if actual.is_empty() || actual != expected {
        return Err(LauncherError::VersionMismatch {
            shell_version: expected.to_string(),
            daemon_version: if actual.is_empty() {
                "unknown".to_string()
            } else {
                actual.to_string()
            },
        });
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExitInfo {
    pub pid: Option<u32>,
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub stderr_tail: Vec<String>,
}

pub type ExitCallback = Arc<dyn Fn(ExitInfo) + Send + Sync + 'static>;

#[derive(Clone)]
pub struct DaemonLauncherOptions {
    pub host: String,
    pub port: u16,
    pub home_dir: Option<PathBuf>,
    pub daemon_cli_path: Option<PathBuf>,
    pub ws_proto_path: Option<PathBuf>,
    pub node_exec_path: Option<PathBuf>,
    pub expected_version: Option<String>,
    pub startup_timeout: Duration,
    pub on_unexpected_exit: Option<ExitCallback>,
}

impl Default for DaemonLauncherOptions {
    fn default() -> Self {
        Self {
            host: "127.0.0.1".to_string(),
            port: 0,
            home_dir: None,
            daemon_cli_path: None,
            ws_proto_path: None,
            node_exec_path: None,
            expected_version: None,
            startup_timeout: DEFAULT_STARTUP_TIMEOUT,
            on_unexpected_exit: None,
        }
    }
}

impl fmt::Debug for DaemonLauncherOptions {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DaemonLauncherOptions")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("home_dir", &self.home_dir)
            .field("daemon_cli_path", &self.daemon_cli_path)
            .field("ws_proto_path", &self.ws_proto_path)
            .field("node_exec_path", &self.node_exec_path)
            .field("expected_version", &self.expected_version)
            .field("startup_timeout", &self.startup_timeout)
            .field("on_unexpected_exit", &self.on_unexpected_exit.is_some())
            .finish()
    }
}

#[derive(Clone)]
pub struct EnsureRunning {
    pub client: ControlClient,
    pub spawned_by_desktop: bool,
    pub control_url: String,
    pub control_token: String,
    pub daemon_version: String,
    pub pid: Option<u32>,
}

impl fmt::Debug for EnsureRunning {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("EnsureRunning")
            .field("client", &self.client)
            .field("spawned_by_desktop", &self.spawned_by_desktop)
            .field("control_url", &self.control_url)
            .field("control_token", &"<redacted>")
            .field("daemon_version", &self.daemon_version)
            .field("pid", &self.pid)
            .finish()
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct SharedState {
    pub(super) owned_pid: Option<u32>,
    pub(super) ready: Option<ReadyInfo>,
    pub(super) stderr_tail: VecDeque<String>,
    pub(super) exit: Option<ExitInfo>,
    pub(super) unexpected_exit: Option<ExitInfo>,
    pub(super) intentional_stop: bool,
    pub(super) cancel_requested: bool,
}

#[derive(Clone, Debug)]
pub struct DaemonStatusHandle {
    pub(super) shared: Arc<Mutex<SharedState>>,
}

impl DaemonStatusHandle {
    pub fn owned_pid(&self) -> Option<u32> {
        lock_state(&self.shared).owned_pid
    }

    pub fn ready_info(&self) -> Option<ReadyInfo> {
        lock_state(&self.shared).ready.clone()
    }

    pub fn stderr_tail(&self) -> Vec<String> {
        lock_state(&self.shared)
            .stderr_tail
            .iter()
            .cloned()
            .collect()
    }

    pub fn has_exited(&self) -> bool {
        lock_state(&self.shared).exit.is_some()
    }

    pub fn exit_info(&self) -> Option<ExitInfo> {
        lock_state(&self.shared).exit.clone()
    }

    pub fn take_unexpected_exit(&self) -> Option<ExitInfo> {
        lock_state(&self.shared).unexpected_exit.take()
    }

    pub fn cancel_pending_start(&self) -> Option<u32> {
        let mut guard = lock_state(&self.shared);
        guard.cancel_requested = true;
        guard.intentional_stop = true;
        guard.owned_pid.take()
    }
}

pub(super) struct OwnedChild {
    pub(super) pid: Option<u32>,
    pub(super) _child: Arc<Mutex<Child>>,
    pub(super) _monitor: JoinHandle<()>,
}

pub(super) fn kill_owned_process_tree(owned: &OwnedChild) {
    if !kill_daemon_process_tree(owned.pid) {
        let mut child = match owned._child.lock() {
            Ok(child) => child,
            Err(poisoned) => poisoned.into_inner(),
        };
        let _ = child.kill();
    }
}

pub(super) fn lock_state(shared: &Arc<Mutex<SharedState>>) -> MutexGuard<'_, SharedState> {
    shared
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
