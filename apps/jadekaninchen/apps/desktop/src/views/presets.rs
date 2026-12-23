//! Presets list view and editor drawer.

use super::presets_drawer::preset_drawer;
use crate::actions;
use crate::format::format_number;
use crate::logic::preset as preset_logic;
use crate::model::PresetItem;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_6,
    SPACE_8,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, row, text, El, ScrollSpec, Tx};

fn presets_header(s: &State, p: &Palette) -> El {
    let text_col = col()
        .key("presets-header-text")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(SPACE_1)
        .child(
            text(s.t("navPresets"))
                .key("presets-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text),
        )
        .child(
            text(s.t("presetsDesc"))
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
            text(s.t("presetEmptyTitle"))
                .key("preset-empty-title")
                .role("heading")
                .level(2)
                .font(theme::title())
                .color(p.text),
        )
        .child(
            col().key("preset-empty-text").max_w(440.0).child(
                text(s.t("presetEmptyDesc"))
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
                    text(s.t(group.title_key))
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
            text(s.t(group.desc_key))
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
                text(s.t("presetGroupEmpty"))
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
        .label(s.t("navPresets"))
        .w_full()
        .h_full()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .items_center()
        .child(content)
}
