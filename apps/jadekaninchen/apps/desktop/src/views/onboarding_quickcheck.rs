//! Inline remediation banner and quick connection check card for Onboarding Step 2.

use crate::actions;
use crate::logic::engine_status;
use crate::logic::harness::{self as harness_logic, AvailabilityTone};
use crate::model::{HarnessProbeReport, PresetItem};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_MD, RADIUS_SM, SPACE_2, SPACE_3};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, El, Tx};

fn availability_dot_color(p: &Palette, availability: &str) -> Color {
    match harness_logic::availability_tone(availability) {
        AvailabilityTone::Success => p.success,
        AvailabilityTone::Warn => p.warn,
        AvailabilityTone::Danger => p.danger,
        AvailabilityTone::Neutral => p.text_tertiary,
    }
}

pub(super) fn remediation_banner(
    s: &State,
    p: &Palette,
    profile: &PresetItem,
    probe: &HarnessProbeReport,
) -> El {
    let brand = harness_logic::normalize_brand(profile);
    let meta = actions::brand_meta_for(s, &brand);
    let availability = engine_status::probe_availability(probe);
    let cmd =
        harness_logic::remediation_command(probe.remediation.as_ref(), meta, availability, &brand);
    let docs_url = harness_logic::remediation_docs_url(probe.remediation.as_ref(), meta, &brand);
    let (bg, border, fg) = match harness_logic::availability_tone(availability) {
        AvailabilityTone::Danger => (p.danger_soft, p.danger_border, p.danger),
        _ => (p.warn_soft, p.warn_border, p.warn),
    };
    let brand_name = harness_logic::brand_display_name(&brand);
    let hint_key = match availability {
        "unverified" => "onboardingRemediationUnverified",
        "failed" => "onboardingRemediationFailed",
        "needs_auth" => "onboardingRemediationNeedsAuth",
        "not_installed" => "onboardingRemediationNotInstalled",
        "outdated" => "onboardingRemediationOutdated",
        _ => "onboardingRemediationError",
    };
    let failed_detail = probe
        .verification
        .as_ref()
        .and_then(|verification| verification.error.as_ref())
        .map(|error| {
            let localized = crate::views::connection::localize_human_error(s, error);
            if localized.suggestion.trim().is_empty() {
                localized.title
            } else {
                format!("{} — {}", localized.title, localized.suggestion)
            }
        })
        .unwrap_or_default();
    let hint_text = s.tf(
        hint_key,
        &[("brand", brand_name), ("detail", &failed_detail)],
    );
    let profile_id = profile.id.clone();

    let mut head_actions = row().key("actions").gap(SPACE_2).center_y().shrink();
    if let Some(url) = docs_url {
        let url_owned = url.to_string();
        head_actions = head_actions.child(ui::button(
            p,
            "onboarding-remediation-docs",
            &s.t("harnessOpenDocs"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, tx: &mut Tx| {
                actions::open_external_url(s, tx, &url_owned);
            },
        ));
    }
    head_actions = head_actions.child(ui::button(
        p,
        "onboarding-recheck",
        &s.t("harnessRecheck"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !s.harness_probing,
        move |s: &mut State, _tx: &mut Tx| {
            actions::probe_harnesses(s, Some(vec![profile_id.clone()]), true);
        },
    ));

    let mut box_col = col()
        .key("onboarding-remediation")
        .role("status")
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(bg)
        .border(1.0, border)
        .child(
            row()
                .key("head")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .flex_wrap()
                .child(ui::icon_colored("alert", 16.0, fg).key("icon"))
                .child(
                    text(hint_text)
                        .key("hint")
                        .font(theme::small())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                )
                .child(head_actions),
        );
    if let Some(command) = cmd {
        box_col = box_col.child(
            row()
                .key("cmd-row")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    row()
                        .key("cmd-box")
                        .grow(1.0)
                        .min_w(0.0)
                        .h(28.0)
                        .px(SPACE_2)
                        .center_y()
                        .radius(RADIUS_SM)
                        .fill(p.code_bg)
                        .child(
                            text(&command)
                                .key("cmd-text")
                                .font(theme::mono_small())
                                .color(p.code_text)
                                .truncate(),
                        ),
                )
                .child(ui::copy_button(
                    p,
                    "onboarding-remediation-copy",
                    &command,
                    &s.t("copy"),
                    &s.t("copied"),
                )),
        );
    }
    box_col
}

pub(super) fn quick_check_card(
    s: &State,
    p: &Palette,
    profile: &PresetItem,
    overlays: &mut Vec<El>,
) -> El {
    let profile_id = profile.id.clone();
    let discovered = s.harness_models.get(&profile.id);
    let default_opt_label = s.t("harnessModelDefault");
    let mut options: Vec<(String, String)> = vec![(String::new(), default_opt_label.clone())];
    if let Some(disc) = discovered {
        for model in &disc.models {
            let label = match model.provider.as_deref().filter(|v| !v.is_empty()) {
                Some(prov) => format!("{prov} / {}", model.display_name),
                None => model.display_name.clone(),
            };
            options.push((model.id.clone(), label));
        }
    }
    let active_model = if !s.onboarding.selected_model.trim().is_empty() {
        s.onboarding.selected_model.trim().to_string()
    } else {
        profile.model.clone().unwrap_or_default()
    };
    let current_label = options
        .iter()
        .find(|(id, _)| id == &active_model)
        .map(|(_, l)| l.clone())
        .unwrap_or_else(|| {
            if active_model.is_empty() {
                default_opt_label
            } else {
                active_model.clone()
            }
        });
    let model_select = ui::select_field(
        p,
        "onboarding-model-select",
        &current_label,
        s.onboarding.model_select_open,
        &options,
        |s: &mut State, _tx: &mut Tx| {
            s.onboarding.model_select_open = !s.onboarding.model_select_open;
        },
        |s: &mut State, _tx: &mut Tx, id: &str| {
            s.onboarding.selected_model = id.to_string();
            s.onboarding.test_result = None;
            s.onboarding.tested_key.clear();
            s.onboarding.auto_test_key.clear();
            s.onboarding.testing = false;
            s.onboarding.confirm_unready_harness = false;
            actions::maybe_auto_test_onboarding_harness(s);
        },
        |s: &mut State, _tx: &mut Tx| {
            s.onboarding.model_select_open = false;
        },
        overlays,
    );

    let loading_models = s.harness_models_loading.contains(&profile.id);
    let testing = s.onboarding.testing || s.harness_testing.contains(&profile.id);
    let probe_verified = actions::selected_onboarding_harness_verified(s);
    let test_label_key = if testing {
        "busy"
    } else if probe_verified {
        "harnessTestBtn"
    } else {
        "onboardingTestHandshakeBtn"
    };
    let id_for_models = profile_id.clone();
    let id_for_test = profile_id.clone();

    let refresh_models_label = s.t(if loading_models {
        "busy"
    } else {
        "harnessRefreshModelsShort"
    });
    let refresh_models_btn = if loading_models {
        ui::button_children(
            p,
            "onboarding-refresh-models",
            &refresh_models_label,
            vec![
                ui::spinner(p, 13.0).key("spinner"),
                text(refresh_models_label.clone())
                    .key("label")
                    .font(theme::label())
                    .color(p.text)
                    .a11y_hidden(),
            ],
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            false,
            |_: &mut State, _tx: &mut Tx| {},
        )
    } else {
        ui::button_with_icon(
            p,
            "onboarding-refresh-models",
            "refresh",
            &refresh_models_label,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                actions::discover_harness_models(s, &id_for_models, true, false);
            },
        )
    };

    let mut card = col()
        .key("onboarding-quick-check")
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .child(
            text(s.tf("onboardingQuickCheckTitle", &[("name", &profile.name)]))
                .key("title")
                .font(theme::label())
                .color(p.text),
        )
        .child(
            row()
                .key("controls")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    el().key("model-wrap")
                        .grow(1.0)
                        .min_w(0.0)
                        .child(model_select),
                )
                .child(refresh_models_btn)
                .child(ui::button_with_icon(
                    p,
                    "onboarding-test-btn",
                    "zap",
                    &s.t(test_label_key),
                    ButtonVariant::Secondary,
                    ButtonSize::Sm,
                    !testing,
                    move |s: &mut State, _tx: &mut Tx| {
                        actions::test_harness(s, &id_for_test, false, true);
                    },
                )),
        );

    if testing {
        card = card.child(
            row()
                .key("onboarding-test-pending")
                .role("status")
                .w_full()
                .gap(6.0)
                .center_y()
                .child(ui::spinner(p, 13.0).key("spinner"))
                .child(
                    text(s.t("onboardingHandshakeTesting"))
                        .key("text")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                ),
        );
    } else if let Some(result) = s.onboarding.test_result.as_ref() {
        if result.ok {
            let detail = result
                .resolved_model
                .as_deref()
                .or(result.resolved_command.as_deref())
                .unwrap_or("OK");
            card = card.child(
                row()
                    .key("onboarding-test-ok")
                    .role("status")
                    .w_full()
                    .gap(6.0)
                    .center_y()
                    .child(ui::icon_colored("check-circle", 14.0, p.success).key("icon"))
                    .child(
                        text(s.tf(
                            "onboardingHandshakeVerified",
                            &[("detail", detail), ("ms", &result.latency_ms.to_string())],
                        ))
                        .key("text")
                        .font(theme::mono_small())
                        .color(p.success)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                    ),
            );
        } else {
            let localized = result
                .error
                .as_ref()
                .map(|err| crate::views::connection::localize_human_error(s, err));
            let msg = localized
                .as_ref()
                .map(|error| {
                    if error.suggestion.trim().is_empty() {
                        error.title.clone()
                    } else {
                        format!("{} — {}", error.title, error.suggestion)
                    }
                })
                .unwrap_or_else(|| s.t("onboardingHandshakeFailedGeneric"));
            let mut error_col = col()
                .key("onboarding-test-err")
                .role("alert")
                .w_full()
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .gap(6.0)
                        .items_start()
                        .child(ui::icon_colored("alert", 14.0, p.danger).key("icon"))
                        .child(
                            text(msg)
                                .key("text")
                                .font(theme::small())
                                .color(p.danger)
                                .grow(1.0)
                                .shrink()
                                .wrap(),
                        ),
                );
            if let Some(localized) = localized.as_ref() {
                if let Some(rem) = crate::views::connection::remediation_actions(
                    s,
                    p,
                    "onboarding-test",
                    localized,
                    &profile.id,
                ) {
                    error_col = error_col.child(rem);
                }
            }
            card = card.child(error_col);
        }
    } else if let Some(probe) = s.harness_probes.get(&profile.id) {
        let effective_availability = if engine_status::harness_probe_verified(Some(probe))
            && !actions::selected_onboarding_probe_matches_model(s)
        {
            "unverified"
        } else {
            engine_status::probe_availability(probe)
        };
        if let Some(cmd) = probe.resolved_command.as_deref() {
            card = card.child(
                row()
                    .key("onboarding-probe-path")
                    .w_full()
                    .gap(6.0)
                    .center_y()
                    .child(
                        el().key("dot")
                            .size(6.0, 6.0)
                            .radius(RADIUS_FULL)
                            .fill(availability_dot_color(p, effective_availability))
                            .a11y_hidden(),
                    )
                    .child(
                        text(cmd)
                            .key("path")
                            .font(theme::mono_small())
                            .color(p.text_secondary)
                            .truncate(),
                    ),
            );
        }
    }
    card
}
