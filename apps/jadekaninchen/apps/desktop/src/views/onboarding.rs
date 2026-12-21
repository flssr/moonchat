//! First-run onboarding and quick-add wizard.

use crate::actions;
use crate::forms::{OnboardingMode, WorkMode};
use crate::i18n::Locale;
use crate::logic::onboarding::{credential_errors, CredentialField};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Cursor, El, Key, KeyEvent, ScrollSpec, Tx};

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

fn step_meta(s: &State, step: u8) -> (String, String) {
    match step {
        1 => (s.t("onboardingStep1Title"), s.t("onboardingStep1Desc")),
        2 => (s.t("onboardingStep2Title"), s.t("onboardingStep2Desc")),
        _ => (s.t("onboardingStep3Title"), s.t("onboardingStep3Desc")),
    }
}

fn step_rail(p: &Palette, s: &State, step_count: u8, step: u8) -> El {
    let mut rail = col()
        .key("onboarding-rail")
        .w(216.0)
        .shrink()
        .padding(SPACE_4)
        .gap(SPACE_4)
        .fill(p.surface)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border);
    for number in 1..=step_count {
        let (title, desc) = step_meta(s, number);
        let done = number < step;
        let current = number == step;
        let circle = if done {
            el().key("index")
                .size(24.0, 24.0)
                .center()
                .radius(12.0)
                .fill(p.accent_soft)
                .border(1.0, p.accent.alpha(0.4))
                .child(ui::icon_colored("check", 12.0, p.accent).key("check"))
        } else {
            el().key("index")
                .size(24.0, 24.0)
                .center()
                .radius(12.0)
                .fill(if current { p.accent } else { p.surface })
                .border(1.0, if current { p.accent } else { p.border_strong })
                .child(
                    text(number.to_string())
                        .key("number")
                        .font(theme::caption())
                        .color(if current {
                            p.text_inverse
                        } else {
                            p.text_tertiary
                        })
                        .a11y_hidden(),
                )
        };
        let item = row()
            .key(format!("onboarding-step-{number}"))
            .role("listitem")
            .label(format!("{title}: {desc}"))
            .w_full()
            .gap(10.0)
            .items_start()
            .child(circle)
            .child(
                col()
                    .key("text")
                    .grow(1.0)
                    .shrink()
                    .gap(2.0)
                    .child(
                        text(title)
                            .key("title")
                            .font(if current {
                                theme::subheading()
                            } else {
                                theme::label()
                            })
                            .color(if current || done {
                                p.text
                            } else {
                                p.text_secondary
                            })
                            .wrap()
                            .a11y_hidden(),
                    )
                    .child(
                        text(desc)
                            .key("desc")
                            .font(theme::small())
                            .color(p.text_tertiary)
                            .wrap()
                            .a11y_hidden(),
                    ),
            );
        rail = rail.child(item);
    }
    rail
}

