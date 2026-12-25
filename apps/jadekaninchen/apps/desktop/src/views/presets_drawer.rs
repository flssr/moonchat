//! Editor drawer for creating, editing and copying presets.

use crate::actions;
use crate::forms::PresetMode;
use crate::logic::preset::{self as preset_logic, PresetField};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Cursor, El, Tx, TxHandler};

macro_rules! drawer_field {
    ($p:expr, $label:expr, $hint:expr, $err:expr, $key:literal, $field_key:literal, $edit:expr, $access:expr, $ph:expr) => {
        ui::field(
            $p,
            $label,
            $hint,
            $err,
            ui::text_input_control($p, $key, $edit, $access, $ph, false, ()),
        )
        .key($field_key)
    };
}

fn advanced_toggle(p: &Palette, title: &str, hint: &str, open: bool) -> El {
    let label = format!("{title} · {hint}");
    row()
        .key("preset-advanced-toggle")
        .role("button")
        .label(&label)
        .expanded(open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h_fit()
        .padding(SPACE_3)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .focus_ring(2.0, 2.0, p.focus)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .on_press(TxHandler::new(|s: &mut State, _: &mut Tx| {
            s.preset_form.details_open = !s.preset_form.details_open;
        }))
        .child(
            ui::icon_colored(
                if open { "chevron-up" } else { "chevron-down" },
                16.0,
                p.text_secondary,
            )
            .key("chevron"),
        )
        .child(
            col()
                .key("text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(
                    text(title)
                        .key("title")
                        .font(theme::label())
                        .color(p.text)
                        .a11y_hidden(),
                )
                .child(
                    text(hint)
                        .key("hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap()
                        .a11y_hidden(),
                ),
        )
}

fn numeric_cell(key: &str, field: El) -> El {
    col().key(key).grow(1.0).shrink().min_w(0.0).child(field)
}

pub(super) fn preset_drawer(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let form = &s.preset_form;
    let draft = form.to_draft();
    let errors: Vec<preset_logic::PresetFieldError> = if form.show_errors {
        preset_logic::preset_errors(&draft)
    } else {
        Vec::new()
    };
    let error_for = |field: PresetField| -> Option<String> {
        errors
            .iter()
            .find(|entry| entry.field == field)
            .map(|entry| s.t(entry.message_key))
    };
    let title = match form.mode {
        PresetMode::New => s.t("presetDrawerNew"),
        PresetMode::Edit => s.t("presetDrawerEdit"),
        PresetMode::Copy => s.t("presetDrawerCopy"),
    };
    let is_edit = form.mode == PresetMode::Edit;

    let id_input = ui::text_input_control(
        p,
        "preset-id",
        &form.id,
        |s: &mut State| &mut s.preset_form.id,
        "my-acp",
        false,
        (),
    )
    .read_only(is_edit)
    .disabled(is_edit)
    .dim(if is_edit { 0.7 } else { 1.0 });
    let id_field = ui::field(
        p,
        &s.t("presetId"),
        Some(&s.t("presetIdHint")),
        error_for(PresetField::Id).as_deref(),
        id_input,
    )
    .key("preset-id-field");
    let name_field = drawer_field!(
        p,
        &s.t("presetName"),
        None,
        error_for(PresetField::Name).as_deref(),
        "preset-name",
        "preset-name-field",
        &form.name,
        |s: &mut State| &mut s.preset_form.name,
        ""
    );

    let type_options = vec![
        (
            preset_logic::PresetType::Acp.as_str().to_string(),
            s.t("presetGroupAcp"),
        ),
        (
            preset_logic::PresetType::DirectLlm.as_str().to_string(),
            s.t("presetGroupDirectLlm"),
        ),
    ];
    let type_label = match draft.r#type {
        preset_logic::PresetType::Acp => s.t("presetGroupAcp"),
        preset_logic::PresetType::DirectLlm => s.t("presetGroupDirectLlm"),
    };
    let type_select = ui::select_field(
        p,
        "preset-type-select",
        &type_label,
        s.preset_type_open,
        &type_options,
        |s: &mut State, _: &mut Tx| s.preset_type_open = !s.preset_type_open,
        |s: &mut State, _: &mut Tx, id: &str| s.preset_form.preset_type = id.to_string(),
        |s: &mut State, _: &mut Tx| s.preset_type_open = false,
        overlays,
    );
    let type_field = ui::field(
        p,
        &s.t("presetType"),
        Some(&s.t("presetTypeHint")),
        None,
        type_select,
    )
    .key("preset-type-field");
    let description_field = drawer_field!(
        p,
        &s.t("presetDesc"),
        None,
        None,
        "preset-description",
        "preset-description-field",
        &form.description,
        |s: &mut State| &mut s.preset_form.description,
        ""
    );

    let mut body = col()
        .key("preset-form")
        .w_full()
        .gap(SPACE_4)
        .child(id_field)
        .child(name_field)
        .child(type_field)
        .child(description_field);

    if draft.r#type == preset_logic::PresetType::Acp {
        body = body
            .child(drawer_field!(
                p,
                &s.t("presetCommand"),
                None,
                error_for(PresetField::Command).as_deref(),
                "preset-command",
                "preset-command-field",
                &form.command,
                |s: &mut State| &mut s.preset_form.command,
                &s.t("presetCommandPlaceholder")
            ))
            .child(drawer_field!(
                p,
                &s.t("presetArgs"),
                Some(&s.t("presetArgsHint")),
                None,
                "preset-args",
                "preset-args-field",
                &form.args,
                |s: &mut State| &mut s.preset_form.args,
                &s.t("presetArgsPlaceholder")
            ))
            .child(drawer_field!(
                p,
                &s.t("presetAcpModel"),
                Some(&s.t("presetAcpModelHint")),
                None,
                "preset-acp-model",
                "preset-acp-model-field",
                &form.acp_model,
                |s: &mut State| &mut s.preset_form.acp_model,
                "provider/model-id"
            ));
    } else {
        body = body
            .child(drawer_field!(
                p,
                &s.t("presetBaseUrl"),
                None,
                error_for(PresetField::BaseUrl).as_deref(),
                "preset-base-url",
                "preset-base-url-field",
                &form.base_url,
                |s: &mut State| &mut s.preset_form.base_url,
                "https://api.deepseek.com/v1"
            ))
            .child(drawer_field!(
                p,
                &s.t("presetModel"),
                None,
                error_for(PresetField::Model).as_deref(),
                "preset-model",
                "preset-model-field",
                &form.model,
                |s: &mut State| &mut s.preset_form.model,
                "deepseek-chat"
            ));
    }

    let advanced_title = s.t("presetAdvanced");
    let advanced_hint = s.t("presetAdvancedHint");
    body = body.child(advanced_toggle(
        p,
        &advanced_title,
        &advanced_hint,
        form.details_open,
    ));
    if form.details_open {
        let mut advanced = col().key("preset-advanced-body").w_full().gap(SPACE_3);
        if draft.r#type == preset_logic::PresetType::Acp {
            let warning = row()
                .key("preset-pass-env-warning")
                .w_full()
                .gap(SPACE_2)
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(p.warn_soft)
                .border(1.0, p.warn_border)
                .child(ui::icon_colored("alert", 16.0, p.warn).key("icon"))
                .child(
                    text(s.t("presetPassEnvWarning"))
                        .key("text")
                        .font(theme::small())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                );
            let extra_env_label = s.t("presetExtraEnv");
            let extra_env = ui::textarea_control(
                p,
                "preset-extra-env",
                &form.extra_env,
                |s: &mut State| &mut s.preset_form.extra_env,
                &extra_env_label,
                "OLLAMA_HOST=http://127.0.0.1:11434",
                88.0,
                true,
                (),
            );
            advanced = advanced
                .child(warning)
                .child(drawer_field!(
                    p,
                    &s.t("presetCwd"),
                    Some(&s.t("presetCwdHint")),
                    None,
                    "preset-cwd",
                    "preset-cwd-field",
                    &form.cwd,
                    |s: &mut State| &mut s.preset_form.cwd,
                    &s.t("presetCwdPlaceholder")
                ))
                .child(drawer_field!(
                    p,
                    &s.t("presetPassEnv"),
                    Some(&s.t("presetPassEnvHint")),
                    None,
                    "preset-pass-env",
                    "preset-pass-env-field",
                    &form.pass_env,
                    |s: &mut State| &mut s.preset_form.pass_env,
                    "OPENAI_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY"
                ))
                .child(
                    ui::field(
                        p,
                        &s.t("presetExtraEnv"),
                        Some(&s.t("presetExtraEnvHint")),
                        None,
                        extra_env,
                    )
                    .key("preset-extra-env-field"),
                )
                .child(
                    row()
                        .key("preset-timeouts-row")
                        .w_full()
                        .gap(SPACE_4)
                        .child(numeric_cell(
                            "preset-idle-cell",
                            drawer_field!(
                                p,
                                &s.t("presetIdleTimeout"),
                                None,
                                error_for(PresetField::Timeout).as_deref(),
                                "preset-idle-timeout",
                                "preset-idle-timeout-field",
                                &form.idle_timeout_ms,
                                |s: &mut State| &mut s.preset_form.idle_timeout_ms,
                                "45000"
                            ),
                        ))
                        .child(numeric_cell(
                            "preset-total-cell",
                            drawer_field!(
                                p,
                                &s.t("presetTotalTimeout"),
                                None,
                                error_for(PresetField::Timeout).as_deref(),
                                "preset-total-timeout",
                                "preset-total-timeout-field",
                                &form.total_timeout_ms,
                                |s: &mut State| &mut s.preset_form.total_timeout_ms,
                                "180000"
                            ),
                        )),
                )
                .child(ui::switch_setting_row(
                    p,
                    "preset-allow-in-band",
                    &s.t("presetInBandFallback"),
                    None,
                    form.allow_in_band_fallback,
                    true,
                    |s: &mut State, _: &mut Tx| {
                        s.preset_form.allow_in_band_fallback =
                            !s.preset_form.allow_in_band_fallback;
                    },
                ));
        } else {
            let has_api_key = if form.mode == PresetMode::Edit {
                s.presets
                    .iter()
                    .find(|preset| preset.id == draft.id)
                    .map(|preset| preset.has_api_key)
                    .unwrap_or(false)
            } else {
                false
            };
            let stored_label = s.t("secretStored");
            let missing_label = s.t("secretMissing");
            let mut key_head = row()
                .key("preset-api-key-head")
                .w_full()
                .center_y()
                .gap(SPACE_2)
                .child(
                    text(s.t("presetApiKey"))
                        .key("name")
                        .font(theme::label())
                        .color(p.text),
                )
                .child(
                    ui::badge(
                        p,
                        if has_api_key {
                            &stored_label
                        } else {
                            &missing_label
                        },
                        if has_api_key {
                            BadgeTone::Success
                        } else {
                            BadgeTone::Warn
                        },
                    )
                    .key("preset-api-key-badge"),
                )
                .child(el().key("spacer").grow(1.0).shrink());
            if form.api_key_replacing {
                key_head = key_head.child(ui::button(
                    p,
                    "preset-api-key-cancel",
                    &s.t("secretCancelReplace"),
                    ButtonVariant::Secondary,
                    ButtonSize::Sm,
                    true,
                    |s: &mut State, _: &mut Tx| {
                        s.preset_form.api_key_replacing = false;
                        s.preset_form.api_key.replace_text("");
                    },
                ));
            } else {
                key_head = key_head.child(ui::button(
                    p,
                    "preset-api-key-replace",
                    &s.t("secretReplace"),
                    ButtonVariant::Secondary,
                    ButtonSize::Sm,
                    true,
                    |s: &mut State, _: &mut Tx| {
                        s.preset_form.api_key_replacing = true;
                        s.preset_form.api_key.replace_text("");
                    },
                ));
            }
            let mut key_col = col()
                .key("preset-api-key-row")
                .w_full()
                .gap(SPACE_2)
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(p.surface)
                .border(1.0, p.border)
                .child(key_head);
            if form.api_key_replacing {
                let key_input = ui::text_input_control(
                    p,
                    "preset-api-key-input",
                    &form.api_key,
                    |s: &mut State| &mut s.preset_form.api_key,
                    &s.t("secretNewPlaceholder"),
                    true,
                    (),
                )
                .label(s.t("presetApiKey"));
                key_col = key_col.child(key_input).child(
                    text(s.t("presetApiKeyHint"))
                        .key("preset-api-key-input-hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                );
            } else {
                let hint = if has_api_key {
                    s.t("presetApiKeyHint")
                } else {
                    s.t("secretNoValueHint")
                };
                key_col = key_col.child(
                    text(&hint)
                        .key("preset-api-key-hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                );
            }
            advanced = advanced
                .child(drawer_field!(
                    p,
                    &s.t("presetApiKeyEnv"),
                    Some(&s.t("presetApiKeyEnvHint")),
                    None,
                    "preset-api-key-env",
                    "preset-api-key-env-field",
                    &form.api_key_env,
                    |s: &mut State| &mut s.preset_form.api_key_env,
                    "JADEKANINCHEN_LLM_API_KEY"
                ))
                .child(key_col)
                .child(drawer_field!(
                    p,
                    &s.t("presetTimeout"),
                    None,
                    error_for(PresetField::Timeout).as_deref(),
                    "preset-timeout",
                    "preset-timeout-field",
                    &form.timeout_ms,
                    |s: &mut State| &mut s.preset_form.timeout_ms,
                    "45000"
                ));
        }
        body = body.child(advanced);
    }

    if !form.error.is_empty() {
        body = body.child(
            text(&form.error)
                .key("preset-form-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }

    let footer = if form.confirm_close {
        ui::inline_confirm(
            p,
            &s.t("presetDiscardConfirm"),
            &s.t("presetDiscardLeave"),
            &s.t("presetDiscardStay"),
            false,
            false,
            |s: &mut State, _: &mut Tx| actions::discard_close_preset(s),
            |s: &mut State, _: &mut Tx| actions::cancel_close_preset(s),
        )
    } else {
        let status = if actions::preset_form_is_dirty(s) {
            row()
                .key("preset-footer-status")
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
                        .key("preset-unsaved-label")
                        .font(theme::label())
                        .color(p.text),
                )
        } else {
            row()
                .key("preset-footer-status")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .center_y()
                .child(
                    text(s.t("presetDrawerHint"))
                        .key("preset-drawer-hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                )
        };
        let save_btn = if form.saving {
            let busy = s.t("busy");
            let spin = crate::ui::feedback::spinner_colored(
                14.0,
                p.text_inverse.alpha(0.35),
                p.text_inverse,
            )
            .key("spinner");
            let label = text(&busy)
                .key("label")
                .font(theme::label())
                .color(p.text_inverse)
                .a11y_hidden();
            ui::button_children(
                p,
                "preset-save",
                &busy,
                vec![spin, label],
                ButtonVariant::Primary,
                ButtonSize::Sm,
                false,
                |_: &mut State, _: &mut Tx| {},
            )
        } else {
            ui::button(
                p,
                "preset-save",
                &s.t("presetSave"),
                ButtonVariant::Primary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| actions::save_preset(s),
            )
        };
        row()
            .key("preset-footer-bar")
            .w_full()
            .gap(SPACE_3)
            .center_y()
            .child(status)
            .child(ui::button(
                p,
                "preset-cancel",
                &s.t("cancel"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !form.saving,
                |s: &mut State, _: &mut Tx| actions::request_close_preset(s),
            ))
            .child(save_btn)
    };

    ui::drawer(
        p,
        "preset-drawer",
        &title,
        |s: &mut State, _: &mut Tx| actions::request_close_preset(s),
        460.0,
        body,
        Some(footer),
    )
}
