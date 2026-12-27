//! Wizard step bodies for the onboarding and quick-add view.

use crate::actions;
use crate::forms::OnboardingMode;
use crate::logic::onboarding::CredentialField;
use crate::logic::preset as preset_logic;
use crate::model::default_api_base;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Cursor, El, Tx};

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
            default_api_base(),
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

pub(super) fn runtime_step(s: &State, p: &Palette, _overlays: &mut Vec<El>) -> El {
    let default_preset_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or("opencode-acp");
    let selected_id = crate::logic::onboarding::effective_preset_id(
        &s.presets,
        &s.onboarding.preset_id,
        default_preset_id,
    )
    .unwrap_or_else(|| s.onboarding.preset_id.clone());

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

    let preset_picker = if s.presets.is_empty() {
        text(s.t("onboardingNoPresets"))
            .key("onboarding-no-presets")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()
    } else {
        let mut group = col()
            .key("onboarding-presets")
            .role("radiogroup")
            .label(legend.clone())
            .w_full()
            .gap(SPACE_3);
        for preset in &s.presets {
            let id = preset.id.clone();
            let id_key = format!("onboarding-preset-option-{}", ui::key_part(&preset.id));
            let cmd_line = preset_logic::preset_command_line(preset);
            let desc = preset
                .description
                .clone()
                .filter(|d| !d.trim().is_empty())
                .map(|d| format!("{d}\n{cmd_line}"))
                .unwrap_or(cmd_line);
            let selected = selected_id == preset.id;
            let title = format!("{} ({})", preset.name, preset.id);
            group = group.child(mode_card(
                p,
                &id_key,
                title,
                desc,
                selected,
                move |s: &mut State, _tx: &mut Tx| {
                    s.onboarding.preset_id = id.clone();
                },
            ));
        }
        group
    };

    let mut step = col()
        .key("onboarding-step-body")
        .w_full()
        .gap(SPACE_4)
        .child(
            col()
                .key("onboarding-presets-field")
                .w_full()
                .gap(6.0)
                .child(text(legend).key("label").font(theme::label()).color(p.text))
                .child(
                    text(hint)
                        .key("field-hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                )
                .child(preset_picker),
        );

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
        .map(|preset| format!("{} ({})", preset.name, preset.id))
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
            "review-preset",
            preset_label,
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
