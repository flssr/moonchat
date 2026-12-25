//! Editor drawer for creating, editing and copying presets.

use crate::actions;
use crate::forms::PresetMode;
use crate::logic::preset::{self as preset_logic, PresetField};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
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

pub(super) fn preset_drawer(s: &State, p: &Palette, _overlays: &mut Vec<El>) -> El {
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
        .child(description_field)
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

    let advanced_title = s.t("presetAdvanced");
    let advanced_hint = s.t("presetAdvancedHint");
    body = body.child(advanced_toggle(
        p,
        &advanced_title,
        &advanced_hint,
        form.details_open,
    ));
    if form.details_open {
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
        let advanced = col()
            .key("preset-advanced-body")
            .w_full()
            .gap(SPACE_3)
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
                    s.preset_form.allow_in_band_fallback = !s.preset_form.allow_in_band_fallback;
                },
            ));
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
