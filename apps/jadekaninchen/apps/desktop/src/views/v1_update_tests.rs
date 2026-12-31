use super::*;
use crate::model::UpdateCheckResult;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[test]
fn desktop_settings_update_card_renders_progress_cancel_retry_and_channel() {
    let mut state = overview_state();
    state.view = ViewKey::Settings;
    state.settings.tab = SettingsTab::Desktop;
    state.settings.update_result = Some(UpdateCheckResult {
        status: "available".into(),
        current_version: "0.1.0".into(),
        latest_version: "0.2.0".into(),
        download_url: Some("https://example.test/Jadekaninchen-0.2.0-win-x64.zip".into()),
        sha256: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
        size: Some(2 * 1024 * 1024),
        release_notes_url: Some("https://github.com/flssr/moonchat/releases/tag/v0.2.0".into()),
        ..Default::default()
    });

    let mut rt = runtime(state);
    assert_has(
        &rt,
        &[
            "settings-desktop-app-card",
            "settings-update-channel-stable",
            "settings-update-channel-canary",
            "settings-update-apply",
            "settings-update-download",
            "settings-check-updates",
        ],
    );
    assert_a11y(&rt);

    // Downloading state shows progress bar and cancel button; pressing cancel flips the atomic flag.
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_clone = Arc::clone(&cancel_flag);
    rt.update(move |s, _| {
        s.settings.update_progress = UpdateProgressState {
            stage: UpdateInstallStage::Downloading,
            received_bytes: 1024 * 1024,
            total_bytes: Some(2 * 1024 * 1024),
            error_message: None,
            error_raw: None,
            can_cancel: true,
            can_retry: false,
            cancel_flag: Some(cancel_clone),
        };
    });
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "settings-update-progress-block",
            "settings-update-progress-bar",
            "settings-update-cancel",
        ],
    );
    assert_a11y(&rt);
    rt.click("settings-update-cancel");
    rt.frame(0.0);
    assert!(cancel_flag.load(Ordering::Relaxed));

    // Failed state surfaces localized error, collapsible raw detail, download fallback, and retry.
    rt.update(|s, _| {
        s.settings.update_progress = UpdateProgressState {
            stage: UpdateInstallStage::Failed,
            received_bytes: 0,
            total_bytes: None,
            error_message: Some("SHA-256 verification failed".into()),
            error_raw: Some("SHA-256 mismatch: got abc".into()),
            can_cancel: false,
            can_retry: true,
            cancel_flag: None,
        };
    });
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "settings-update-progress-error",
            "settings-update-retry",
            "settings-update-download",
            "settings-update-error-details-toggle",
        ],
    );
    assert!(!has(&rt, "settings-update-error-raw"));
    rt.click("settings-update-error-details-toggle");
    rt.frame(0.0);
    assert_has(&rt, &["settings-update-error-raw"]);
    assert_a11y(&rt);
}
