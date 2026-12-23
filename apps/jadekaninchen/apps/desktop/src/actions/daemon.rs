//! Daemon boot, quit cleanup, close-to-tray and crash recovery flows.

use super::*;
use crate::forms::LogLevel;
use crate::shell::{
    background_close_marker_path, check_for_updates, resolve_home_dir, resolve_runtime_assets,
    write_crash_diagnostic_log, CrashDiagnosticInput, CrashPhase, DaemonHandle,
    DaemonLauncherOptions, ExitInfo, LauncherError, DEFAULT_STARTUP_TIMEOUT,
};
use crate::state::*;
use rune::{CloseResponse, QuitCleanup};
use std::path::PathBuf;
use std::sync::atomic::Ordering;

fn platform_string() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

fn detected_locale_code() -> String {
    crate::prefs::get(PREF_LOCALE)
        .and_then(|code| crate::i18n::Locale::from_code(&code))
        .unwrap_or_else(|| {
            crate::i18n::resolve_locale(None, &crate::i18n::detect_system_locales())
        })
        .code()
        .to_string()
}

fn crash_input(s: &State, phase: CrashPhase, detail: impl Into<String>) -> CrashDiagnosticInput {
    let home = s
        .daemon
        .as_ref()
        .map(|d| d.data_dir())
        .unwrap_or_else(|| resolve_home_dir(None));
    CrashDiagnosticInput {
        home_dir: home,
        app_version: s.app_version.clone(),
        platform: Some(platform_string()),
        locale: Some(s.locale.code().to_string()),
        shell_pid: Some(std::process::id()),
        daemon_pid: s.daemon.as_ref().and_then(|d| d.owned_pid()),
        phase,
        detail: detail.into(),
        stderr_tail: s
            .daemon
            .as_ref()
            .map(|d| d.stderr_tail())
            .unwrap_or_default(),
    }
}

pub fn boot_daemon(handle: rune::AppHandle<State>) {
    if rune::is_headless() {
        handle.update(|s, _| {
            s.daemon_phase = DaemonPhase::Running;
        });
        return;
    }
    let executable = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("jadekaninchen"));
    let assets = resolve_runtime_assets(&executable);
    let home = resolve_home_dir(None);
    let port = std::env::var("JK_CONTROL_PORT")
        .ok()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .unwrap_or(0);
    let options = DaemonLauncherOptions {
        host: "127.0.0.1".into(),
        port,
        home_dir: Some(home),
        daemon_cli_path: Some(assets.daemon_cli_path),
        ws_proto_path: assets.ws_proto_path,
        node_exec_path: Some(assets.node_exec_path),
        expected_version: Some(env!("CARGO_PKG_VERSION").to_string()),
        startup_timeout: DEFAULT_STARTUP_TIMEOUT,
        on_unexpected_exit: None,
    };
    let daemon = DaemonHandle::new(options);
    let daemon_ui = daemon.clone();
    handle.update(move |s, _| {
        s.daemon = Some(daemon_ui);
        s.daemon_phase = DaemonPhase::Starting;
        s.recovery = None;
        s.api_error = None;
    });
    let boot_handle = handle.clone();
    spawn("daemon boot", move || match daemon.ensure_running() {
        Ok(started) => {
            let client = started.client.clone();
            let url = started.control_url.clone();
            let token = started.control_token.clone();
            let version = started.daemon_version.clone();
            let pid = started.pid;
            let daemon_for_ui = daemon.clone();
            let update_handle = boot_handle.clone();
            boot_handle.update(move |s, tx| {
                s.control_url = url;
                s.control_token = token;
                s.daemon_phase = DaemonPhase::Running;
                s.api_error = None;
                s.app_version = version.clone();
                if let Some(existing) = &mut s.runtime_info {
                    existing.pid = pid.unwrap_or(existing.pid);
                    existing.version = version.clone();
                }
                s.apply_account_data_defaults();
                start_poller(
                    update_handle.clone(),
                    client.clone(),
                    s.poll_shared.clone(),
                    daemon_for_ui.clone(),
                );
                refresh_all_with(s, Some(client));
                tx.instant();
            });
        }
        Err(err) => {
            let phase = err.phase();
            let detail = err.to_string();
            let stderr_tail = err.stderr_tail().to_vec();
            let home = resolve_home_dir(None);
            let locale = detected_locale_code();
            let diag = write_crash_diagnostic_log(&CrashDiagnosticInput {
                home_dir: home.clone(),
                app_version: env!("CARGO_PKG_VERSION").to_string(),
                platform: Some(platform_string()),
                locale: Some(locale),
                shell_pid: Some(std::process::id()),
                daemon_pid: daemon.owned_pid(),
                phase,
                detail: detail.clone(),
                stderr_tail,
            });
            let log_path = home.join("daemon.log");
            daemon.stop_if_owned();
            boot_handle.update(move |s, _| {
                s.daemon_phase = DaemonPhase::Failed;
                s.recovery = Some(RecoveryView {
                    kind: RecoveryKind::Startup,
                    title: s.t("recoveryTitleStartup"),
                    message: s.t("recoveryMessageStartup"),
                    detail: detail.clone(),
                    log_path: log_path.display().to_string(),
                    crash_path: Some(diag.file_path.display().to_string()),
                    report_text: diag.report_text.clone(),
                });
            });
        }
    });
}

