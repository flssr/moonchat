//! Dual-pane Harness workbench: brand sidebar on the left, brand-specific
//! configuration panel on the right.

use super::harness_panel::harness_detail_pane;
use crate::actions;
use crate::forms::HarnessFormMode;
use crate::logic::harness::{self as harness_logic, AvailabilityTone, DEFAULT_HARNESS_ID};
use crate::model::PresetItem;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_FULL, RADIUS_LG, RADIUS_MD, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_5,
    SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Cursor, El, ScrollSpec, Tx};

fn status_dot_color(p: &Palette, availability: &str) -> Color {
    match harness_logic::availability_tone(availability) {
        AvailabilityTone::Success => p.success,
        AvailabilityTone::Warn => p.warn,
        AvailabilityTone::Danger => p.danger,
        AvailabilityTone::Neutral => p.text_tertiary,
    }
}

fn workbench_header(s: &State, p: &Palette) -> El {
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
        .gap(SPACE_3)
        .center_y()
        .child(text_col)
        .child(ui::button_with_icon(
            p,
            "harness-probe-all",
            "refresh",
            &s.t(if s.harness_probing {
                "harnessProbing"
            } else {
                "harnessRescan"
            }),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !s.harness_probing,
            |s: &mut State, _: &mut Tx| actions::probe_harnesses(s, None, false),
        ))
        .child(ui::button_with_icon(
            p,
            "harness-new-custom",
            "plus",
            &s.t("harnessAddCustom"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| actions::start_new_custom_harness(s),
        ))
}

fn sidebar_item(
    s: &State,
    p: &Palette,
    profile: &PresetItem,
    selected: bool,
    is_default: bool,
) -> El {
    let brand = harness_logic::normalize_brand(profile);
    let avail = s
        .harness_probes
        .get(&profile.id)
        .map(|r| r.availability.as_str())
        .unwrap_or("unknown");
    let dot_color = status_dot_color(p, avail);
    let status_text = s.t(harness_logic::availability_label_key(avail));
    let usage = actions::preset_usage(s, &profile.id);
    let meta_text = format!(
        "{status_text} · {}",
        s.tf("harnessUsageShort", &[("count", &usage.to_string())])
    );

    let id = profile.id.clone();
    let key = format!("harness-item-{}", ui::key_part(&profile.id));
    let mut name_row = row().key("top").w_full().gap(6.0).center_y().child(
        text(&profile.name)
            .key("name")
            .font(theme::label())
            .color(if selected { p.accent_text } else { p.text })
            .grow(1.0)
            .shrink()
            .truncate()
            .a11y_hidden(),
    );
    if is_default {
        name_row = name_row.child(
            ui::badge(p, &s.t("harnessDefaultShort"), BadgeTone::Accent)
                .key("default")
                .a11y_hidden(),
        );
    }

    row()
        .key(key)
        .role("button")
        .label(format!("{} · {}", profile.name, meta_text))
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .padding(SPACE_2 + 2.0)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_MD)
        .fill(if selected {
            p.accent_soft
        } else {
            Color::TRANSPARENT
        })
        .border(
            1.0,
            if selected {
                p.accent.alpha(0.35)
            } else {
                Color::TRANSPARENT
            },
        )
        .hover_fill(if selected { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .focus_ring(2.0, -1.0, p.focus)
        .on_press(move |s: &mut State, _: &mut Tx| actions::select_harness_profile(s, &id))
        .child(
            ui::icon_colored(
                harness_logic::brand_icon_name(&brand),
                18.0,
                if selected { p.accent } else { p.text_secondary },
            )
            .key("brand-icon"),
        )
        .child(
            col()
                .key("info")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(name_row)
                .child(
                    row()
                        .key("meta")
                        .w_full()
                        .gap(6.0)
                        .center_y()
                        .child(
                            el().key("dot")
                                .size(7.0, 7.0)
                                .radius(RADIUS_FULL)
                                .fill(dot_color)
                                .a11y_hidden(),
                        )
                        .child(
                            text(meta_text)
                                .key("status")
                                .font(theme::small())
                                .color(p.text_secondary)
                                .truncate()
                                .a11y_hidden(),
                        ),
                ),
        )
}

fn sidebar(s: &State, p: &Palette) -> El {
    let default_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or(DEFAULT_HARNESS_ID);
    let (builtins, customs) = harness_logic::partition_workspace_profiles(&s.presets);
    let is_selected_mode = s.harness_form.mode == HarnessFormMode::Selected;

    let mut list = col()
        .key("harness-sidebar")
        .w(248.0)
        .shrink()
        .gap(SPACE_3)
        .padding(SPACE_3)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow);

    let mut builtin_col = col().key("harness-builtins").w_full().gap(4.0).child(
        text(s.t("harnessGroupBuiltin"))
            .key("title")
            .font(theme::caption())
            .color(p.text_tertiary)
            .px(6.0)
            .py(2.0),
    );
    for profile in builtins {
        let selected = is_selected_mode && s.selected_harness_id == profile.id;
        builtin_col = builtin_col.child(sidebar_item(
            s,
            p,
            profile,
            selected,
            profile.id == default_id,
        ));
    }
    list = list.child(builtin_col);

    if !customs.is_empty() || !is_selected_mode {
        list = list.child(
            el().key("divider")
                .w_full()
                .h(1.0)
                .fill(p.border)
                .a11y_hidden(),
        );
        let mut custom_col = col().key("harness-customs").w_full().gap(4.0).child(
            text(s.tf(
                "harnessGroupCustom",
                &[("count", &customs.len().to_string())],
            ))
            .key("title")
            .font(theme::caption())
            .color(p.text_tertiary)
            .px(6.0)
            .py(2.0),
        );
        for profile in customs {
            let selected = is_selected_mode && s.selected_harness_id == profile.id;
            custom_col = custom_col.child(sidebar_item(
                s,
                p,
                profile,
                selected,
                profile.id == default_id,
            ));
        }
        list = list.child(custom_col);
    }
    list
}

pub fn presets_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let body = if s.presets.is_empty() && s.harness_form.mode == HarnessFormMode::Selected {
        col()
            .key("preset-empty")
            .w_full()
            .items_center()
            .gap(SPACE_3)
            .padding(SPACE_6)
            .radius(RADIUS_LG)
            .fill(p.surface)
            .border(1.0, p.border)
            .child(
                text(s.t("presetEmptyTitle"))
                    .key("preset-empty-title")
                    .font(theme::title())
                    .color(p.text),
            )
            .child(
                text(s.t("presetEmptyDesc"))
                    .key("preset-empty-desc")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            )
    } else {
        row()
            .key("harness-workbench")
            .w_full()
            .gap(SPACE_4)
            .items_start()
            .child(sidebar(s, p))
            .child(
                col()
                    .key("harness-detail-pane")
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
                    .child(harness_detail_pane(s, p, overlays)),
            )
    };

    let content = col()
        .key("presets-inner")
        .w_full()
        .max_w(1040.0)
        .self_center()
        .padding(SPACE_5)
        .gap(SPACE_5)
        .child(workbench_header(s, p))
        .child(body);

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
