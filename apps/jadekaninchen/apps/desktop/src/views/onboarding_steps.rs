//! Wizard step bodies for the onboarding and quick-add view.

use crate::actions;
use crate::forms::OnboardingMode;
use crate::logic::engine_status;
use crate::logic::harness as harness_logic;
use crate::logic::onboarding::CredentialField;
use crate::model::default_api_base;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
use crate::views::connection::{localize_human_error, remediation_actions};
use rune::{col, el, row, text, El, Tx};

fn field_block(
    p: &Palette,
    key: &str,
    label: &str,
    hint: Option<&str>,
    error: Option<&str>,
    child: El,
) -> El {
    let mut root = col()
        .key(key)
        .w_full()
        .gap(6.0)
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::label())
                .color(p.text),
        )
        .child(child);
    if let Some(error) = error {
        root = root.child(
            text(error.to_string())
                .key("field-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    } else if let Some(hint) = hint {
        root = root.child(
            text(hint.to_string())
                .key("field-hint")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    root
}

fn review_row(p: &Palette, key: &str, label: String, value: String, mono: bool) -> El {
    row()
        .key(key)
        .w_full()
        .gap(12.0)
        .py(9.0)
        .items_start()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(
            text(label)
                .key("label")
                .font(theme::small())
                .color(p.text_secondary)
                .w(190.0)
                .shrink()
                .wrap(),
        )
        .child(
            text(value)
                .key("value")
                .font(if mono { theme::mono() } else { theme::body() })
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap_anywhere(),
        )
}

pub(super) fn credentials_step(
    s: &State,
    p: &Palette,
    errors: &[crate::logic::onboarding::CredentialError],
) -> El {
    let error_for = |field: CredentialField, edited: bool| -> Option<String> {
        if !(s.onboarding.touched || edited) {
            return None;
        }
        errors
            .iter()
            .find(|error| error.field == field)
            .map(|error| s.t(error.message_key))
    };
    let label_text = s.t("accountName");
    let key_text = s.t("accountKey");
    let key_hint = s.t("accountKeyHint");
    let api_text = s.t("accountApiBase");
    let api_hint = s.t("onboardingApiBaseHint");

    let label_error = error_for(CredentialField::Label, s.onboarding.edited_label);
    let mut label_input = ui::text_input_control(
        p,
        "onboarding-label",
        &s.onboarding.label,
        |s: &mut State| &mut s.onboarding.label,
        &s.t("accountNamePlaceholder"),
        false,
        |s: &mut State, _tx: &mut Tx| {
            let _ = actions::onboarding_next(s);
        },
    )
    .label(label_text.clone())
    .on_input_change(|s: &mut State, _tx: &mut Tx| s.onboarding.edited_label = true);
    if label_error.is_some() {
        label_input = label_input.invalid(true).described_by("field-error");
    }
    let mut step = col()
        .key("onboarding-step-body")
        .w_full()
        .gap(SPACE_4)
        .child(field_block(
            p,
            "onboarding-field-label",
            &label_text,
            None,
            label_error.as_deref(),
            label_input,
        ));

    let key_error = error_for(CredentialField::AccountKey, s.onboarding.edited_key);
    let mut key_input = ui::text_input_control(
        p,
        "onboarding-key",
        &s.onboarding.account_key,
        |s: &mut State| &mut s.onboarding.account_key,
        "mc_agent_...",
        true,
        |s: &mut State, _tx: &mut Tx| {
            let _ = actions::onboarding_next(s);
        },
    )
    .label(key_text.clone())
    .on_input_change(|s: &mut State, _tx: &mut Tx| s.onboarding.edited_key = true);
    if key_error.is_some() {
        key_input = key_input.invalid(true).described_by("field-error");
    }
    let key_row = row()
        .key("onboarding-key-row")
        .w_full()
        .gap(SPACE_2)
        .items_start()
        .child(
            el().key("onboarding-key-input")
                .grow(1.0)
                .min_w(0.0)
                .child(key_input),
        )
        .child(ui::button(
            p,
            "onboarding-paste",
            &s.t("onboardingPaste"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |_s: &mut State, tx: &mut Tx| {
                tx.read_clipboard(
                    |s: &mut State, content: &rune::ClipboardContent, _tx: &mut Tx| {
                        let clean = content.text().trim().to_string();
                        if clean.is_empty() {
                            let message = s.t("onboardingPasteEmpty");
                            s.onboarding.paste_hint = message;
                        } else {
                            s.onboarding.account_key.replace_text(clean);
                            s.onboarding.edited_key = true;
                            s.onboarding.paste_hint.clear();
                        }
                    },
                );
            },
        ));
    step = step
        .child(field_block(
            p,
            "onboarding-field-key",
            &key_text,
            Some(&key_hint),
            key_error.as_deref(),
            key_row,
        ))
        .child(
            text(s.t("onboardingKeyPathGuide"))
                .key("onboarding-key-guide")
                .font(theme::small())
                .color(p.text_tertiary)
                .wrap(),
        );
    if !s.onboarding.paste_hint.trim().is_empty() {
        step = step.child(
            text(s.onboarding.paste_hint.clone())
                .key("onboarding-paste-hint")
                .role("status")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }

    let api_error = error_for(CredentialField::ApiBase, s.onboarding.edited_api_base);
    let show_advanced = s.onboarding.advanced_open || api_error.is_some();
    let advanced_icon = if show_advanced {
        "chevron-up"
    } else {
        "chevron-down"
    };
    step = step.child(ui::button_with_icon(
        p,
        "onboarding-advanced-toggle",
        advanced_icon,
        &s.t("onboardingAdvanced"),
        ButtonVariant::Ghost,
        ButtonSize::Sm,
        true,
        |s: &mut State, _tx: &mut Tx| s.onboarding.advanced_open = !s.onboarding.advanced_open,
    ));
    if show_advanced {
        let mut api_input = ui::text_input_control(
            p,
            "onboarding-api-base",
            &s.onboarding.api_base,
            |s: &mut State| &mut s.onboarding.api_base,
            default_api_base(),
            false,
            |s: &mut State, _tx: &mut Tx| {
                let _ = actions::onboarding_next(s);
            },
        )
        .label(api_text.clone())
        .on_input_change(|s: &mut State, _tx: &mut Tx| {
            s.onboarding.edited_api_base = true;
            s.onboarding.custom_api_base = true;
        });
        if api_error.is_some() {
            api_input = api_input.invalid(true).described_by("field-error");
        }
        step = step.child(
            col()
                .key("onboarding-advanced")
                .w_full()
                .gap(SPACE_3)
                .child(field_block(
                    p,
                    "onboarding-field-api-base",
                    &api_text,
                    Some(&api_hint),
                    api_error.as_deref(),
                    api_input,
                )),
        );
    }
    step
}

pub(super) fn runtime_step(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let is_first_run = s.onboarding.mode == OnboardingMode::Onboarding;
    let legend = if is_first_run {
        s.t("onboardingDefaultAcpTitle")
    } else {
        s.t("accountPreset")
    };
    let hint = if is_first_run {
        s.t("onboardingDefaultAcpDesc")
    } else {
        s.t("onboardingPresetHint")
    };

    let mut step = col()
        .key("onboarding-step-body")
        .w_full()
        .gap(SPACE_4)
        .child(super::onboarding_harness::harness_picker_section(
            s, p, legend, hint, overlays,
        ));

    let advanced_icon = if s.onboarding.workspace_advanced_open {
        "chevron-up"
    } else {
        "chevron-down"
    };
    step = step.child(ui::button_with_icon(
        p,
        "onboarding-advanced-toggle",
        advanced_icon,
        &s.t("onboardingAdvanced"),
        ButtonVariant::Ghost,
        ButtonSize::Sm,
        true,
        |s: &mut State, _tx: &mut Tx| {
            s.onboarding.workspace_advanced_open = !s.onboarding.workspace_advanced_open
        },
    ));

    if s.onboarding.workspace_advanced_open {
        let workspace_label = s.t("onboardingWorkspaceLabel");
        let workspace_hint = s.t("onboardingWorkspaceHint");
        let workspace_input = ui::text_input_control(
            p,
            "onboarding-workspace",
            &s.onboarding.workspace_root,
            |s: &mut State| &mut s.onboarding.workspace_root,
            &s.t("onboardingWorkspaceDefault"),
            false,
            (),
        )
        .label(workspace_label.clone())
        .on_input_change(|s: &mut State, _tx: &mut Tx| s.onboarding.custom_workspace = true);
        let mut workspace_row = row()
            .key("onboarding-workspace-row")
            .w_full()
            .gap(SPACE_2)
            .items_start()
            .child(
                el().key("onboarding-workspace-input")
                    .grow(1.0)
                    .min_w(0.0)
                    .child(workspace_input),
            )
            .child(ui::button(
                p,
                "onboarding-workspace-pick",
                &s.t("workspacePickBtn"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, tx: &mut Tx| {
                    actions::pick_workspace_folder(s, tx, actions::WorkspaceTarget::Onboarding)
                },
            ));
        if !s.onboarding.workspace_root.text.trim().is_empty() {
            workspace_row = workspace_row.child(ui::button(
                p,
                "onboarding-workspace-clear",
                &s.t("workspaceClearBtn"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| {
                    s.onboarding.workspace_root.replace_text("");
                    s.onboarding.custom_workspace = true;
                },
            ));
        }

        step = step.child(
            col()
                .key("onboarding-advanced")
                .w_full()
                .gap(SPACE_3)
                .child(field_block(
                    p,
                    "onboarding-field-workspace",
                    &workspace_label,
                    Some(&workspace_hint),
                    None,
                    workspace_row,
                )),
        );
    }
    step
}

pub(super) fn review_step(s: &State, p: &Palette) -> El {
    let draft = s.onboarding.to_draft();
    let default_api = s
        .config
        .as_ref()
        .map(|config| config.default_api_base.clone())
        .filter(|base| !base.trim().is_empty())
        .unwrap_or_else(|| default_api_base().into());
    let api_base = if draft.api_base.trim().is_empty() {
        default_api
    } else {
        draft.api_base.trim().to_string()
    };
    let selected_preset = s
        .presets
        .iter()
        .find(|preset| preset.id == draft.preset_id)
        .or_else(|| s.presets.first());
    let preset_name = selected_preset
        .map(|preset| {
            let model = if !s.onboarding.selected_model.trim().is_empty() {
                Some(s.onboarding.selected_model.trim())
            } else {
                preset.model.as_deref().filter(|m| !m.trim().is_empty())
            };
            match model {
                Some(m) => format!("{} · {m}", preset.name),
                None => preset.name.clone(),
            }
        })
        .unwrap_or_else(|| draft.preset_id.clone());
    let workspace = if draft.workspace_root.trim().is_empty() {
        s.t("onboardingWorkspaceDefault")
    } else {
        draft.workspace_root.trim().to_string()
    };
    let preset_label = if s.onboarding.mode == OnboardingMode::Onboarding {
        s.t("onboardingDefaultAcpTitle")
    } else {
        s.t("accountPreset")
    };
    let selected_id = actions::selected_onboarding_preset_id(s);
    let probe = s.harness_probes.get(&selected_id);
    let effective_avail = probe
        .map(engine_status::probe_availability)
        .unwrap_or("unknown");
    let handshake_verified = actions::selected_onboarding_harness_verified(s);
    let probe_error = probe
        .and_then(|report| report.verification.as_ref())
        .and_then(|verification| verification.error.as_ref())
        .map(|error| localize_human_error(s, error));
    let handshake_value = if handshake_verified {
        s.t("onboardingReviewHandshakeVerified")
    } else if s.onboarding.testing {
        s.t("onboardingReviewHandshakeTesting")
    } else if effective_avail == "failed" || probe_error.is_some() {
        let detail = probe_error
            .as_ref()
            .map(|error| error.title.clone())
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| s.t("harnessStatusFailed"));
        s.tf("onboardingReviewHandshakeFailed", &[("detail", &detail)])
    } else {
        s.tf(
            "onboardingReviewHandshakeUnverified",
            &[(
                "status",
                &s.t(harness_logic::availability_label_key(effective_avail)),
            )],
        )
    };
    let mut review = col()
        .key("onboarding-review")
        .w_full()
        .gap(0.0)
        .child(review_row(
            p,
            "review-label",
            s.t("accountName"),
            draft.label.trim().to_string(),
            false,
        ))
        .child(review_row(
            p,
            "review-api-base",
            s.t("accountApiBase"),
            api_base,
            true,
        ))
        .child(review_row(
            p,
            "review-preset",
            preset_label,
            preset_name.clone(),
            true,
        ))
        .child(review_row(
            p,
            "review-handshake",
            s.t("onboardingReviewHandshakeLabel"),
            handshake_value,
            false,
        ))
        .child(review_row(
            p,
            "review-workspace",
            s.t("onboardingWorkspaceSummaryLabel"),
            workspace,
            true,
        ))
        .child(review_row(
            p,
            "review-persona",
            s.t("onboardingPersonaSummaryLabel"),
            s.tf(
                "onboardingPersonaSummaryValue",
                &[("language", s.locale.label())],
            ),
            false,
        ))
        .child(review_row(
            p,
            "review-key",
            s.t("accountKey"),
            format!("•••••••• {}", s.t("accountHasKey")),
            true,
        ));
    if actions::selected_onboarding_harness_unready(s) {
        let mut warning = col()
            .key("onboarding-unready-warning")
            .role("alert")
            .w_full()
            .gap(SPACE_2)
            .mt(SPACE_3)
            .padding(SPACE_3)
            .radius(RADIUS_MD)
            .fill(p.warn_soft)
            .border(1.0, p.warn_border)
            .child(
                row()
                    .w_full()
                    .gap(SPACE_2)
                    .items_start()
                    .child(ui::icon_colored("alert", 16.0, p.warn).key("icon"))
                    .child(
                        text(s.tf("onboardingReviewUnreadyWarning", &[("brand", &preset_name)]))
                            .key("text")
                            .font(theme::small())
                            .color(p.text)
                            .grow(1.0)
                            .shrink()
                            .wrap(),
                    ),
            );
        if let Some(error) = probe_error.as_ref() {
            if !error.suggestion.trim().is_empty() {
                warning = warning.child(
                    text(error.suggestion.clone())
                        .key("warning-suggestion")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                );
            }
            if let Some(rem) = remediation_actions(s, p, "review-handshake", error, &selected_id) {
                warning = warning.child(rem);
            }
        }
        review = review.child(warning);
    }
    review.child(
        text(s.t("onboardingReviewNote"))
            .key("onboarding-review-note")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()
            .py(8.0),
    )
}
