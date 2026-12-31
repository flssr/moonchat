//! Desktop in-app updater actions: channel switching, manifest checks, verified
//! download with progress/cancel/retry, rollback recovery, and daemon-safe restart.

use super::*;
use crate::forms::{UpdateInstallStage, UpdateProgressState};
use crate::shell::{
    can_apply_in_place, check_for_updates_on_channel, cleanup_stale_update_artifacts,
    download_and_verify_artifact, resolve_home_dir, select_update_artifact, spawn_apply_helper,
    stage_apply_script, updater_staging_dir, DownloadPhase, UpdateApplyError, UpdateChannel,
};
use crate::state::{State, PREF_UPDATE_CHANNEL};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub fn set_update_channel(s: &mut State, raw_channel: &str) {
    if s.settings.checking_update || s.settings.update_progress.is_busy() {
        return;
    }
    let channel = UpdateChannel::from_code(Some(raw_channel));
    if s.settings.update_channel == channel.as_str() {
        return;
    }
    s.settings.update_channel = channel.as_str().to_string();
    crate::prefs::set(PREF_UPDATE_CHANNEL, channel.as_str());
    s.settings.update_result = None;
    s.settings.update_progress = UpdateProgressState::default();
}

pub fn check_updates_now(s: &mut State) {
    if s.settings.checking_update || s.settings.update_progress.is_busy() {
        return;
    }
    s.settings.checking_update = true;
    s.settings.update_result = None;
    s.settings.update_progress = UpdateProgressState::default();
    s.settings.update_error_details_open = false;
    let version = s.app_version.clone();
    let channel = UpdateChannel::from_code(Some(&s.settings.update_channel));
    let Some(handle) = s.app_handle.clone() else {
        s.settings.checking_update = false;
        return;
    };
    spawn("update check", move || {
        let result = check_for_updates_on_channel(&version, channel).to_model();
        handle.update(move |s, _| {
            s.settings.checking_update = false;
            s.settings.update_result = Some(result);
        });
    });
}

pub fn start_in_app_update(s: &mut State) {
    if s.settings.checking_update || s.settings.update_progress.is_busy() {
        return;
    }
    let Some(check_result) = s.settings.update_result.clone() else {
        return;
    };
    if check_result.status != "available" {
        return;
    }
    let Some(handle) = s.app_handle.clone() else {
        return;
    };

    let current_exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("jadekaninchen"));
    let Some(app_dir) = current_exe.parent().map(PathBuf::from) else {
        let message = s.t("updateErrApplyFailed");
        set_update_failed(
            s,
            message,
            Some("Cannot determine installation directory for in-place update".into()),
        );
        return;
    };
    if !can_apply_in_place(&current_exe) {
        let message = s.t("updateInPlaceUnsupported");
        set_update_failed(s, message, None);
        return;
    }
    let target = match select_update_artifact(&check_result, &app_dir) {
        Ok(target) => target,
        Err(err) => {
            let message = format_apply_error(s, &err);
            let raw = Some(err.to_string());
            set_update_failed(s, message, raw);
            return;
        }
    };

    let home_dir = s
        .daemon
        .as_ref()
        .map(|d| d.data_dir())
        .unwrap_or_else(|| resolve_home_dir(None));
    let staging_dir = updater_staging_dir(&home_dir);
    let user_agent = format!("Jadekaninchen/{}", s.app_version);
    let cancel_flag = Arc::new(AtomicBool::new(false));

    s.settings.update_error_details_open = false;
    s.settings.update_progress = UpdateProgressState {
        stage: UpdateInstallStage::Downloading,
        received_bytes: 0,
        total_bytes: target.size,
        error_message: None,
        error_raw: None,
        can_cancel: true,
        can_retry: false,
        cancel_flag: Some(Arc::clone(&cancel_flag)),
    };

    let worker_handle = handle.clone();
    spawn("in-app update", move || {
        let progress_handle = worker_handle.clone();
        let downloaded = download_and_verify_artifact(
            &target,
            &staging_dir,
            &user_agent,
            &cancel_flag,
            move |phase| {
                let ui_handle = progress_handle.clone();
                match phase {
                    DownloadPhase::Downloading {
                        received_bytes,
                        total_bytes,
                    } => {
                        ui_handle.update(move |s, _| {
                            s.settings.update_progress.stage = UpdateInstallStage::Downloading;
                            s.settings.update_progress.received_bytes = received_bytes;
                            s.settings.update_progress.total_bytes = total_bytes;
                            s.settings.update_progress.can_cancel = true;
                        });
                    }
                    DownloadPhase::Verifying => {
                        ui_handle.update(move |s, _| {
                            s.settings.update_progress.stage = UpdateInstallStage::Verifying;
                            s.settings.update_progress.can_cancel = false;
                        });
                    }
                }
            },
        );

        let staged_artifact = match downloaded {
            Ok(path) => path,
            Err(err) => {
                worker_handle.update(move |s, _| {
                    let message = format_apply_error(s, &err);
                    let raw =
                        (!matches!(err, UpdateApplyError::Cancelled)).then(|| err.to_string());
                    set_update_failed(s, message, raw);
                });
                return;
            }
        };

        worker_handle.update(|s, _| {
            s.settings.update_progress.stage = UpdateInstallStage::Installing;
            s.settings.update_progress.can_cancel = false;
        });

        let script_path = match stage_apply_script(&staging_dir) {
            Ok(path) => path,
            Err(err) => {
                let _ = std::fs::remove_file(&staged_artifact);
                worker_handle.update(move |s, _| {
                    let message = format_apply_error(s, &err);
                    let raw = Some(err.to_string());
                    set_update_failed(s, message, raw);
                });
                return;
            }
        };

        if let Err(err) = spawn_apply_helper(
            &script_path,
            &staged_artifact,
            &target,
            &app_dir,
            &home_dir,
            std::process::id(),
        ) {
            let _ = std::fs::remove_file(&staged_artifact);
            let _ = std::fs::remove_file(&script_path);
            worker_handle.update(move |s, _| {
                let message = format_apply_error(s, &err);
                let raw = Some(err.to_string());
                set_update_failed(s, message, raw);
            });
            return;
        }

        let quit_handle = worker_handle.clone();
        worker_handle.update(move |s, _| {
            s.settings.update_progress.stage = UpdateInstallStage::ReadyToRestart;
            s.settings.update_progress.can_cancel = false;
            s.settings.update_progress.cancel_flag = None;
            // Setting quitting triggers on_quit_cleanup -> shutdown_daemon_cleanup so
            // the managed Node daemon releases locks before the detached helper swaps files.
            s.quitting = true;
        });
        quit_handle.quit();
    });
}

