//! Right-pane Harness detail panel: header, actions, identity, environment
//! status, composition of model/brand/advanced cards, and sticky save bar.

use super::harness_advanced::advanced_section;
use super::harness_sections::{
    brand_options_card, copy_cmd_strip, identity_card, model_reasoning_card,
};
use crate::actions;
use crate::format::format_datetime;
use crate::forms::HarnessFormMode;
use crate::logic::engine_status;
use crate::logic::harness::{self as harness_logic, AvailabilityTone};
use crate::model::{HarnessBrandMeta, HarnessProbeReport};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, El, Tx};

fn badge_tone(tone: AvailabilityTone) -> BadgeTone {
    match tone {
        AvailabilityTone::Success => BadgeTone::Success,
        AvailabilityTone::Warn => BadgeTone::Warn,
        AvailabilityTone::Danger => BadgeTone::Danger,
        AvailabilityTone::Neutral => BadgeTone::Neutral,
    }
}

fn kv_line(p: &Palette, key: &str, label: &str, value: &str, mono: bool) -> El {
    row()
        .key(key)
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            text(label)
                .key("label")
                .font(theme::small())
                .color(p.text_secondary)
                .w(120.0)
                .shrink(),
        )
        .child(
            text(value)
                .key("value")
                .font(if mono {
                    theme::mono_small()
                } else {
                    theme::small()
                })
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap_anywhere(),
        )
}

