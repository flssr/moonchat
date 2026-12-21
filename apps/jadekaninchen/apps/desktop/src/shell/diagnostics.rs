//! Crash diagnostic log writer.
//!
//! Writes are best-effort: the report text is always returned so the app can
//! still show or copy diagnostics when the disk write fails.

use std::fmt;
use std::path::PathBuf;
use time::OffsetDateTime;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrashPhase {
    DaemonStart,
    VersionLockstep,
    DaemonExit,
    MainFatal,
}

impl CrashPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            CrashPhase::DaemonStart => "daemon-start",
            CrashPhase::VersionLockstep => "version-lockstep",
            CrashPhase::DaemonExit => "daemon-exit",
            CrashPhase::MainFatal => "main-fatal",
        }
    }
}

impl fmt::Display for CrashPhase {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Clone, Debug)]
pub struct CrashDiagnosticInput {
    pub home_dir: PathBuf,
    pub app_version: String,
    pub platform: Option<String>,
    pub locale: Option<String>,
    pub shell_pid: Option<u32>,
    pub daemon_pid: Option<u32>,
    pub phase: CrashPhase,
    pub detail: String,
    pub stderr_tail: Vec<String>,
}

impl CrashDiagnosticInput {
    pub fn new(
        home_dir: impl Into<PathBuf>,
        app_version: impl Into<String>,
        phase: CrashPhase,
        detail: impl Into<String>,
    ) -> Self {
        Self {
            home_dir: home_dir.into(),
            app_version: app_version.into(),
            platform: None,
            locale: None,
            shell_pid: None,
            daemon_pid: None,
            phase,
            detail: detail.into(),
            stderr_tail: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CrashDiagnosticResult {
    pub file_path: PathBuf,
    pub report_text: String,
}

pub fn format_crash_diagnostic_report(
    input: &CrashDiagnosticInput,
    now: OffsetDateTime,
) -> String {
    let platform = input
        .platform
        .clone()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(default_platform);
    let locale = input
        .locale
        .clone()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(default_locale);
    let shell_pid = input.shell_pid.unwrap_or_else(std::process::id);
    let daemon_pid = input
        .daemon_pid
        .map(|pid| pid.to_string())
        .unwrap_or_else(|| "none".to_string());
    let detail = input.detail.trim();
    let detail = if detail.is_empty() { "(empty)" } else { detail };

    let mut lines = vec![
        "=== Jadekaninchen Crash Diagnostic ===".to_string(),
        format!("timestamp: {}", format_timestamp_utc(now)),
        format!("appVersion: {}", input.app_version),
        "runtime: rune".to_string(),
        format!("platform: {platform}"),
        format!("locale: {locale}"),
        format!("shellPid: {shell_pid}"),
        format!("daemonPid: {daemon_pid}"),
        format!("phase: {}", input.phase.as_str()),
        String::new(),
        "--- Detail ---".to_string(),
        detail.to_string(),
    ];
    if !input.stderr_tail.is_empty() {
        lines.push(String::new());
        lines.push("--- Daemon stderr tail ---".to_string());
        lines.extend(input.stderr_tail.iter().cloned());
    }
    let mut report = lines.join("\n");
    report.push('\n');
    report
}

pub fn write_crash_diagnostic_log(input: &CrashDiagnosticInput) -> CrashDiagnosticResult {
    write_crash_diagnostic_log_at(input, OffsetDateTime::now_utc())
}

pub fn write_crash_diagnostic_log_at(
    input: &CrashDiagnosticInput,
    now: OffsetDateTime,
) -> CrashDiagnosticResult {
    let report_text = format_crash_diagnostic_report(input, now);
    let logs_dir = input.home_dir.join("logs");
    let file_path = logs_dir.join(format!("crash-{}.log", format_crash_stamp(now)));
    if std::fs::create_dir_all(&logs_dir).is_ok() {
        let _ = std::fs::write(&file_path, report_text.as_bytes());
    }
    CrashDiagnosticResult {
        file_path,
        report_text,
    }
}

fn default_platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn default_locale() -> String {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = std::env::var(key) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    "unknown".to_string()
}

fn format_timestamp_utc(now: OffsetDateTime) -> String {
    let utc = now.to_offset(time::UtcOffset::UTC);
    let millis = utc.nanosecond() / 1_000_000;
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        utc.year(),
        u8::from(utc.month()),
        utc.day(),
        utc.hour(),
        utc.minute(),
        utc.second(),
        millis
    )
}

fn format_crash_stamp(now: OffsetDateTime) -> String {
    format_timestamp_utc(now)
        .replace(':', "-")
        .replace('.', "-")
}

#[cfg(test)]
#[path = "diagnostics_tests.rs"]
mod tests;
