//! Presets list view and editor drawer.

use crate::actions;
use crate::format::format_number;
use crate::forms::PresetMode;
use crate::logic::preset::{self as preset_logic, PresetField};
use crate::model::PresetItem;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_6,
    SPACE_8,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Cursor, El, ScrollSpec, Tx, TxHandler};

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

fn presets_header(s: &State, p: &Palette) -> El {
    let text_col = col()
        .key("presets-header-text")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(SPACE_1)
        .child(
            text(&s.t("navPresets"))
                .key("presets-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text),
        )
        .child(
            text(&s.t("presetsDesc"))
                .key("presets-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    row()
        .key("presets-header")
        .w_full()
        .gap(SPACE_4)
        .center_y()
        .child(text_col)
        .child(ui::button_with_icon(
            p,
            "preset-new",
            "plus",
            &s.t("presetAdd"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::open_preset_new(s),
        ))
}

fn notice_callout(p: &Palette, message: &str, warn: bool) -> El {
    let (bg, border, fg, icon_name) = if warn {
        (p.warn_soft, p.warn_border, p.warn, "alert")
    } else {
        (p.success_soft, p.success_border, p.success, "check-circle")
    };
    row()
        .key("preset-notice")
        .role("status")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(bg)
        .border(1.0, border)
        .child(ui::icon_colored(icon_name, 16.0, fg).key("icon"))
        .child(
            text(message)
                .key("preset-notice-text")
                .font(theme::small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        )
}

fn empty_state(s: &State, p: &Palette) -> El {
    col()
        .key("preset-empty")
        .w_full()
        .items_center()
        .gap(SPACE_3)
        .padding(SPACE_8)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .child(
            text(&s.t("presetEmptyTitle"))
                .key("preset-empty-title")
                .role("heading")
                .level(2)
                .font(theme::title())
                .color(p.text),
        )
        .child(
            col().key("preset-empty-text").max_w(440.0).child(
                text(&s.t("presetEmptyDesc"))
                    .key("preset-empty-desc")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            ),
        )
        .child(ui::button_with_icon(
            p,
            "preset-empty-add",
            "plus",
            &s.t("presetEmptyAdd"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::open_preset_new(s),
        ))
}

fn group_slug(kind: preset_logic::PresetType) -> &'static str {
    match kind {
        preset_logic::PresetType::Acp => "acp",
        preset_logic::PresetType::DirectLlm => "direct-llm",
    }
}

fn preset_row(s: &State, p: &Palette, preset: &PresetItem) -> El {
    let id_part = crate::ui::key_part(&preset.id);
    let row_key = format!("preset-row-{id_part}");
    if s.preset_confirming_delete.as_deref() == Some(preset.id.as_str()) {
        let used_by = actions::preset_usage(s, &preset.id);
        let count_text = used_by.to_string();
        let message = if used_by > 0 {
            s.tf(
                "presetDeleteConfirmCount",
                &[("name", &preset.name), ("count", &count_text)],
            )
        } else {
            s.tf("presetDeleteConfirmUnused", &[("name", &preset.name)])
        };
        let id_owned = preset.id.clone();
        return col()
            .key(row_key)
            .w_full()
            .padding(SPACE_4)
            .radius(RADIUS_LG)
            .fill(p.surface)
            .border(1.0, p.danger_border)
            .shadow(1.0, 2.0, p.shadow)
            .child(ui::inline_confirm(
                p,
                &message,
                &s.t("presetDeleteAction"),
                &s.t("cancel"),
                true,
                false,
                move |s: &mut State, _: &mut Tx| actions::confirm_delete_preset(s, &id_owned),
                |s: &mut State, _: &mut Tx| actions::cancel_delete_preset(s),
            ));
    }

    let used_by = actions::preset_usage(s, &preset.id);
    let count_text = format_number(used_by as f64, s.locale);
    let usage_badge = ui::badge(
        p,
        &s.tf("presetUsage", &[("count", &count_text)]),
        if used_by > 0 {
            BadgeTone::Success
        } else {
            BadgeTone::Neutral
        },
    )
    .key(format!("preset-usage-{id_part}"));
    let description = preset
        .description
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| preset.id.clone());
    let command = preset_logic::preset_command_line(preset);
    let edit_id = preset.id.clone();
    let copy_id = preset.id.clone();
    let delete_id = preset.id.clone();

    let actions_row = row()
        .key(format!("preset-actions-{id_part}"))
        .shrink()
        .center_y()
        .gap(SPACE_2)
        .child(usage_badge)
        .child(ui::button(
            p,
            &format!("preset-edit-{id_part}"),
            &s.t("edit"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| actions::open_preset_edit(s, &edit_id),
        ))
        .child(ui::button(
            p,
            &format!("preset-copy-{id_part}"),
            &s.t("presetCopy"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| actions::open_preset_copy(s, &copy_id),
        ))
        .child(ui::button(
            p,
            &format!("preset-delete-{id_part}"),
            &s.t("delete"),
            ButtonVariant::Danger,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| actions::request_delete_preset(s, &delete_id),
        ));

    col()
        .key(row_key)
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_4)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .child(
            row()
                .key("preset-row-top")
                .w_full()
                .gap(SPACE_3)
                .center_y()
                .child(
                    col()
                        .key("preset-info")
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .gap(2.0)
                        .child(
                            text(&preset.name)
                                .key(format!("preset-name-{id_part}"))
                                .font(theme::subheading())
                                .color(p.text)
                                .truncate(),
                        )
                        .child(
                            text(&description)
                                .key(format!("preset-desc-{id_part}"))
                                .font(theme::small())
                                .color(p.text_secondary)
                                .truncate(),
                        ),
                )
                .child(actions_row),
        )
        .child(
            row()
                .key("preset-command-row")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    row()
                        .key("preset-command-box")
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .h(30.0)
                        .px(SPACE_2)
                        .center_y()
                        .radius(RADIUS_SM)
                        .fill(p.code_bg)
                        .child(
                            text(&command)
                                .key(format!("preset-command-{id_part}"))
                                .font(theme::mono_small())
                                .color(p.code_text)
                                .truncate(),
                        ),
                )
                .child(ui::copy_button(
                    p,
                    &format!("preset-copy-command-{id_part}"),
                    &command,
                    &s.t("presetCopyCommand"),
                    &s.t("copied"),
                )),
        )
}

fn preset_group_section(
    s: &State,
    p: &Palette,
    group: &preset_logic::PresetGroup,
    items: &[PresetItem],
) -> El {
    let slug = group_slug(group.r#type);
    let count = format_number(items.len() as f64, s.locale);
    let head = col()
        .key(format!("preset-group-head-{slug}"))
        .w_full()
        .gap(SPACE_1)
        .child(
            row()
                .key(format!("preset-group-title-row-{slug}"))
                .gap(SPACE_2)
                .center_y()
                .child(
                    text(&s.t(group.title_key))
                        .key(format!("preset-group-title-{slug}"))
                        .role("heading")
                        .level(2)
                        .font(theme::heading())
                        .color(p.text),
                )
                .child(
                    ui::badge(p, &count, BadgeTone::Neutral)
                        .key(format!("preset-group-count-{slug}")),
                ),
        )
        .child(
            text(&s.t(group.desc_key))
                .key(format!("preset-group-desc-{slug}"))
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    let body = if items.is_empty() {
        row()
            .key(format!("preset-group-empty-{slug}"))
            .w_full()
            .padding(SPACE_4)
            .radius(RADIUS_MD)
            .fill(p.subtle)
            .border(1.0, p.border)
            .child(
                text(&s.t("presetGroupEmpty"))
                    .key("text")
                    .font(theme::small())
                    .color(p.text_tertiary)
                    .wrap(),
            )
    } else {
        col()
            .key(format!("preset-group-list-{slug}"))
            .w_full()
            .gap(SPACE_3)
            .children(items.iter().map(|preset| preset_row(s, p, preset)))
    };
    col()
        .key(format!("preset-group-{slug}"))
        .w_full()
        .gap(SPACE_3)
        .child(head)
        .child(body)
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

fn preset_drawer(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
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
                    text(&s.t("presetPassEnvWarning"))
                        .key("text")
                        .font(theme::small())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                );
            let extra_env = ui::textarea_control(
                p,
                "preset-extra-env",
                &form.extra_env,
                |s: &mut State| &mut s.preset_form.extra_env,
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
                    text(&s.t("presetApiKey"))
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
                .label(&s.t("presetApiKey"));
                key_col = key_col.child(key_input).child(
                    text(&s.t("presetApiKeyHint"))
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
                    text(&s.t("settingsUnsaved"))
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
                    text(&s.t("presetDrawerHint"))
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

pub fn presets_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let groups = preset_logic::group_presets(&s.presets);
    let mut content = col()
        .key("presets-inner")
        .w_full()
        .max_w(1000.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_6)
        .child(presets_header(s, p));
    if let Some((message, warn)) = &s.preset_notice {
        content = content.child(notice_callout(p, message, *warn));
    }
    if !s.preset_error.is_empty() {
        content = content.child(
            text(&s.preset_error)
                .key("preset-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    if s.presets.is_empty() {
        content = content.child(empty_state(s, p));
    } else {
        for group in preset_logic::PRESET_GROUPS {
            let items = match group.r#type {
                preset_logic::PresetType::Acp => groups.acp.as_slice(),
                preset_logic::PresetType::DirectLlm => groups.direct_llm.as_slice(),
            };
            content = content.child(preset_group_section(s, p, &group, items));
        }
    }
    if s.preset_form.open {
        let mut form_overlays = Vec::new();
        let drawer = preset_drawer(s, p, &mut form_overlays);
        overlays.push(drawer);
        overlays.extend(form_overlays);
    }
    col()
        .key("presets-view")
        .role("region")
        .label(&s.t("navPresets"))
        .w_full()
        .h_full()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .items_center()
        .child(content)
}