pub fn request_window_close(s: &mut State) -> CloseResponse {
    if s.quitting {
        return CloseResponse::Close;
    }
    let home = s
        .daemon
        .as_ref()
        .map(|d| d.data_dir())
        .unwrap_or_else(|| resolve_home_dir(None));
    if crate::shell::has_background_close_marker(&home) {
        if let Some(handle) = &s.app_handle {
            handle.hide();
        }
        return CloseResponse::Defer;
    }
    s.close_confirm = true;
    CloseResponse::Defer
}

pub fn confirm_close_minimize(s: &mut State) {
    let home = s
        .daemon
        .as_ref()
        .map(|d| d.data_dir())
        .unwrap_or_else(|| resolve_home_dir(None));
    let marker = background_close_marker_path(&home);
    if let Some(parent) = marker.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&marker, format!("{}\n", crate::format::format_iso_utc(now_ms())));
    s.close_confirm = false;
    if let Some(handle) = &s.app_handle {
        handle.hide();
    }
}

pub fn confirm_close_quit(s: &mut State, tx: &mut Tx) {
    s.close_confirm = false;
    s.quitting = true;
    tx.quit();
}

pub fn shutdown_daemon_cleanup(s: &mut State, cleanup: QuitCleanup) {
    s.quitting = true;
    s.poll_shared.stop.store(true, Ordering::Relaxed);
    // Bounded graceful stop (1s request + 3s exit wait + tree kill) stays below the
    // quit cleanup deadline and guarantees no daemon/ACP child survives process exit.
    if let Some(daemon) = s.daemon.take() {
        daemon.stop_if_owned();
    }
    cleanup.finish();
}

pub fn shutdown_daemon_sync(s: &mut State) {
    s.quitting = true;
    s.poll_shared.stop.store(true, Ordering::Relaxed);
    // Normal quits run the bounded on_quit_cleanup hook for graceful shutdown; an OS
    // session end skips that hook, so only then kill the tree synchronously.
    if rune::session_ending() {
        if let Some(daemon) = s.daemon.take() {
            daemon.stop_if_owned_sync();
        }
    }
}

pub fn handle_unexpected_exit(s: &mut State, info: ExitInfo) {
    if s.quitting || s.recovery.is_some() {
        return;
    }
    let code = info
        .code
        .map(|c| c.to_string())
        .unwrap_or_else(|| "null".into());
    let signal = info
        .signal
        .map(|c| c.to_string())
        .unwrap_or_else(|| "null".into());
    let detail = s.tf(
        "recoveryDetailCrash",
        &[("code", &code), ("signal", &signal)],
    );
    let mut input = crash_input(s, CrashPhase::DaemonExit, detail.clone());
    input.daemon_pid = info.pid;
    input.stderr_tail = info.stderr_tail.clone();
    let diag = write_crash_diagnostic_log(&input);
    let log_path = s
        .daemon
        .as_ref()
        .map(|d| d.log_file_path())
        .unwrap_or_else(|| resolve_home_dir(None).join("daemon.log"));
    s.recovery = Some(RecoveryView {
        kind: RecoveryKind::DaemonCrashed,
        title: s.t("recoveryTitleCrash"),
        message: s.t("recoveryMessageCrash"),
        detail,
        log_path: log_path.display().to_string(),
        crash_path: Some(diag.file_path.display().to_string()),
        report_text: diag.report_text,
    });
    s.api_error = Some(s.t("daemonDisconnected"));
}

