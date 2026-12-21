//! Headless coverage for the live close / background-marker / crash-recovery /
//! auto-launch flows in `actions/daemon.rs`, the code the deleted
//! `shell/lifecycle.rs` twin used to shadow with divergent self-only tests.
//!
//! Hermeticity contract: every flow resolves its home dir from
//! `s.daemon.data_dir()`, so tests attach a never-started `DaemonHandle`
//! pointed at a unique temp dir. Env overrides (`JADEKANINCHEN_HOME`) are
//! process-global and would race parallel tests; `boot_daemon`, the full
//! `recovery_retry` reboot and `recovery_open_log`'s target opening are not
//! headless-safe (real process spawn / real OS open) and stay uncovered.

use super::*;
use crate::i18n::Locale;
use crate::shell::test_support::{cleanup, temp_dir};
use std::path::Path;

fn daemon_at(home: &Path) -> DaemonHandle {
    DaemonHandle::new(DaemonLauncherOptions {
        home_dir: Some(home.to_path_buf()),
        ..DaemonLauncherOptions::default()
    })
}

fn state_at(home: &Path) -> State {
    let mut state = State::new();
    // State::new hydrates the locale from the system; pin it so dictionary
    // text assertions are identical on every machine and in CI.
    state.locale = Locale::En;
    state.daemon = Some(daemon_at(home));
    state
}

fn recovery_view(detail: &str) -> RecoveryView {
    RecoveryView {
        kind: RecoveryKind::DaemonCrashed,
        title: "title".into(),
        message: "message".into(),
        detail: detail.into(),
        log_path: "log".into(),
        crash_path: None,
        report_text: "report".into(),
    }
}

/// Pins the live marker timestamp to `format_iso_utc`'s fixed-width
/// `YYYY-MM-DDTHH:MM:SS.mmmZ` shape: an RFC3339 switch (variable fraction,
/// offsets) or any locale-dependent format fails here. Returns the parsed ms.
fn assert_marker_timestamp(text: &str) -> i64 {
    assert_eq!(
        text.len(),
        24,
        "marker timestamp must keep format_iso_utc's fixed width, got {text:?}"
    );
    for (index, byte) in text.as_bytes().iter().enumerate() {
        let ok = match index {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 => *byte == b':',
            19 => *byte == b'.',
            23 => *byte == b'Z',
            _ => byte.is_ascii_digit(),
        };
        assert!(ok, "unexpected byte at {index} in {text:?}");
    }
    let ms = crate::format::parse_ts_ms(text).expect("marker timestamp parses");
    assert_eq!(
        crate::format::format_iso_utc(ms),
        text,
        "marker content must round-trip through format_iso_utc exactly"
    );
    ms
}

#[test]
fn close_without_marker_defers_and_opens_confirmation() {
    let home = temp_dir("close-ask");
    let mut state = state_at(&home);
    assert_eq!(request_window_close(&mut state), CloseResponse::Defer);
    assert!(state.close_confirm, "first close must ask via the dialog");
    // Reading the decision must not create the consent marker.
    assert!(!background_close_marker_path(&home).exists());
    cleanup(&home);
}

#[test]
fn close_with_marker_hides_without_confirmation() {
    let home = temp_dir("close-marker");
    let marker = background_close_marker_path(&home);
    std::fs::write(&marker, "2026-12-11T12:00:00.000Z\n").expect("write marker");
    let mut state = state_at(&home);
    assert_eq!(request_window_close(&mut state), CloseResponse::Defer);
    assert!(
        !state.close_confirm,
        "stored consent must suppress the dialog (hide-to-tray path)"
    );
    let before = std::fs::read_to_string(&marker).expect("marker readable");
    assert_eq!(request_window_close(&mut state), CloseResponse::Defer);
    assert!(!state.close_confirm);
    // A read path must never rewrite or touch the stored consent.
    assert_eq!(
        std::fs::read_to_string(&marker).expect("marker readable"),
        before
    );
    cleanup(&home);
}