fn mode_card(
    p: &Palette,
    key: &str,
    title: String,
    desc: String,
    selected: bool,
    on_press: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    let indicator = el()
        .key("radio")
        .size(16.0, 16.0)
        .center()
        .radius(8.0)
        .fill(p.control)
        .border(1.0, if selected { p.accent } else { p.border_strong })
        .a11y_hidden();
    let indicator = if selected {
        indicator.child(
            el().key("dot")
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.accent)
                .a11y_hidden(),
        )
    } else {
        indicator
    };
    col()
        .key(key)
        .role("radio")
        .label(title.clone())
        .checked(selected)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_3)
        .gap(6.0)
        .radius(RADIUS_MD)
        .fill(if selected { p.accent_soft } else { p.surface })
        .border(
            1.0,
            if selected {
                p.accent.alpha(0.55)
            } else {
                p.border
            },
        )
        .hover_fill(if selected { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .on_press(on_press)
        .child(
            row()
                .key("head")
                .gap(8.0)
                .center_y()
                .child(indicator)
                .child(
                    text(title)
                        .key("title")
                        .font(theme::label())
                        .color(if selected { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .wrap()
                        .a11y_hidden(),
                ),
        )
        .child(
            text(desc)
                .key("desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap()
                .a11y_hidden(),
        )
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

fn credentials_step(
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
        (),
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
        (),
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
    step = step.child(field_block(
        p,
        "onboarding-field-key",
        &key_text,
        Some(&key_hint),
        key_error.as_deref(),
        key_row,
    ));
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
            "https://api.mondchat.com",
            false,
            (),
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

fn runtime_step(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let mode = s.onboarding.work_mode;

    let acp_card = mode_card(
        p,
        "onboarding-mode-acp",
        s.t("onboardingWorkModeAcpTitle"),
        s.t("onboardingWorkModeAcpDesc"),
        mode == WorkMode::Acp,
        move |s: &mut State, _tx: &mut Tx| {
            s.onboarding.work_mode = WorkMode::Acp;
            actions::sync_onboarding_defaults(s);
        },
    );
    let llm_card = mode_card(
        p,
        "onboarding-mode-direct-llm",
        s.t("onboardingWorkModeLlmTitle"),
        s.t("onboardingWorkModeLlmDesc"),
        mode == WorkMode::DirectLlm,
        move |s: &mut State, _tx: &mut Tx| {
            s.onboarding.work_mode = WorkMode::DirectLlm;
            actions::sync_onboarding_defaults(s);
        },
    );
    let modes = row()
        .key("onboarding-modes")
        .role("radiogroup")
        .label(s.t("onboardingRunModeLegend"))
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(acp_card)
        .child(llm_card);

    let mut step = col()
        .key("onboarding-step-body")
        .w_full()
        .gap(SPACE_4)
        .child(
            col()
                .key("onboarding-modes-field")
                .w_full()
                .gap(6.0)
                .child(
                    text(s.t("onboardingRunModeLegend"))
                        .key("label")
                        .font(theme::label())
                        .color(p.text),
                )
                .child(modes),
        );

    if mode == WorkMode::DirectLlm {
        let llm_label = s.t("llmApiKey");
        let llm_hint = s.t("llmApiKeyHint");
        let input = ui::text_input_control(
            p,
            "onboarding-llm-key",
            &s.onboarding.llm_api_key,
            |s: &mut State| &mut s.onboarding.llm_api_key,
            "",
            true,
            (),
        )
        .label(llm_label.clone());
        step = step.child(field_block(
            p,
            "onboarding-field-llm-key",
            &llm_label,
            Some(&llm_hint),
            None,
            input,
        ));
    }

    let advanced_icon = if s.onboarding.advanced_open {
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

    if s.onboarding.advanced_open {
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

        let mode_type = mode.as_str();
        let filtered: Vec<_> = s
            .presets
            .iter()
            .filter(|preset| preset.r#type == mode_type)
            .cloned()
            .collect();
        let mode_presets = if filtered.is_empty() {
            s.presets.clone()
        } else {
            filtered
        };
        let selected = mode_presets
            .iter()
            .find(|preset| preset.id == s.onboarding.preset_id)
            .or_else(|| mode_presets.first())
            .or_else(|| s.presets.first())
            .cloned();
        let preset_label = s.t("accountPreset");
        let preset_hint = s.t("onboardingPresetHint");
        let preset_control = if mode_presets.is_empty() {
            text(s.t("onboardingNoPresets"))
                .key("onboarding-no-presets")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap()
        } else {
            let options: Vec<(String, String)> = mode_presets
                .iter()
                .map(|preset| {
                    (
                        preset.id.clone(),
                        format!("{} ({})", preset.name, preset.id),
                    )
                })
                .collect();
            let current_label = selected
                .as_ref()
                .map(|preset| format!("{} ({})", preset.name, preset.id))
                .unwrap_or_else(|| s.t("onboardingNoPresets"));
            ui::select_field(
                p,
                "onboarding-preset",
                &current_label,
                s.onboarding_preset_open,
                &options,
                |s: &mut State, _tx: &mut Tx| {
                    s.onboarding_preset_open = !s.onboarding_preset_open;
                },
                |s: &mut State, _tx: &mut Tx, id: &str| {
                    s.onboarding.preset_id = id.to_string();
                    s.onboarding_preset_open = false;
                },
                |s: &mut State, _tx: &mut Tx| {
                    s.onboarding_preset_open = false;
                },
                overlays,
            )
        };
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
                ))
                .child(field_block(
                    p,
                    "onboarding-field-preset",
                    &preset_label,
                    Some(&preset_hint),
                    None,
                    preset_control,
                )),
        );
    }
    step
}

fn review_step(s: &State, p: &Palette) -> El {
    let draft = s.onboarding.to_draft();
    let default_api = s
        .config
        .as_ref()
        .map(|config| config.default_api_base.clone())
        .filter(|base| !base.trim().is_empty())
        .unwrap_or_else(|| "https://api.mondchat.com".into());
    let api_base = if draft.api_base.trim().is_empty() {
        default_api
    } else {
        draft.api_base.trim().to_string()
    };
    let mode_type = draft.work_mode.as_str();
    let filtered: Vec<_> = s
        .presets
        .iter()
        .filter(|preset| preset.r#type == mode_type)
        .collect();
    let preset_pool: Vec<_> = if filtered.is_empty() {
        s.presets.iter().collect()
    } else {
        filtered
    };
    let selected_preset = preset_pool
        .iter()
        .copied()
        .find(|preset| preset.id == draft.preset_id)
        .or_else(|| preset_pool.first().copied())
        .or_else(|| s.presets.first());
    let preset_name = selected_preset
        .map(|preset| preset.name.clone())
        .unwrap_or_else(|| draft.preset_id.clone());
    let workspace = if draft.workspace_root.trim().is_empty() {
        s.t("onboardingWorkspaceDefault")
    } else {
        draft.workspace_root.trim().to_string()
    };
    let mode_label = if draft.work_mode == crate::logic::onboarding::WorkMode::Acp {
        s.t("onboardingWorkModeAcpTitle")
    } else {
        s.t("onboardingWorkModeLlmTitle")
    };
    col()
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
            "review-mode",
            s.t("onboardingRunModeLegend"),
            mode_label,
            false,
        ))
        .child(review_row(
            p,
            "review-preset",
            s.t("accountPreset"),
            preset_name,
            true,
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
        ))
        .child(
            text(s.t("onboardingReviewNote"))
                .key("onboarding-review-note")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap()
                .py(8.0),
        )
}

pub fn onboarding_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let step = s.onboarding.step;
    let step_count = s.onboarding.step_count();
    let quick_add = s.onboarding.mode == OnboardingMode::QuickAdd;
    let is_review = s.onboarding.is_review();
    let is_submit = s.onboarding.is_submit_step();
    let submitting = s.onboarding.submitting;
    let can_dismiss = !s.accounts().is_empty();
    let draft = s.onboarding.to_draft();
    let errors = credential_errors(&draft);

    let (heading, subheading) = if step == 1 && quick_add {
        (s.t("quickAddTitle"), s.t("quickAddDesc"))
    } else if step == 1 {
        (
            s.t("onboardingCredentialsTitle"),
            s.t("onboardingCredentialsDesc"),
        )
    } else if step == 2 {
        (s.t("onboardingRuntimeTitle"), s.t("onboardingRuntimeDesc"))
    } else {
        (s.t("onboardingReviewTitle"), s.t("onboardingReviewDesc"))
    };

    let mut actions_row = row()
        .key("onboarding-header-actions")
        .gap(SPACE_2)
        .center_y()
        .shrink();
    if !quick_add {
        let locale_options: Vec<(String, String)> = Locale::ALL
            .iter()
            .map(|locale| (locale.code().to_string(), locale.label().to_string()))
            .collect();
        let locale_select = ui::select_field(
            p,
            "onboarding-locale",
            s.locale.label(),
            s.onboarding_locale_open,
            &locale_options,
            |s: &mut State, _tx: &mut Tx| {
                s.onboarding_locale_open = !s.onboarding_locale_open;
            },
            |s: &mut State, _tx: &mut Tx, code: &str| {
                s.onboarding_locale_open = false;
                if let Some(locale) = Locale::from_code(code) {
                    actions::select_locale(s, locale);
                }
            },
            |s: &mut State, _tx: &mut Tx| {
                s.onboarding_locale_open = false;
            },
            overlays,
        );
        actions_row = actions_row.child(
            col()
                .key("onboarding-locale-field")
                .w(112.0)
                .gap(4.0)
                .child(
                    text(s.t("onboardingLanguage"))
                        .key("label")
                        .font(theme::small())
                        .color(p.text_secondary),
                )
                .child(locale_select),
        );
    }
    if can_dismiss {
        actions_row = actions_row.child(ui::icon_button(
            p,
            "onboarding-dismiss",
            "close",
            &s.t("close"),
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.force_onboarding = false;
            },
        ));
    }
    let header = row()
        .key("onboarding-header")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            col()
                .key("onboarding-heading")
                .grow(1.0)
                .shrink()
                .gap(4.0)
                .child(
                    text(heading)
                        .key("title")
                        .role("heading")
                        .level(2)
                        .font(theme::title())
                        .color(p.text)
                        .wrap(),
                )
                .child(
                    text(subheading)
                        .key("desc")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                ),
        )
        .child(actions_row);

    let body = if step == 1 {
        credentials_step(s, p, &errors)
    } else if is_review {
        review_step(s, p)
    } else {
        runtime_step(s, p, overlays)
    };

    let mut main = col()
        .key("onboarding-main")
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_4 + 4.0)
        .gap(SPACE_4)
        .child(header)
        .child(body);

    if !s.onboarding.submit_error.trim().is_empty() {
        main = main.child(
            row()
                .key("onboarding-submit-error")
                .role("alert")
                .w_full()
                .gap(8.0)
                .items_start()
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(p.danger_soft)
                .border(1.0, p.danger_border)
                .child(ui::icon_colored("alert", 16.0, p.danger).key("icon"))
                .child(
                    text(s.onboarding.submit_error.clone())
                        .key("message")
                        .font(theme::small())
                        .color(p.danger)
                        .grow(1.0)
                        .shrink()
                        .wrap_anywhere(),
                ),
        );
    }

    let back_label = s.t("onboardingPrev");
    let back = ui::button_with_icon(
        p,
        "onboarding-back",
        "arrow-left",
        &back_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        step > 1 && !submitting,
        |s: &mut State, _tx: &mut Tx| actions::onboarding_back(s),
    );
    let primary_label = if is_review || (is_submit && quick_add) {
        s.t("onboardingFinish")
    } else if is_submit {
        s.t("accountAddStart")
    } else {
        s.t("onboardingNext")
    };
    let fg = p.text_inverse;
    let mut primary_children = Vec::new();
    if submitting {
        primary_children.push(ui::spinner(p, 14.0).key("spinner"));
    }
    primary_children.push(
        text(primary_label.clone())
            .key("label")
            .font(theme::label())
            .color(fg)
            .a11y_hidden(),
    );
    let primary = ui::button_children(
        p,
        "onboarding-primary",
        &primary_label,
        primary_children,
        ButtonVariant::Primary,
        ButtonSize::Sm,
        !submitting,
        move |s: &mut State, _tx: &mut Tx| {
            if is_submit {
                actions::onboarding_submit(s);
            } else {
                let _ = actions::onboarding_next(s);
            }
        },
    );
    let footer = row()
        .key("onboarding-footer")
        .w_full()
        .gap(SPACE_2)
        .justify_between()
        .items_center()
        .pt(SPACE_2)
        .child(back)
        .child(primary);
    main = main.child(footer);

    let card = row()
        .key("onboarding-card")
        .w_full()
        .max_w(760.0)
        .items_stretch()
        .fill(p.surface)
        .radius(RADIUS_LG)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .shadow(10.0, 30.0, p.shadow_soft)
        .child(step_rail(p, s, step_count, step))
        .child(main);

    col()
        .key("onboarding")
        .w_full()
        .h_full()
        .fill(p.bg)
        .scroll(ScrollSpec::default())
        .items_center()
        .px(SPACE_4)
        .py(24.0)
        .on_key(move |s: &mut State, ev: &KeyEvent, _tx: &mut Tx| -> bool {
            if !matches!(ev.key, Key::Escape) {
                return false;
            }
            if s.onboarding.submitting {
                return true;
            }
            if s.onboarding.step > 1 {
                actions::onboarding_back(s);
            } else if can_dismiss {
                s.force_onboarding = false;
            }
            true
        })
        .child(card)
}