pub fn cancel_in_app_update(s: &mut State) {
    if let Some(flag) = &s.settings.update_progress.cancel_flag {
        flag.store(true, Ordering::Relaxed);
    }
}

pub fn cleanup_updater_on_boot(handle: rune::AppHandle<State>) {
    if rune::is_headless() {
        return;
    }
    let home = resolve_home_dir(None);
    spawn("updater startup cleanup", move || {
        if let Some(prior_error) = cleanup_stale_update_artifacts(&home) {
            handle.update(move |s, _| {
                let message = s.t("updateErrApplyFailed");
                set_update_failed(s, message, Some(prior_error));
            });
        }
    });
}

fn set_update_failed(s: &mut State, message: String, raw: Option<String>) {
    s.settings.update_error_details_open = false;
    s.settings.update_progress = UpdateProgressState {
        stage: UpdateInstallStage::Failed,
        received_bytes: 0,
        total_bytes: None,
        error_message: Some(message),
        error_raw: raw.filter(|r| !r.trim().is_empty()),
        can_cancel: false,
        can_retry: true,
        cancel_flag: None,
    };
}

pub fn localize_update_check_error(s: &State, raw: &str) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(code) = trimmed.strip_prefix("HTTP ") {
        if !code.trim().is_empty() {
            return s.tf("updateErrHttpStatus", &[("code", code.trim())]);
        }
    }
    if lower.contains("https://") || lower.contains("trusted host") {
        return s.t("updateInsecureUrl");
    }
    if lower.contains("manifest") || lower.contains("version field") || lower.contains("json") {
        return s.t("updateErrInvalidManifest");
    }
    s.t("updateErrNetwork")
}

fn format_apply_error(s: &State, err: &UpdateApplyError) -> String {
    match err {
        UpdateApplyError::Cancelled => s.t("updateCancelled"),
        UpdateApplyError::HashMismatch { .. } => s.t("updateHashMismatch"),
        UpdateApplyError::SizeMismatch(_) => s.t("updateSizeMismatch"),
        UpdateApplyError::InsecureUrl(_) => s.t("updateInsecureUrl"),
        UpdateApplyError::Unsupported(_) => s.t("updateInPlaceUnsupported"),
        UpdateApplyError::Network(_) => s.t("updateErrNetwork"),
        UpdateApplyError::HttpStatus(code) => {
            s.tf("updateErrHttpStatus", &[("code", &code.to_string())])
        }
        UpdateApplyError::Disk(_) => s.t("updateErrDisk"),
        UpdateApplyError::ApplyFailed(_) => s.t("updateErrApplyFailed"),
        UpdateApplyError::InvalidManifest(_) => s.t("updateErrInvalidManifest"),
    }
}

pub fn format_update_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    if bytes >= 1024 * 1024 {
        format!("{:.1} MB", bytes as f64 / MB)
    } else if bytes >= 1024 {
        format!("{:.1} KB", bytes as f64 / KB)
    } else {
        format!("{bytes} B")
    }
}