#[test]
fn malformed_or_stale_marker_content_still_counts_as_consent() {
    let home = temp_dir("close-malformed");
    let marker = background_close_marker_path(&home);
    let mut state = state_at(&home);
    // Production only checks existence (`has_background_close_marker`); the
    // content is never parsed and there is no staleness expiry, so garbage,
    // empty and ancient markers all keep suppressing the prompt.
    for content in ["not-a-timestamp\n", "", "1970-01-01T00:00:00.000Z\n"] {
        std::fs::write(&marker, content).expect("write marker");
        state.close_confirm = false;
        assert_eq!(request_window_close(&mut state), CloseResponse::Defer);
        assert!(
            !state.close_confirm,
            "content {content:?} must not resurrect the dialog"
        );
    }
    cleanup(&home);
}

#[test]
fn quitting_close_is_allowed_and_ignores_the_marker() {
    let home = temp_dir("close-quitting");
    let mut state = state_at(&home);
    state.quitting = true;
    assert_eq!(request_window_close(&mut state), CloseResponse::Close);
    assert!(!state.close_confirm);
    assert!(!background_close_marker_path(&home).exists());

    std::fs::write(background_close_marker_path(&home), "x\n").expect("write marker");
    assert_eq!(request_window_close(&mut state), CloseResponse::Close);
    assert!(!state.close_confirm, "quitting must not open the dialog");
    cleanup(&home);
}

#[test]
fn minimize_confirmation_writes_iso_utc_marker_into_daemon_home() {
    let home = temp_dir("marker-write");
    let mut state = state_at(&home);
    state.close_confirm = true;
    let before = now_ms();
    confirm_close_minimize(&mut state);
    let after = now_ms();

    assert!(!state.close_confirm, "dialog dismissed after the choice");
    // The filename is pinned by literal so a constant rename cannot silently
    // relocate the consent file users may already have on disk.
    let marker = home.join("background-close-confirmed");
    assert_eq!(marker, background_close_marker_path(&home));
    let content = std::fs::read_to_string(&marker).expect("marker written");
    let stamp = content
        .strip_suffix('\n')
        .expect("marker ends with a newline");
    let ms = assert_marker_timestamp(stamp);
    assert!(
        (before..=after).contains(&ms),
        "marker timestamp {ms} must be the write time between {before} and {after}"
    );
    // The confirmation writes exactly one file and nothing else into home.
    let entries: Vec<_> = std::fs::read_dir(&home)
        .expect("home readable")
        .map(|entry| entry.expect("entry").path())
        .collect();
    assert_eq!(entries, vec![marker.clone()]);

    // A repeated minimize rewrites valid content instead of failing or appending.
    confirm_close_minimize(&mut state);
    let again = std::fs::read_to_string(&marker).expect("marker readable");
    assert_marker_timestamp(again.strip_suffix('\n').expect("newline"));
    assert!(!state.close_confirm);
    cleanup(&home);
}

#[test]
fn minimize_confirmation_creates_a_missing_home_directory() {
    let root = temp_dir("marker-mkdir");
    let home = root.join("nested").join("home");
    let mut state = state_at(&home);
    state.close_confirm = true;
    confirm_close_minimize(&mut state);
    assert!(home.join("background-close-confirmed").is_file());
    assert!(!state.close_confirm);
    cleanup(&root);
}

#[test]
fn quit_confirmation_never_writes_or_clears_the_marker() {
    let home = temp_dir("quit-choice");
    let mut state = state_at(&home);
    state.close_confirm = true;
    confirm_close_quit(&mut state, &mut Tx::default());
    assert!(!state.close_confirm);
    assert!(state.quitting, "quit choice must mark the app as quitting");
    assert!(
        !background_close_marker_path(&home).exists(),
        "choosing quit must not store background-close consent"
    );

    // Existing consent survives a later quit: production has no clear path,
    // the marker only ever goes away by external deletion.
    let marker = background_close_marker_path(&home);
    std::fs::write(&marker, "2026-12-11T12:00:00.000Z\n").expect("write marker");
    let mut state = state_at(&home);
    state.close_confirm = true;
    confirm_close_quit(&mut state, &mut Tx::default());
    assert_eq!(
        std::fs::read_to_string(&marker).expect("marker readable"),
        "2026-12-11T12:00:00.000Z\n"
    );
    cleanup(&home);
}

