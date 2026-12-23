//! UI-agnostic desktop shell services.
//!
//! The shell keeps daemon process management, Control API access, crash
//! diagnostics, lifecycle decisions and update checks independent from Rune so
//! the lead app can call them from UI code or from background tasks.

pub mod control;
pub mod diagnostics;
pub mod launcher;
pub mod lifecycle;
pub mod updater;

mod launcher_assets;
mod launcher_handle;
mod launcher_types;

// Test-only visibility: dedicated test files outside shell (actions, app,
// views) reuse these home-dir helpers instead of duplicating fixtures.
#[cfg(test)]
pub(crate) mod test_support;

pub use control::{
    encode_uri_component, is_loopback_host, ControlClient, ControlError, ControlResult,
};
pub use diagnostics::{
    format_crash_diagnostic_report, write_crash_diagnostic_log, write_crash_diagnostic_log_at,
    CrashDiagnosticInput, CrashDiagnosticResult, CrashPhase,
};
pub use launcher::{
    build_daemon_spawn_env, generate_control_token, kill_daemon_process_tree,
    kill_daemon_process_tree_sync, parse_ready_line, read_control_token_from_pid_file,
    resolve_home_dir, resolve_home_dir_from, resolve_runtime_assets, resolve_runtime_assets_with,
    verify_version_lockstep, DaemonLauncher, DaemonLauncherOptions, DaemonSpawnEnvExtra,
    DaemonStatusHandle, EnsureRunning, ExitCallback, ExitInfo, LauncherError, ReadyInfo,
    RuntimeAssets, DEFAULT_STARTUP_TIMEOUT, GRACEFUL_SHUTDOWN_TIMEOUT, READY_PREFIX,
    STDERR_TAIL_LIMIT,
};
pub use launcher_handle::DaemonHandle;
pub use lifecycle::{
    background_close_marker_path, has_background_close_marker, is_auto_launch_supported,
};
pub use updater::{
    check_for_updates, check_for_updates_with, compare_semver, evaluate_manifest,
    fetch_update_feed, parse_update_manifest, FeedResponse, UpdateCheckResult, UpdateFeedManifest,
    DEFAULT_UPDATE_FEED_URL,
};
