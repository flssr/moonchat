//! Pure desktop lifecycle helpers.
//!
//! Single-instance locking, native dialogs and login item calls stay in the
//! Rune app; this module holds the decision logic so it can be tested headless.

use std::path::{Path, PathBuf};

pub const APP_ID: &str = "com.mondchat.jadekaninchen";
pub const BACKGROUND_CLOSE_MARKER_FILE: &str = "background-close-confirmed";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClosePromptChoice {
    Minimize,
    Quit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloseOutcome {
    AllowClose,
    Hidden,
    Quit,
}

pub fn background_close_marker_path(home_dir: &Path) -> PathBuf {
    home_dir.join(BACKGROUND_CLOSE_MARKER_FILE)
}

pub fn has_background_close_marker(home_dir: &Path) -> bool {
    background_close_marker_path(home_dir).exists()
}

/// Applies the first-close confirmation flow.
///
/// An existing marker hides immediately; choosing minimize writes the marker
/// once, while choosing quit never writes it so the prompt returns next time.
pub fn handle_window_close_to_tray(
    is_quitting: bool,
    home_dir: &Path,
    confirm_background_close: impl FnOnce() -> ClosePromptChoice,
    hide_window: impl FnOnce(),
    quit_app: impl FnOnce(),
) -> CloseOutcome {
    if is_quitting {
        return CloseOutcome::AllowClose;
    }
    let marker = background_close_marker_path(home_dir);
    if marker.exists() {
        hide_window();
        return CloseOutcome::Hidden;
    }
    match confirm_background_close() {
        ClosePromptChoice::Minimize => {
            write_background_close_marker(&marker);
            hide_window();
            CloseOutcome::Hidden
        }
        ClosePromptChoice::Quit => {
            quit_app();
            CloseOutcome::Quit
        }
    }
}

fn write_background_close_marker(marker: &Path) {
    if let Some(parent) = marker.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let timestamp = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default();
    let _ = std::fs::write(marker, format!("{timestamp}\n"));
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SingleInstanceDecision {
    /// Lock acquired: continue boot and focus the window on second-instance signals.
    Primary,
    /// Lock denied: exit immediately without spawning a daemon or window.
    Secondary,
}

impl SingleInstanceDecision {
    pub fn is_primary(self) -> bool {
        matches!(self, SingleInstanceDecision::Primary)
    }
}

/// Pure wrapper for the Rune single-instance lock result.
pub fn decide_single_instance(lock_acquired: bool) -> SingleInstanceDecision {
    if lock_acquired {
        SingleInstanceDecision::Primary
    } else {
        SingleInstanceDecision::Secondary
    }
}

/// Auto-launch login items are only available on Windows and macOS; the lead
/// app binds this decision to Rune's login item APIs.
pub fn is_auto_launch_supported_for_platform(os: &str) -> bool {
    matches!(
        os.trim().to_ascii_lowercase().as_str(),
        "windows" | "win32" | "macos" | "darwin"
    )
}

pub fn is_auto_launch_supported() -> bool {
    is_auto_launch_supported_for_platform(std::env::consts::OS)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryChoice {
    Retry,
    CopyDiag,
    OpenLog,
    Quit,
}

impl RecoveryChoice {
    pub const ALL: [RecoveryChoice; 4] = [
        RecoveryChoice::Retry,
        RecoveryChoice::CopyDiag,
        RecoveryChoice::OpenLog,
        RecoveryChoice::Quit,
    ];

    pub fn from_button_index(index: usize) -> Self {
        match index {
            0 => RecoveryChoice::Retry,
            1 => RecoveryChoice::CopyDiag,
            2 => RecoveryChoice::OpenLog,
            _ => RecoveryChoice::Quit,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecoveryInfo {
    pub detail: String,
    pub log_file_path: PathBuf,
    pub data_dir: PathBuf,
    pub crash_log_path: Option<PathBuf>,
    pub report_text: Option<String>,
}

impl RecoveryInfo {
    pub fn new(
        detail: impl Into<String>,
        log_file_path: impl Into<PathBuf>,
        data_dir: impl Into<PathBuf>,
    ) -> Self {
        Self {
            detail: detail.into(),
            log_file_path: log_file_path.into(),
            data_dir: data_dir.into(),
            crash_log_path: None,
            report_text: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RecoveryAction {
    Retry,
    CopyDiagnostics(String),
    OpenPath(PathBuf),
    /// Exit the shell with code 1.
    Quit,
}

pub fn resolve_open_log_target(
    info: &RecoveryInfo,
    path_exists: impl Fn(&Path) -> bool,
) -> PathBuf {
    if let Some(crash_log) = info.crash_log_path.as_deref() {
        if path_exists(crash_log) {
            return crash_log.to_path_buf();
        }
    }
    if path_exists(&info.log_file_path) {
        return info.log_file_path.clone();
    }
    info.data_dir.clone()
}

/// Maps a recovery dialog choice to the next shell action. Every action except
/// `Quit` loops back to the failure dialog after the side effect completes.
pub fn recovery_action(
    choice: RecoveryChoice,
    info: &RecoveryInfo,
    path_exists: impl Fn(&Path) -> bool,
) -> RecoveryAction {
    match choice {
        RecoveryChoice::Retry => RecoveryAction::Retry,
        RecoveryChoice::CopyDiag => {
            let text = info
                .report_text
                .clone()
                .filter(|text| !text.is_empty())
                .unwrap_or_else(|| info.detail.clone());
            RecoveryAction::CopyDiagnostics(text)
        }
        RecoveryChoice::OpenLog => {
            RecoveryAction::OpenPath(resolve_open_log_target(info, path_exists))
        }
        RecoveryChoice::Quit => RecoveryAction::Quit,
    }
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
