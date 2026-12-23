//! Pure desktop lifecycle helpers.
//!
//! Native dialogs and login item calls stay in the Rune app; this module
//! holds the decision logic so it can be tested headless.

use std::path::{Path, PathBuf};

pub const BACKGROUND_CLOSE_MARKER_FILE: &str = "background-close-confirmed";

pub fn background_close_marker_path(home_dir: &Path) -> PathBuf {
    home_dir.join(BACKGROUND_CLOSE_MARKER_FILE)
}

pub fn has_background_close_marker(home_dir: &Path) -> bool {
    background_close_marker_path(home_dir).exists()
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

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
