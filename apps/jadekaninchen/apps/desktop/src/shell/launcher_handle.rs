//! Send-safe handle around a managed daemon launcher.
//!
//! Rune background tasks clone this handle instead of moving the launcher
//! itself, while the UI thread keeps its own clone for shutdown.

use super::launcher::{
    kill_daemon_process_tree, DaemonLauncher, DaemonLauncherOptions, DaemonStatusHandle,
    EnsureRunning, ExitInfo, LauncherError,
};
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};

#[derive(Clone)]
pub struct DaemonHandle {
    launcher: Arc<Mutex<DaemonLauncher>>,
    status: DaemonStatusHandle,
    data_dir: PathBuf,
    log_file_path: PathBuf,
}

impl fmt::Debug for DaemonHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DaemonHandle")
            .field("status", &self.status)
            .finish_non_exhaustive()
    }
}

impl DaemonHandle {
    pub fn new(options: DaemonLauncherOptions) -> Self {
        let launcher = DaemonLauncher::new(options);
        let status = launcher.status_handle();
        let data_dir = launcher.data_dir().to_path_buf();
        let log_file_path = launcher.log_file_path();
        Self {
            launcher: Arc::new(Mutex::new(launcher)),
            status,
            data_dir,
            log_file_path,
        }
    }

    pub fn ensure_running(&self) -> Result<EnsureRunning, LauncherError> {
        lock_launcher(&self.launcher).ensure_running()
    }

    pub fn stop_if_owned(&self) {
        match self.launcher.try_lock() {
            Ok(mut launcher) => launcher.stop_if_owned(),
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner().stop_if_owned(),
            Err(TryLockError::WouldBlock) => self.abort_contended_start(),
        }
    }

    pub fn stop_if_owned_sync(&self) {
        match self.launcher.try_lock() {
            Ok(mut launcher) => launcher.stop_if_owned_sync(),
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner().stop_if_owned_sync(),
            Err(TryLockError::WouldBlock) => self.abort_contended_start(),
        }
    }

    fn abort_contended_start(&self) {
        let pid = self.status.cancel_pending_start();
        if pid.is_some() {
            kill_daemon_process_tree(pid);
        }
    }

    pub fn status(&self) -> &DaemonStatusHandle {
        &self.status
    }

    pub fn control_url(&self) -> String {
        lock_launcher(&self.launcher).control_url().to_string()
    }

    pub fn control_token(&self) -> String {
        lock_launcher(&self.launcher).control_token().to_string()
    }

    pub fn data_dir(&self) -> PathBuf {
        self.data_dir.clone()
    }

    pub fn log_file_path(&self) -> PathBuf {
        self.log_file_path.clone()
    }

    pub fn owned_pid(&self) -> Option<u32> {
        self.status.owned_pid()
    }

    pub fn stderr_tail(&self) -> Vec<String> {
        self.status.stderr_tail()
    }

    pub fn take_unexpected_exit(&self) -> Option<ExitInfo> {
        self.status.take_unexpected_exit()
    }
}

fn lock_launcher(launcher: &Arc<Mutex<DaemonLauncher>>) -> MutexGuard<'_, DaemonLauncher> {
    launcher
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
