use super::*;
use crate::shell::test_support::{cleanup, temp_dir};
use std::cell::Cell;

#[test]
fn first_minimize_prompts_once_and_honors_marker_later() {
    let home = temp_dir("close-flow");
    let prompts = Cell::new(0);
    let hides = Cell::new(0);
    let quits = Cell::new(0);

    let first = handle_window_close_to_tray(
        false,
        &home,
        || {
            prompts.set(prompts.get() + 1);
            ClosePromptChoice::Minimize
        },
        || hides.set(hides.get() + 1),
        || quits.set(quits.get() + 1),
    );
    assert_eq!(first, CloseOutcome::Hidden);
    assert_eq!(prompts.get(), 1);
    assert_eq!(hides.get(), 1);
    assert_eq!(quits.get(), 0);
    let marker = background_close_marker_path(&home);
    assert!(marker.exists());
    let content = std::fs::read_to_string(&marker).expect("marker readable");
    assert!(content.ends_with('\n'));
    assert!(!content.trim().is_empty());

    let second = handle_window_close_to_tray(
        false,
        &home,
        || {
            prompts.set(prompts.get() + 1);
            ClosePromptChoice::Quit
        },
        || hides.set(hides.get() + 1),
        || quits.set(quits.get() + 1),
    );
    assert_eq!(second, CloseOutcome::Hidden);
    assert_eq!(prompts.get(), 1);
    assert_eq!(hides.get(), 2);
    assert_eq!(quits.get(), 0);
    cleanup(&home);
}

#[test]
fn quit_choice_does_not_write_marker() {
    let home = temp_dir("close-quit");
    let hides = Cell::new(0);
    let quits = Cell::new(0);
    let outcome = handle_window_close_to_tray(
        false,
        &home,
        || ClosePromptChoice::Quit,
        || hides.set(hides.get() + 1),
        || quits.set(quits.get() + 1),
    );
    assert_eq!(outcome, CloseOutcome::Quit);
    assert_eq!(hides.get(), 0);
    assert_eq!(quits.get(), 1);
    assert!(!background_close_marker_path(&home).exists());
    cleanup(&home);
}

#[test]
fn quitting_app_allows_close_without_prompt_or_hide() {
    let home = temp_dir("close-quitting");
    let prompts = Cell::new(0);
    let hides = Cell::new(0);
    let quits = Cell::new(0);
    let outcome = handle_window_close_to_tray(
        true,
        &home,
        || {
            prompts.set(prompts.get() + 1);
            ClosePromptChoice::Minimize
        },
        || hides.set(hides.get() + 1),
        || quits.set(quits.get() + 1),
    );
    assert_eq!(outcome, CloseOutcome::AllowClose);
    assert_eq!(prompts.get(), 0);
    assert_eq!(hides.get(), 0);
    assert_eq!(quits.get(), 0);
    assert!(!background_close_marker_path(&home).exists());
    cleanup(&home);
}

#[test]
fn app_id_and_single_instance_decisions_are_stable() {
    assert_eq!(APP_ID, "com.mondchat.jadekaninchen");
    assert_eq!(BACKGROUND_CLOSE_MARKER_FILE, "background-close-confirmed");
    let primary = decide_single_instance(true);
    assert_eq!(primary, SingleInstanceDecision::Primary);
    assert!(primary.is_primary());
    let secondary = decide_single_instance(false);
    assert_eq!(secondary, SingleInstanceDecision::Secondary);
    assert!(!secondary.is_primary());
}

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
fn recovery_choice_button_order_and_actions() {
    assert_eq!(
        RecoveryChoice::from_button_index(0),
        RecoveryChoice::Retry
    );
    assert_eq!(
        RecoveryChoice::from_button_index(1),
        RecoveryChoice::CopyDiag
    );
    assert_eq!(
        RecoveryChoice::from_button_index(2),
        RecoveryChoice::OpenLog
    );
    assert_eq!(RecoveryChoice::from_button_index(3), RecoveryChoice::Quit);
    assert_eq!(RecoveryChoice::from_button_index(99), RecoveryChoice::Quit);
    assert_eq!(RecoveryChoice::ALL.len(), 4);

    let mut info = RecoveryInfo::new("startup failed", "/tmp/daemon.log", "/tmp/home");
    info.crash_log_path = Some("/tmp/home/logs/crash-1.log".into());
    info.report_text = Some("diagnostic report".into());

    assert_eq!(
        recovery_action(RecoveryChoice::Retry, &info, |_| false),
        RecoveryAction::Retry
    );
    assert_eq!(
        recovery_action(RecoveryChoice::CopyDiag, &info, |_| false),
        RecoveryAction::CopyDiagnostics("diagnostic report".into())
    );
    assert_eq!(
        recovery_action(RecoveryChoice::OpenLog, &info, |_| true),
        RecoveryAction::OpenPath(PathBuf::from("/tmp/home/logs/crash-1.log"))
    );
    assert_eq!(
        recovery_action(RecoveryChoice::OpenLog, &info, |path| path == Path::new("/tmp/daemon.log")),
        RecoveryAction::OpenPath(PathBuf::from("/tmp/daemon.log"))
    );
    assert_eq!(
        recovery_action(RecoveryChoice::OpenLog, &info, |_| false),
        RecoveryAction::OpenPath(PathBuf::from("/tmp/home"))
    );
    assert_eq!(
        recovery_action(RecoveryChoice::Quit, &info, |_| true),
        RecoveryAction::Quit
    );
}

#[test]
fn copy_diag_falls_back_to_detail_when_report_missing() {
    let info = RecoveryInfo::new("detail text", "/tmp/daemon.log", "/tmp/home");
    assert_eq!(
        recovery_action(RecoveryChoice::CopyDiag, &info, |_| false),
        RecoveryAction::CopyDiagnostics("detail text".into())
    );
    let mut empty = info.clone();
    empty.report_text = Some(String::new());
    assert_eq!(
        recovery_action(RecoveryChoice::CopyDiag, &empty, |_| false),
        RecoveryAction::CopyDiagnostics("detail text".into())
    );
}
