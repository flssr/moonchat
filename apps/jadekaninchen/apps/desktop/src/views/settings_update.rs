//! Desktop update section inside Settings -> Desktop.

use crate::actions;
use crate::forms::UpdateInstallStage;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_SM, SPACE_2};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, El, Tx};

const FALLBACK_RELEASES_URL: &str = "https://github.com/flssr/moonchat/releases/latest";

fn collapsible_raw_detail(s: &State, p: &Palette, raw: &str) -> El {
    let open = s.settings.update_error_details_open;
    let mut wrap = col()
        .key("settings-update-raw-wrap")
        .w_full()
        .gap(SPACE_2)
        .child(ui::button_with_icon(
            p,
            "settings-update-error-details-toggle",
            if open { "chevron-up" } else { "chevron-down" },
            &s.t("updateErrorDetailsToggle"),
            ButtonVariant::Ghost,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.settings.update_error_details_open = !s.settings.update_error_details_open;
            },
        ));
    if open {
        wrap = wrap.child(
            text(raw.to_string())
                .key("settings-update-error-raw")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .wrap_anywhere(),
        );
    }
    wrap
}

pub(super) fn desktop_update_card(s: &State, p: &Palette) -> El {
    let version = if !s.app_version.is_empty() {
        s.app_version.clone()
    } else {
        s.runtime_info
            .as_ref()
            .map(|info| info.version.clone())
            .unwrap_or_default()
    };
    let version_text = if version.is_empty() {
        "—".to_string()
    } else {
        format!("v{version}")
    };
    let version_label = s.t("appVersionLabel");
    let version_intro = s.tf("appVersionText", &[("label", &version_label)]);
    let busy = s.settings.checking_update || s.settings.update_progress.is_busy();

    let mut app_children: Vec<El> = vec![
        row()
            .key("settings-app-version")
            .w_full()
            .gap(SPACE_2)
            .center_y()
            .child(text(version_intro).font(theme::body()).color(p.text))
            .child(
                text(version_text)
                    .key("settings-app-version-value")
                    .font(theme::mono())
                    .color(p.text_secondary),
            ),
        channel_selector_row(s, p, busy),
    ];

    if let Some(result) = &s.settings.update_result {
        match result.status.as_str() {
            "up-to-date" => {
                let message = s.tf("updateUpToDate", &[("version", &result.current_version)]);
                app_children.push(status_line(
                    "settings-update-result",
                    message,
                    "status",
                    p.success,
                ));
            }
            "available" => {
                let message = s.tf(
                    "updateAvailable",
                    &[
                        ("latest", &result.latest_version),
                        ("current", &result.current_version),
                    ],
                );
                app_children.push(status_line(
                    "settings-update-result",
                    message,
                    "status",
                    p.accent_text,
                ));
            }
            "error" => {
                let raw = result.message.as_deref().unwrap_or("").trim();
                let localized = actions::localize_update_check_error(s, raw);
                let message = s.tf("updateError", &[("message", &localized)]);
                app_children.push(status_line(
                    "settings-update-result",
                    message,
                    "alert",
                    p.danger,
                ));
                if !raw.is_empty() && raw != localized {
                    app_children.push(collapsible_raw_detail(s, p, raw));
                }
            }
            _ => {}
        }
    }

    if let Some(progress_view) = progress_block(s, p) {
        app_children.push(progress_view);
    }

    let mut update_actions = row()
        .key("settings-update-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap();

    let stage = s.settings.update_progress.stage;
    let has_available = s
        .settings
        .update_result
        .as_ref()
        .is_some_and(|result| result.status == "available");

    if has_available && !busy && stage != UpdateInstallStage::Failed {
        update_actions = update_actions.child(ui::button_with_icon(
            p,
            "settings-update-apply",
            "download",
            &s.t("updateInstallNow"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::start_in_app_update(s),
        ));
    }

    if s.settings.update_progress.can_cancel {
        update_actions = update_actions.child(ui::button(
            p,
            "settings-update-cancel",
            &s.t("cancel"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::cancel_in_app_update(s),
        ));
    }

    if stage == UpdateInstallStage::Failed && s.settings.update_progress.can_retry {
        update_actions = update_actions.child(ui::button(
            p,
            "settings-update-retry",
            &s.t("retry"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !busy,
            move |s: &mut State, _tx: &mut Tx| {
                if has_available {
                    actions::start_in_app_update(s);
                } else {
                    actions::check_updates_now(s);
                }
            },
        ));
    }

    let check_label = if s.settings.checking_update {
        s.t("checkingUpdates")
    } else {
        s.t("checkUpdatesBtn")
    };
    update_actions = update_actions.child(ui::button(
        p,
        "settings-check-updates",
        &check_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !busy,
        |s: &mut State, _tx: &mut Tx| actions::check_updates_now(s),
    ));

    let has_check_error = s
        .settings
        .update_result
        .as_ref()
        .is_some_and(|result| result.status == "error");
    if has_available || has_check_error || stage == UpdateInstallStage::Failed {
        let fallback_url = s
            .settings
            .update_result
            .as_ref()
            .and_then(|result| {
                result
                    .release_notes_url
                    .as_deref()
                    .or(result.download_url.as_deref())
                    .filter(|url| !url.trim().is_empty())
            })
            .unwrap_or(FALLBACK_RELEASES_URL)
            .to_string();
        update_actions = update_actions.child(ui::button(
            p,
            "settings-update-download",
            &s.t("updateDownload"),
            if has_check_error || stage == UpdateInstallStage::Failed {
                ButtonVariant::Secondary
            } else {
                ButtonVariant::Ghost
            },
            ButtonSize::Sm,
            !busy,
            move |s: &mut State, tx: &mut Tx| {
                actions::open_external_url(s, tx, &fallback_url);
            },
        ));
    }

    app_children.push(update_actions);

    let desktop_title = s.t("desktopAppSection");
    ui::card(
        p,
        "settings-desktop-app-card",
        Some(desktop_title.as_str()),
        None,
        None,
        app_children,
    )
}

fn channel_selector_row(s: &State, p: &Palette, busy: bool) -> El {
    let is_canary = s.settings.update_channel == "canary";
    row()
        .key("settings-update-channel-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .flex_wrap()
        .child(
            text(s.t("updateChannelLabel"))
                .font(theme::small())
                .color(p.text_secondary),
        )
        .child(ui::button(
            p,
            "settings-update-channel-stable",
            &s.t("updateChannelStable"),
            if !is_canary {
                ButtonVariant::Primary
            } else {
                ButtonVariant::Secondary
            },
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _tx: &mut Tx| actions::set_update_channel(s, "stable"),
        ))
        .child(ui::button(
            p,
            "settings-update-channel-canary",
            &s.t("updateChannelCanary"),
            if is_canary {
                ButtonVariant::Primary
            } else {
                ButtonVariant::Secondary
            },
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _tx: &mut Tx| actions::set_update_channel(s, "canary"),
        ))
}

fn progress_block(s: &State, p: &Palette) -> Option<El> {
    let prog = &s.settings.update_progress;
    match prog.stage {
        UpdateInstallStage::Idle => None,
        UpdateInstallStage::Downloading => {
            let received = actions::format_update_bytes(prog.received_bytes);
            let label = if let Some(total) = prog.total_bytes.filter(|&n| n > 0) {
                let percent = ((prog.received_bytes as f64 * 100.0) / total as f64)
                    .clamp(0.0, 100.0)
                    .round() as u64;
                s.tf(
                    "updateDownloadingProgress",
                    &[
                        ("percent", &percent.to_string()),
                        ("received", &received),
                        ("total", &actions::format_update_bytes(total)),
                    ],
                )
            } else {
                s.tf("updateDownloadingBytes", &[("received", &received)])
            };
            let ratio = prog.progress_ratio().unwrap_or(0.25);
            Some(
                col()
                    .key("settings-update-progress-block")
                    .w_full()
                    .gap(SPACE_2)
                    .child(status_line(
                        "settings-update-progress-text",
                        label,
                        "status",
                        p.text_secondary,
                    ))
                    .child(progress_bar(s, p, ratio)),
            )
        }
        UpdateInstallStage::Verifying => Some(
            col()
                .key("settings-update-progress-block")
                .w_full()
                .gap(SPACE_2)
                .child(status_line(
                    "settings-update-progress-text",
                    s.t("updateVerifying"),
                    "status",
                    p.text_secondary,
                ))
                .child(progress_bar(s, p, 1.0)),
        ),
        UpdateInstallStage::Installing => Some(status_line(
            "settings-update-progress-text",
            s.t("updateInstalling"),
            "status",
            p.accent_text,
        )),
        UpdateInstallStage::ReadyToRestart => Some(status_line(
            "settings-update-progress-text",
            s.t("updateRestarting"),
            "status",
            p.success,
        )),
        UpdateInstallStage::Failed => {
            let detail = prog.error_message.clone().unwrap_or_default();
            let message = s.tf("updateApplyError", &[("message", &detail)]);
            let mut block = col()
                .key("settings-update-progress-error-block")
                .w_full()
                .gap(SPACE_2)
                .child(status_line(
                    "settings-update-progress-error",
                    message,
                    "alert",
                    p.danger,
                ));
            if let Some(raw) = prog.error_raw.as_deref().filter(|r| !r.trim().is_empty()) {
                block = block.child(collapsible_raw_detail(s, p, raw));
            }
            Some(block)
        }
    }
}

fn progress_bar(s: &State, p: &Palette, ratio: f32) -> El {
    let pct = (ratio.clamp(0.0, 1.0) * 100.0).round() as i32;
    let fill_width = (260.0 * ratio.clamp(0.0, 1.0)).max(4.0);
    let label = s.tf("updateProgressLabel", &[("percent", &pct.to_string())]);
    el().key("settings-update-progress-bar")
        .role("progressbar")
        .label(label)
        .w(260.0)
        .h(6.0)
        .radius(RADIUS_SM)
        .fill(p.subtle)
        .child(
            el().key("settings-update-progress-fill")
                .w(fill_width)
                .h(6.0)
                .radius(RADIUS_SM)
                .fill(p.accent),
        )
}

fn status_line(key: &'static str, msg: String, role: &'static str, color: Color) -> El {
    text(msg)
        .key(key)
        .role(role)
        .font(theme::small())
        .color(color)
        .wrap()
}
