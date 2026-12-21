use super::*;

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