#[test]
fn unexpected_exit_builds_recovery_view_and_writes_crash_log() {
    let home = temp_dir("crash-recovery");
    let mut state = state_at(&home);
    state.daemon_phase = DaemonPhase::Running;
    handle_unexpected_exit(
        &mut state,
        ExitInfo {
            pid: Some(4242),
            code: Some(3),
            signal: None,
            stderr_tail: vec!["fatal: boom".into()],
        },
    );

    let view = state.recovery.clone().expect("recovery view shown");
    assert_eq!(view.kind, RecoveryKind::DaemonCrashed);
    assert_eq!(view.title, state.t("recoveryTitleCrash"));
    assert_eq!(view.message, state.t("recoveryMessageCrash"));
    assert_ne!(view.title, "recoveryTitleCrash", "dictionary must resolve");
    assert!(
        view.detail.contains("code=3") && view.detail.contains("signal=null"),
        "detail must interpolate both exit fields, got {:?}",
        view.detail
    );
    assert_eq!(view.log_path, home.join("daemon.log").display().to_string());

    let crash_path = PathBuf::from(view.crash_path.clone().expect("crash path"));
    assert!(crash_path.is_file(), "crash diagnostic must be written");
    assert_eq!(crash_path.parent(), Some(home.join("logs").as_path()));
    let file_name = crash_path
        .file_name()
        .and_then(|name| name.to_str())
        .expect("crash file name");
    assert!(file_name.starts_with("crash-") && file_name.ends_with(".log"));
    assert_eq!(
        std::fs::read_to_string(&crash_path).expect("crash log readable"),
        view.report_text,
        "the copied report must be the file content"
    );
    for expected in [
        "phase: daemon-exit",
        "daemonPid: 4242",
        "fatal: boom",
        "locale: en",
        &format!("appVersion: {}", state.app_version),
    ] {
        assert!(
            view.report_text.contains(expected),
            "report must contain {expected:?}"
        );
    }
    assert_eq!(
        state.api_error.as_deref(),
        Some(state.t("daemonDisconnected").as_str())
    );
    cleanup(&home);
}

#[test]
fn unexpected_exit_is_ignored_while_quitting_or_already_recovering() {
    let home = temp_dir("crash-guard-quitting");
    let mut state = state_at(&home);
    state.quitting = true;
    handle_unexpected_exit(
        &mut state,
        ExitInfo {
            pid: None,
            code: None,
            signal: None,
            stderr_tail: Vec::new(),
        },
    );
    assert!(state.recovery.is_none(), "a planned quit is not a crash");
    assert!(!home.join("logs").exists(), "no crash log while quitting");
    cleanup(&home);

    let home = temp_dir("crash-guard-recovering");
    let mut state = state_at(&home);
    state.recovery = Some(recovery_view("sentinel"));
    handle_unexpected_exit(
        &mut state,
        ExitInfo {
            pid: Some(7),
            code: Some(1),
            signal: None,
            stderr_tail: Vec::new(),
        },
    );
    let view = state.recovery.expect("recovery kept");
    assert_eq!(
        view.detail, "sentinel",
        "the first recovery prompt must win"
    );
    cleanup(&home);
}

#[test]
fn recovery_retry_without_window_handle_only_dismisses_the_view() {
    let home = temp_dir("retry-no-handle");
    let mut state = state_at(&home);
    state.recovery = Some(recovery_view("startup failed"));
    state.daemon_phase = DaemonPhase::Failed;
    state.control_url = "http://127.0.0.1:1".into();
    recovery_retry(&mut state);
    assert!(state.recovery.is_none());
    // Without an app handle the reboot path is unreachable, so the connection
    // state must stay untouched instead of being half-reset.
    assert_eq!(state.daemon_phase, DaemonPhase::Failed);
    assert_eq!(state.control_url, "http://127.0.0.1:1");
    assert!(state.daemon.is_some());
    cleanup(&home);
}