fn env_status_card(
    s: &State,
    p: &Palette,
    profile_id: &str,
    brand: &str,
    probe: Option<&HarnessProbeReport>,
    meta: Option<&HarnessBrandMeta>,
) -> El {
    let override_cmd = s.harness_form.command_override.text.trim();
    let detected_cmd = probe.and_then(|r| r.resolved_command.as_deref());
    let path_value = match (override_cmd.is_empty(), detected_cmd) {
        (false, Some(det)) if override_cmd != det => s.tf(
            "harnessPathOverrideCompare",
            &[("override", override_cmd), ("detected", det)],
        ),
        (false, _) => format!("{override_cmd} ({})", s.t("harnessSourceOverride")),
        (true, Some(det)) => format!("{det} ({})", s.t("harnessSourceDetected")),
        (true, None) => s.t("harnessPathNotFound"),
    };
    let transport_label = s.t(match brand {
        "codex" => "harnessTransportCodexNative",
        "claude" => "harnessTransportClaude",
        _ => "harnessTransportAcp",
    });
    let auth_value = match probe {
        Some(report) => crate::views::connection_error::localize_probe_auth(s, report),
        None => s.t("harnessAuthUnknown"),
    };

    let mut children = vec![
        kv_line(p, "env-path", &s.t("harnessExecutable"), &path_value, true),
        kv_line(
            p,
            "env-transport",
            &s.t("harnessTransport"),
            &transport_label,
            true,
        ),
        kv_line(p, "env-auth", &s.t("harnessAuthStatus"), &auth_value, false),
    ];

    if let Some(result) = s.harness_test_results.get(profile_id) {
        if result.ok {
            let mut parts = vec![s.tf(
                "harnessTestOkToast",
                &[("ms", &result.latency_ms.to_string())],
            )];
            if let Some(model) = result.resolved_model.as_deref().filter(|m| !m.is_empty()) {
                parts.push(model.to_string());
            }
            if let Some(ver) = result.version.as_deref().filter(|v| !v.is_empty()) {
                parts.push(format!("v{ver}"));
            }
            children.push(
                row()
                    .key("harness-test-result-ok")
                    .role("status")
                    .w_full()
                    .gap(SPACE_2)
                    .center_y()
                    .padding(SPACE_2)
                    .radius(RADIUS_MD)
                    .fill(p.success_soft)
                    .border(1.0, p.success_border)
                    .child(ui::icon_colored("check-circle", 15.0, p.success).key("icon"))
                    .child(
                        text(parts.join(" · "))
                            .key("text")
                            .font(theme::mono_small())
                            .color(p.success)
                            .grow(1.0)
                            .shrink()
                            .wrap(),
                    ),
            );
        } else if let Some(err) = &result.error {
            let localized = crate::views::connection::localize_human_error(s, err);
            let mut err_box = col()
                .key("harness-test-result-err")
                .role("alert")
                .w_full()
                .gap(6.0)
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(p.danger_soft)
                .border(1.0, p.danger_border)
                .child(
                    text(&localized.title)
                        .key("title")
                        .font(theme::subheading())
                        .color(p.danger)
                        .wrap(),
                );
            if !localized.suggestion.trim().is_empty() {
                err_box = err_box.child(
                    text(&localized.suggestion)
                        .key("suggestion")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                );
            }
            if let Some(cmd) = harness_logic::remediation_command(
                localized.remediation.as_ref(),
                meta,
                probe
                    .map(engine_status::probe_availability)
                    .unwrap_or("error"),
                brand,
            ) {
                err_box = err_box.child(copy_cmd_strip(
                    p,
                    "harness-test-err-cmd",
                    &cmd,
                    &s.t("copy"),
                    &s.t("copied"),
                ));
            }
            children.push(err_box);
        }
    }

    if !s.harness_test_results.contains_key(profile_id) {
        if let Some(verification) = probe.and_then(|report| report.verification.as_ref()) {
            if verification.status == "passed" {
                let ts = verification
                    .verified_at
                    .as_deref()
                    .unwrap_or(&verification.checked_at);
                let mut parts = vec![s.tf(
                    "harnessVerifiedAt",
                    &[("time", &format_datetime(ts, s.locale))],
                )];
                if let Some(model) = verification
                    .resolved_model
                    .as_deref()
                    .filter(|model| !model.is_empty())
                {
                    parts.push(model.to_string());
                }
                if let Some(version) = verification
                    .version
                    .as_deref()
                    .filter(|version| !version.is_empty())
                {
                    parts.push(format!("v{version}"));
                }
                children.push(
                    row()
                        .key("harness-verification-ok")
                        .role("status")
                        .w_full()
                        .gap(SPACE_2)
                        .center_y()
                        .padding(SPACE_2)
                        .radius(RADIUS_MD)
                        .fill(p.success_soft)
                        .border(1.0, p.success_border)
                        .child(ui::icon_colored("check-circle", 15.0, p.success).key("icon"))
                        .child(
                            text(parts.join(" · "))
                                .key("text")
                                .font(theme::mono_small())
                                .color(p.success)
                                .grow(1.0)
                                .shrink()
                                .wrap(),
                        ),
                );
            } else {
                let localized = verification
                    .error
                    .as_ref()
                    .map(|error| crate::views::connection::localize_human_error(s, error));
                let title = localized
                    .as_ref()
                    .map(|error| error.title.clone())
                    .filter(|title| !title.trim().is_empty())
                    .unwrap_or_else(|| s.t("harnessStatusFailed"));
                let mut failed_box = col()
                    .key("harness-verification-failed")
                    .role("alert")
                    .w_full()
                    .gap(6.0)
                    .padding(SPACE_3)
                    .radius(RADIUS_MD)
                    .fill(p.danger_soft)
                    .border(1.0, p.danger_border)
                    .child(
                        text(title)
                            .key("title")
                            .font(theme::subheading())
                            .color(p.danger)
                            .wrap(),
                    );
                if let Some(error) = localized.as_ref() {
                    if !error.suggestion.trim().is_empty() {
                        failed_box = failed_box.child(
                            text(error.suggestion.clone())
                                .key("suggestion")
                                .font(theme::small())
                                .color(p.text_secondary)
                                .wrap(),
                        );
                    }
                }
                failed_box = failed_box.child(
                    text(s.tf(
                        "harnessFailedAt",
                        &[("time", &format_datetime(&verification.checked_at, s.locale))],
                    ))
                    .key("checked-at")
                    .font(theme::small())
                    .color(p.text_tertiary),
                );
                if let Some(error) = localized.as_ref() {
                    if let Some(rem) = crate::views::connection::remediation_actions(
                        s,
                        p,
                        "harness-verification",
                        error,
                        profile_id,
                    ) {
                        failed_box = failed_box.child(rem);
                    }
                }
                children.push(failed_box);
            }
        }
    }

    if let Some(probe) = probe {
        let effective = engine_status::probe_availability(probe);
        if effective != "ready" {
            let cmd = harness_logic::remediation_command(
                probe.remediation.as_ref(),
                meta,
                effective,
                brand,
            );
            let docs_url =
                harness_logic::remediation_docs_url(probe.remediation.as_ref(), meta, brand);
            let brand_name = harness_logic::brand_display_name(brand);
            let hint_key = match effective {
                "unverified" => "harnessRemediationUnverified",
                "failed" => "harnessRemediationFailed",
                "needs_auth" => "harnessRemediationNeedsAuth",
                "not_installed" => "harnessRemediationNotInstalled",
                "outdated" => "harnessRemediationOutdated",
                _ => "harnessRemediationError",
            };
            let danger = matches!(
                harness_logic::availability_tone(effective),
                AvailabilityTone::Danger
            );
            let (box_fill, box_border) = if danger {
                (p.danger_soft, p.danger_border)
            } else {
                (p.warn_soft, p.warn_border)
            };
            let profile_for_recheck = profile_id.to_string();
            let mut action_row = row().key("actions").gap(SPACE_2).center_y().flex_wrap();
            if let Some(url) = docs_url {
                let url_owned = url.to_string();
                action_row = action_row.child(ui::button(
                    p,
                    "harness-probe-docs",
                    &s.t("harnessOpenDocs"),
                    ButtonVariant::Secondary,
                    ButtonSize::Sm,
                    true,
                    move |s: &mut State, tx: &mut Tx| {
                        actions::open_external_url(s, tx, &url_owned);
                    },
                ));
            }
            action_row = action_row.child(ui::button(
                p,
                "harness-probe-recheck",
                &s.t("harnessRecheck"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !s.harness_probing,
                move |s: &mut State, _tx: &mut Tx| {
                    actions::probe_harnesses(s, Some(vec![profile_for_recheck.clone()]), true);
                },
            ));
            let mut rem_box = col()
                .key("harness-probe-remediation")
                .w_full()
                .gap(6.0)
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(box_fill)
                .border(1.0, box_border)
                .child(
                    row()
                        .key("head")
                        .w_full()
                        .gap(SPACE_2)
                        .center_y()
                        .flex_wrap()
                        .child(
                            text(s.tf(hint_key, &[("brand", brand_name)]))
                                .key("hint")
                                .font(theme::small())
                                .color(p.text)
                                .grow(1.0)
                                .shrink()
                                .wrap(),
                        )
                        .child(action_row),
                );
            if let Some(command) = cmd {
                rem_box = rem_box.child(copy_cmd_strip(
                    p,
                    "harness-probe-cmd",
                    &command,
                    &s.t("copy"),
                    &s.t("copied"),
                ));
            }
            children.push(rem_box);
        }
    }

    ui::card(
        p,
        "harness-env-card",
        Some(&s.t("harnessEnvSection")),
        None,
        None,
        children,
    )
}

pub(super) fn harness_detail_pane(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let form = &s.harness_form;
    let draft = form.to_draft();
    let errors = if form.show_errors {
        harness_logic::validate_harness_draft(&draft)
    } else {
        Vec::new()
    };
    let profile_id = draft.id.clone();
    let brand = draft.brand.clone();
    let meta = actions::brand_meta_for(s, &brand);
    let probe = s.harness_probes.get(&profile_id);
    let avail = probe
        .map(engine_status::probe_availability)
        .unwrap_or("unknown");
    let is_default = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .unwrap_or(harness_logic::DEFAULT_HARNESS_ID)
        == profile_id;
    let usage = actions::preset_usage(s, &profile_id);
    let title = if draft.name.is_empty() {
        harness_logic::brand_display_name(&brand).to_string()
    } else {
        draft.name.clone()
    };
    let subtitle = if !draft.description.trim().is_empty() {
        draft.description.trim().to_string()
    } else if form.builtin || harness_logic::is_builtin_brand(&brand) {
        s.t(harness_logic::brand_description_key(&brand))
    } else {
        String::new()
    };

    let mut title_row = row()
        .key("harness-detail-title-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .flex_wrap()
        .child(ui::brand_icon(p, &brand, 22.0).key("icon"))
        .child(
            text(title)
                .key("harness-detail-title")
                .role("heading")
                .level(2)
                .font(theme::title())
                .color(p.text),
        )
        .child(
            ui::badge(
                p,
                &s.t(harness_logic::availability_label_key(avail)),
                badge_tone(harness_logic::availability_tone(avail)),
            )
            .key("harness-detail-status"),
        );
    if let Some(ver) = probe
        .and_then(|r| r.version.as_deref())
        .filter(|v| !v.is_empty())
    {
        title_row = title_row.child(
            text(format!("v{ver}"))
                .key("harness-detail-version")
                .font(theme::mono_small())
                .color(p.text_tertiary),
        );
    }
    if is_default && form.mode == HarnessFormMode::Selected {
        title_row = title_row.child(
            ui::badge(p, &s.t("harnessDefaultBadge"), BadgeTone::Accent)
                .key("harness-default-badge"),
        );
    }

    let id_for_default = profile_id.clone();
    let id_for_test = profile_id.clone();
    let id_for_dup = profile_id.clone();
    let id_for_reset = profile_id.clone();
    let id_for_del = profile_id.clone();
    let testing = s.harness_testing.contains(&profile_id);

    let mut action_bar = row()
        .key("harness-detail-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .center_y();
    if form.mode == HarnessFormMode::Selected && !is_default {
        action_bar = action_bar.child(ui::button(
            p,
            "harness-set-default",
            &s.t("harnessSetDefault"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| actions::set_default_harness(s, &id_for_default),
        ));
    }
    action_bar = action_bar.child(ui::button_with_icon(
        p,
        "harness-test-btn",
        "zap",
        &s.t(if testing { "busy" } else { "harnessTestBtn" }),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !testing && !profile_id.is_empty(),
        move |s: &mut State, _: &mut Tx| actions::test_harness(s, &id_for_test, true, false),
    ));
    if form.mode == HarnessFormMode::Selected {
        action_bar = action_bar.child(ui::button(
            p,
            "harness-duplicate-btn",
            &s.t("harnessDuplicate"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| actions::duplicate_harness_profile(s, &id_for_dup),
        ));
        if form.builtin {
            action_bar = action_bar.child(ui::button(
                p,
                "harness-reset-btn",
                &s.t("harnessResetDefault"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !form.resetting,
                |s: &mut State, _: &mut Tx| {
                    s.harness_form.confirm_reset = true;
                },
            ));
        } else {
            action_bar = action_bar.child(ui::button(
                p,
                "harness-delete-btn",
                &s.t("delete"),
                ButtonVariant::Danger,
                ButtonSize::Sm,
                !form.deleting,
                |s: &mut State, _: &mut Tx| {
                    s.harness_form.confirm_delete = true;
                },
            ));
        }
    }

    let usage_text = s.tf("presetUsage", &[("count", &usage.to_string())]);
    let subtitle_line = if subtitle.is_empty() {
        usage_text
    } else {
        format!("{subtitle} · {usage_text}")
    };
    let mut header_card = col()
        .key("harness-detail-header")
        .w_full()
        .gap(SPACE_2)
        .pb(SPACE_3)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(title_row)
        .child(
            text(subtitle_line)
                .key("harness-detail-subtitle")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(action_bar);

    if form.confirm_reset {
        header_card = header_card.child(ui::inline_confirm(
            p,
            &s.t("harnessResetConfirm"),
            &s.t("harnessResetDefault"),
            &s.t("cancel"),
            false,
            form.resetting,
            move |s: &mut State, _: &mut Tx| actions::reset_harness_profile(s, &id_for_reset),
            |s: &mut State, _: &mut Tx| s.harness_form.confirm_reset = false,
        ));
    }
    if form.confirm_delete {
        let msg = if usage > 0 {
            s.tf(
                "presetDeleteConfirmCount",
                &[("name", &draft.name), ("count", &usage.to_string())],
            )
        } else {
            s.tf("presetDeleteConfirmUnused", &[("name", &draft.name)])
        };
        header_card = header_card.child(ui::inline_confirm(
            p,
            &msg,
            &s.t("presetDeleteAction"),
            &s.t("cancel"),
            true,
            form.deleting,
            move |s: &mut State, _: &mut Tx| actions::delete_custom_profile(s, &id_for_del),
            |s: &mut State, _: &mut Tx| s.harness_form.confirm_delete = false,
        ));
    }

    let mut content = col()
        .key("harness-detail-content")
        .w_full()
        .gap(SPACE_4)
        .child(header_card);

    if !form.builtin {
        content = content.child(identity_card(s, p, &errors));
    }
    content = content
        .child(env_status_card(s, p, &profile_id, &brand, probe, meta))
        .child(model_reasoning_card(
            s,
            p,
            &profile_id,
            &brand,
            meta,
            overlays,
        ))
        .child(brand_options_card(s, p, &brand))
        .child(advanced_section(s, p, &errors));

    if !form.error.is_empty() {
        content = content.child(
            text(&form.error)
                .key("harness-form-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    } else if !form.notice.is_empty() {
        content = content.child(
            text(&form.notice)
                .key("harness-form-notice")
                .role("status")
                .font(theme::small())
                .color(p.success)
                .wrap(),
        );
    }

    if form.is_dirty() || form.saving {
        let save_bar = row()
            .key("harness-save-bar")
            .w_full()
            .h(54.0)
            .px(SPACE_4)
            .gap(SPACE_3)
            .center_y()
            .radius(RADIUS_LG)
            .fill(p.surface)
            .border(1.0, p.border)
            .shadow(0.0, 6.0, p.shadow)
            .sticky_bottom(0.0)
            .child(
                row()
                    .key("status")
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .center_y()
                    .gap(SPACE_2)
                    .child(
                        el().key("dot")
                            .size(8.0, 8.0)
                            .radius(4.0)
                            .fill(p.warn)
                            .a11y_hidden(),
                    )
                    .child(
                        text(s.t("settingsUnsaved"))
                            .key("label")
                            .font(theme::label())
                            .color(p.text),
                    ),
            )
            .child(ui::button(
                p,
                "harness-discard-btn",
                &s.t("settingsDiscard"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !form.saving,
                |s: &mut State, _: &mut Tx| actions::discard_harness_draft(s),
            ))
            .child(ui::button(
                p,
                "harness-save-btn",
                &s.t(if form.saving {
                    "busy"
                } else {
                    "harnessSaveBtn"
                }),
                ButtonVariant::Primary,
                ButtonSize::Sm,
                !form.saving,
                |s: &mut State, _: &mut Tx| actions::save_harness_profile(s),
            ));
        content = content.child(save_bar);
    }

    content
}