pub fn recovery_retry(s: &mut State) {
    s.recovery = None;
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    if let Some(old) = s.daemon.take() {
        spawn("daemon stop before retry", move || {
            old.stop_if_owned();
        });
    }
    s.control_url.clear();
    s.control_token.clear();
    s.status = None;
    s.daemon_phase = DaemonPhase::Starting;
    s.api_error = None;
    boot_daemon(handle);
}

pub fn recovery_copy_diag(s: &mut State, tx: &mut Tx) {
    if let Some(recovery) = &s.recovery {
        tx.copy(recovery.report_text.clone());
        let message = s.t("copied");
        toast_info(s, message);
    }
}

pub fn recovery_open_log(s: &mut State) {
    let Some(recovery) = s.recovery.clone() else {
        return;
    };
    let target = recovery
        .crash_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.exists())
        .or_else(|| {
            let p = PathBuf::from(&recovery.log_path);
            p.exists().then_some(p)
        })
        .unwrap_or_else(|| {
            s.daemon
                .as_ref()
                .map(|d| d.data_dir())
                .unwrap_or_else(|| resolve_home_dir(None))
        });
    if let Err(err) = rune::open_path(&target) {
        let message = format!("{err}");
        toast_error(s, message);
    }
}

pub fn recovery_quit(s: &mut State, tx: &mut Tx) {
    s.recovery = None;
    s.quitting = true;
    tx.quit();
}

pub fn refresh_auto_launch_status(s: &mut State) {
    if !crate::shell::is_auto_launch_supported() {
        s.settings.auto_launch_supported = false;
        s.settings.auto_launch = false;
        return;
    }
    s.settings.auto_launch_supported = true;
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    spawn("login item status", move || {
        let status = rune::login_item_status();
        handle.update(move |s, _| {
            s.settings.auto_launch_supported = status.is_supported();
            if status.is_supported() {
                s.settings.auto_launch = status.is_enabled();
            }
        });
    });
}

pub fn set_auto_launch(s: &mut State, enabled: bool) {
    s.settings.auto_launch_busy = true;
    s.settings.auto_launch_notice.clear();
    s.settings.desktop_error.clear();
    let Some(handle) = s.app_handle.clone() else {
        s.settings.auto_launch_busy = false;
        return;
    };
    spawn("login item set", move || {
        let result = rune::set_login_item(enabled);
        handle.update(move |s, _| {
            s.settings.auto_launch_busy = false;
            match result {
                Ok(status) => {
                    s.settings.auto_launch = status.is_enabled();
                    s.settings.auto_launch_notice = s.t("autoLaunchSaved");
                }
                Err(err) => {
                    s.settings.auto_launch = !enabled;
                    s.settings.desktop_error = format!("{err}");
                }
            }
        });
    });
}

pub fn check_updates_now(s: &mut State) {
    if s.settings.checking_update {
        return;
    }
    s.settings.checking_update = true;
    s.settings.update_result = None;
    let version = s.app_version.clone();
    let Some(handle) = s.app_handle.clone() else {
        s.settings.checking_update = false;
        return;
    };
    spawn("update check", move || {
        let result = check_for_updates(&version, None).to_model();
        handle.update(move |s, _| {
            s.settings.checking_update = false;
            s.settings.update_result = Some(result);
        });
    });
}

pub fn launcher_error_phase(err: &LauncherError) -> CrashPhase {
    err.phase()
}

pub fn open_external_url(s: &mut State, tx: &mut Tx, raw: &str) {
    let trimmed = raw.trim();
    if !crate::logic::is_https_url(trimmed) {
        let message = s.tf("refusedNonHttpsUrl", &[("url", trimmed)]);
        toast_error(s, message);
        return;
    }
    if let Err(err) = tx.open_url(trimmed) {
        let message = format!("{err}");
        toast_error(s, message);
    }
}

pub fn apply_log_level_preset(s: &mut State) {
    let preset_seq = s.logs_form.preset_seq;
    if preset_seq == 0 {
        return;
    }
    s.logs_form.level = LogLevel::Error;
    s.logs_form.limit = 80;
}