#[test]
fn recovery_quit_clears_the_view_and_marks_quitting() {
    let mut state = State::new();
    state.locale = Locale::En;
    state.recovery = Some(recovery_view("fatal"));
    recovery_quit(&mut state, &mut Tx::default());
    assert!(state.recovery.is_none());
    assert!(state.quitting);
}

#[test]
fn recovery_copy_diag_requests_clipboard_copy_and_confirms_with_toast() {
    let mut state = State::new();
    state.locale = Locale::En;
    state.recovery = Some(recovery_view("detail"));
    let mut tx = Tx::default();
    recovery_copy_diag(&mut state, &mut tx);
    assert!(
        tx.has_pending_copy(),
        "report text must be queued for clipboard"
    );
    assert_eq!(state.toasts.len(), 1);
    assert_eq!(state.toasts[0].message, state.t("copied"));
    assert_eq!(state.toasts[0].tone, ToastTone::Info);
    assert!(state.toasts[0].action.is_none());

    let mut state = State::new();
    state.locale = Locale::En;
    let mut tx = Tx::default();
    recovery_copy_diag(&mut state, &mut tx);
    assert!(
        !tx.has_pending_copy(),
        "nothing to copy without a recovery view"
    );
    assert!(state.toasts.is_empty());
}

#[test]
fn recovery_open_log_without_view_is_a_noop() {
    // The success path calls rune::open_path, a real OS open that must never
    // run from tests; only the guard branch is headless-safe.
    let mut state = State::new();
    state.locale = Locale::En;
    recovery_open_log(&mut state);
    assert!(state.toasts.is_empty());
    assert!(state.recovery.is_none());
}

#[test]
fn auto_launch_status_follows_platform_support() {
    let mut state = State::new();
    state.locale = Locale::En;
    state.settings.auto_launch = true;
    refresh_auto_launch_status(&mut state);
    let supported = crate::shell::is_auto_launch_supported();
    assert_eq!(state.settings.auto_launch_supported, supported);
    if supported {
        // No app handle means the async login-item probe never starts, so the
        // persisted-looking canary must survive untouched.
        assert!(state.settings.auto_launch);
    } else {
        assert!(
            !state.settings.auto_launch,
            "unsupported platforms force it off"
        );
    }
}

#[test]
fn set_auto_launch_without_handle_resets_busy_and_clears_notices() {
    let mut state = State::new();
    state.locale = Locale::En;
    state.settings.auto_launch_notice = "stale notice".into();
    state.settings.desktop_error = "stale error".into();
    set_auto_launch(&mut state, true);
    assert!(
        !state.settings.auto_launch_busy,
        "busy must not stick without a handle"
    );
    assert!(state.settings.auto_launch_notice.is_empty());
    assert!(state.settings.desktop_error.is_empty());
    assert!(
        !state.settings.auto_launch,
        "the toggle only flips when the login-item call reports back"
    );
}

#[test]
fn session_end_shutdown_flags_stop_but_keeps_the_daemon_handle() {
    let home = temp_dir("shutdown-sync");
    let mut state = state_at(&home);
    assert!(
        !rune::session_ending(),
        "tests never run during an OS session end"
    );
    shutdown_daemon_sync(&mut state);
    assert!(state.quitting);
    assert!(state.poll_shared.stop.load(Ordering::Relaxed));
    // The synchronous tree kill is session-end-only; normal quits must leave
    // the handle for the bounded on_quit_cleanup hook.
    assert!(state.daemon.is_some());
    cleanup(&home);
}

#[test]
fn quit_cleanup_takes_the_daemon_and_finishes() {
    let home = temp_dir("shutdown-cleanup");
    let mut state = state_at(&home);
    shutdown_daemon_cleanup(&mut state, QuitCleanup { inner: None });
    assert!(state.quitting);
    assert!(state.poll_shared.stop.load(Ordering::Relaxed));
    assert!(
        state.daemon.is_none(),
        "cleanup must take the handle so no daemon outlives the shell"
    );
    cleanup(&home);
}
