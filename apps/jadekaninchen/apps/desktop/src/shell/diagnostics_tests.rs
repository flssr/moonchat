use super::*;
use crate::shell::test_support::{cleanup, temp_dir};
use time::OffsetDateTime;

fn fixed_time() -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp(1_700_000_000).expect("timestamp")
}

#[test]
fn formats_report_with_all_fields_and_stderr_tail() {
    let mut input = CrashDiagnosticInput::new(
        "ignored-home",
        "0.1.0",
        CrashPhase::DaemonExit,
        "  daemon exited with code=1  ",
    );
    input.platform = Some("windows-x86_64".into());
    input.locale = Some("zh-CN".into());
    input.shell_pid = Some(111);
    input.daemon_pid = Some(222);
    input.stderr_tail = vec!["line one".into(), "line two".into()];

    let report = format_crash_diagnostic_report(&input, fixed_time());
    assert!(report.starts_with("=== Jadekaninchen Crash Diagnostic ===\n"));
    assert!(report.contains("timestamp: 2023-11-14T22:13:20.000Z"));
    assert!(report.contains("appVersion: 0.1.0"));
    assert!(report.contains("runtime: rune"));
    assert!(report.contains("platform: windows-x86_64"));
    assert!(report.contains("locale: zh-CN"));
    assert!(report.contains("shellPid: 111"));
    assert!(report.contains("daemonPid: 222"));
    assert!(report.contains("phase: daemon-exit"));
    assert!(report.contains("--- Detail ---\ndaemon exited with code=1\n"));
    assert!(report.contains("--- Daemon stderr tail ---\nline one\nline two\n"));
    assert!(report.ends_with('\n'));
}

#[test]
fn uses_fallbacks_for_missing_fields_and_empty_detail() {
    let mut input = CrashDiagnosticInput::new("home", "1.2.3", CrashPhase::MainFatal, "   ");
    input.locale = Some("  ".into());
    input.platform = None;
    input.shell_pid = Some(7);
    let report = format_crash_diagnostic_report(&input, fixed_time());
    assert!(report.contains("platform: "));
    assert!(report.contains(std::env::consts::OS));
    assert!(report.contains(std::env::consts::ARCH));
    assert!(report.contains("locale: "));
    assert!(!report.contains("locale: \n"));
    assert!(report.contains("daemonPid: none"));
    assert!(report.contains("phase: main-fatal"));
    assert!(report.contains("--- Detail ---\n(empty)\n"));
    assert!(!report.contains("--- Daemon stderr tail ---"));
}

#[test]
fn crash_phase_strings_match_contract() {
    assert_eq!(CrashPhase::DaemonStart.as_str(), "daemon-start");
    assert_eq!(CrashPhase::VersionLockstep.as_str(), "version-lockstep");
    assert_eq!(CrashPhase::DaemonExit.as_str(), "daemon-exit");
    assert_eq!(CrashPhase::MainFatal.as_str(), "main-fatal");
    assert_eq!(CrashPhase::MainFatal.to_string(), "main-fatal");
}

#[test]
fn writes_crash_file_under_logs_directory() {
    let home = temp_dir("crash");
    let mut input = CrashDiagnosticInput::new(
        &home,
        "0.1.0",
        CrashPhase::VersionLockstep,
        "shell (0.1.0) != daemon (0.0.9)",
    );
    input.locale = Some("en-US".into());
    input.platform = Some("linux-x86_64".into());
    input.shell_pid = Some(10);
    input.daemon_pid = Some(20);

    let result = write_crash_diagnostic_log_at(&input, fixed_time());
    let expected_path = home
        .join("logs")
        .join("crash-2023-11-14T22-13-20-000Z.log");
    assert_eq!(result.file_path, expected_path);
    assert!(result.file_path.is_file());
    let written = std::fs::read_to_string(&result.file_path).expect("crash log readable");
    assert_eq!(written, result.report_text);
    assert!(result.report_text.contains("phase: version-lockstep"));
    assert!(result
        .report_text
        .contains("shell (0.1.0) != daemon (0.0.9)"));
    cleanup(&home);
}

#[test]
fn write_failure_still_returns_report_text() {
    let home = temp_dir("crash-fail");
    let blocker = home.join("logs");
    std::fs::write(&blocker, b"not a directory").expect("blocker file");
    let input = CrashDiagnosticInput::new(&home, "0.1.0", CrashPhase::DaemonStart, "boom");
    let result = write_crash_diagnostic_log_at(&input, fixed_time());
    assert!(result.file_path.starts_with(&blocker));
    assert!(!result.file_path.is_file());
    assert!(result.report_text.contains("boom"));
    cleanup(&home);
}
