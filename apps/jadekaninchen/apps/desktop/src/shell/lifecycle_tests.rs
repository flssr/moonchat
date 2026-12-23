use super::*;
use crate::shell::test_support::{cleanup, temp_dir};

#[test]
fn auto_launch_support_matches_desktop_platforms() {
    assert!(is_auto_launch_supported_for_platform("windows"));
    assert!(is_auto_launch_supported_for_platform("win32"));
    assert!(is_auto_launch_supported_for_platform("macos"));
    assert!(is_auto_launch_supported_for_platform("darwin"));
    assert!(!is_auto_launch_supported_for_platform("linux"));
    assert!(!is_auto_launch_supported_for_platform("android"));
    let expected = matches!(std::env::consts::OS, "windows" | "macos");
    assert_eq!(is_auto_launch_supported(), expected);
}

#[test]
fn auto_launch_support_normalizes_case_and_whitespace() {
    assert!(is_auto_launch_supported_for_platform(" Windows "));
    assert!(is_auto_launch_supported_for_platform("MACOS"));
    assert!(is_auto_launch_supported_for_platform("Darwin"));
    assert!(!is_auto_launch_supported_for_platform(""));
    assert!(!is_auto_launch_supported_for_platform("  "));
    assert!(!is_auto_launch_supported_for_platform("windows linux"));
}

#[test]
fn background_close_marker_file_name_is_pinned() {
    // Users may already carry this file in their home dir; renaming the
    // constant would silently discard their stored close-to-tray consent.
    assert_eq!(BACKGROUND_CLOSE_MARKER_FILE, "background-close-confirmed");
    let home = Path::new("jk-home");
    let marker = background_close_marker_path(home);
    assert_eq!(marker.parent(), Some(home));
    assert_eq!(
        marker.file_name().and_then(|name| name.to_str()),
        Some(BACKGROUND_CLOSE_MARKER_FILE)
    );
}

#[test]
fn marker_presence_follows_the_file_not_its_content() {
    let home = temp_dir("marker-presence");
    assert!(!has_background_close_marker(&home));
    let marker = background_close_marker_path(&home);
    std::fs::write(&marker, "not a timestamp\n").expect("write marker");
    assert!(has_background_close_marker(&home));
    std::fs::write(&marker, "").expect("empty marker");
    assert!(
        has_background_close_marker(&home),
        "existence-only check: content is never parsed and never expires"
    );
    std::fs::remove_file(&marker).expect("remove marker");
    assert!(
        !has_background_close_marker(&home),
        "external deletion is the only clear path production offers"
    );
    cleanup(&home);
}
