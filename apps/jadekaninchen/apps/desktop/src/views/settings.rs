//! Settings view: General / Desktop / Runtime / Cost tabs with a sticky save bar.
use super::settings_panels::{desktop_panel, general_panel, runtime_panel};
use crate::actions;
use crate::forms::SettingsTab;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_5, SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::tok::TextStyle;
use rune::{col, el, row, text, Color, Cursor, El, ScrollSpec, Tx, TxHandler};

fn tab_id(tab: SettingsTab) -> &'static str {
    match tab {
        SettingsTab::General => "general",
        SettingsTab::Desktop => "desktop",
        SettingsTab::Runtime => "runtime",
        SettingsTab::Cost => "cost",
    }
}

fn parse_settings_tab(id: &str) -> Option<SettingsTab> {
    match id {
        "general" => Some(SettingsTab::General),
        "desktop" => Some(SettingsTab::Desktop),
        "runtime" => Some(SettingsTab::Runtime),
        "cost" => Some(SettingsTab::Cost),
        _ => None,
    }
}

pub(super) fn line(key: &str, message: String, role: &'static str, tone: Color) -> El {
    text(message)
        .key(key)
        .role(role)
        .font(theme::small())
        .color(tone)
        .wrap()
}

/// Entry point for the settings page.
pub fn settings_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let dirty = s
        .config
        .as_ref()
        .map(|config| s.settings.is_dirty(config, s.locale))
        .unwrap_or(false);
    let mut inner = col()
        .key("settings-inner")
        .w_full()
        .max_w(860.0)
        .self_center()
        .gap(SPACE_4)
        .child(settings_header(s, p, dirty))
        .child(settings_tabs(s, p));

    if s.pending_nav.is_some() && dirty {
        inner = inner.child(ui::inline_confirm(
            p,
            &s.t("settingsLeaveConfirm"),
            &s.t("settingsLeaveDiscard"),
            &s.t("settingsLeaveStay"),
            false,
            false,
            |s: &mut State, _tx: &mut Tx| actions::resolve_pending(s, true),
            |s: &mut State, _tx: &mut Tx| actions::resolve_pending(s, false),
        ));
    }

    let panel = if s.config.is_none() {
        settings_loading(s, p)
    } else {
        match s.settings.tab {
            SettingsTab::General => general_panel(s, p, overlays),
            SettingsTab::Desktop => desktop_panel(s, p),
            SettingsTab::Runtime => runtime_panel(s, p),
            SettingsTab::Cost => super::settings_cost::cost_panel(s, p),
        }
    };
    inner = inner.child(
        col()
            .key("settings-panel")
            .role("tabpanel")
            .w_full()
            .gap(SPACE_4)
            .child(panel),
    );

    let show_sticky = (dirty || s.settings.saving)
        && matches!(s.settings.tab, SettingsTab::General | SettingsTab::Runtime);
    if show_sticky {
        inner = inner.child(sticky_bar(s, p));
    } else if !s.settings.notice.is_empty() {
        inner = inner.child(line(
            "settings-notice",
            s.settings.notice.clone(),
            "status",
            p.success,
        ));
    }
    if !s.settings.error.is_empty() {
        inner = inner.child(line(
            "settings-error",
            s.settings.error.clone(),
            "alert",
            p.danger,
        ));
    }

    col()
        .key("settings-view")
        .w_full()
        .h_full()
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .padding(SPACE_6)
        .child(inner)
}

fn settings_header(s: &State, p: &Palette, dirty: bool) -> El {
    let heading = col()
        .key("settings-heading")
        .grow(1.0)
        .shrink()
        .gap(SPACE_1)
        .child(
            text(s.t("settingsPageTitle"))
                .key("settings-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text),
        )
        .child(
            text(s.t("settingsPageDesc"))
                .key("settings-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    let mut head = row()
        .key("settings-head")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(heading);
    if dirty {
        let badge =
            ui::badge(p, &s.t("settingsUnsaved"), BadgeTone::Warn).key("settings-dirty-badge");
        head = head.child(badge);
    }
    head
}

fn settings_tabs(s: &State, p: &Palette) -> El {
    let mut bar = row()
        .key("settings-tabs")
        .role("tablist")
        .w_full()
        .gap(SPACE_2)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .focus_group()
        .focus_follows();
    for tab in SettingsTab::ALL {
        let id = tab_id(tab);
        let active = s.settings.tab == tab;
        let tab_dirty = s
            .config
            .as_ref()
            .map(|config| s.settings.is_tab_dirty(config, tab, s.locale))
            .unwrap_or(false);
        let label = s.t(tab.label_key());
        let id_owned = id.to_string();
        let font = TextStyle::new(13.0, if active { 600.0 } else { 500.0 }).lh(18.0);
        let mut item = row()
            .key(format!("settings-tab-{id}"))
            .role("tab")
            .label(label.clone())
            .checked(active)
            .focus_selected(active)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .h(36.0)
            .px(SPACE_3)
            .gap(6.0)
            .center_y()
            .radius(RADIUS_SM)
            .fill(Color::TRANSPARENT)
            .hover_fill(if active { Color::TRANSPARENT } else { p.hover })
            .press_fill(p.active)
            .border_sides(
                [0.0, 0.0, if active { 2.0 } else { 0.0 }, 0.0],
                if active { p.accent } else { Color::TRANSPARENT },
            )
            .focus_ring(2.0, -2.0, p.focus)
            .on_press(TxHandler::new(move |s: &mut State, _tx: &mut Tx| {
                if let Some(tab) = parse_settings_tab(&id_owned) {
                    actions::request_settings_tab(s, tab);
                }
            }))
            .child(
                text(label)
                    .key("label")
                    .font(font)
                    .color(if active {
                        p.accent_text
                    } else {
                        p.text_secondary
                    })
                    .a11y_hidden(),
            );
        if tab_dirty {
            let dot = el()
                .key("dot")
                .size(6.0, 6.0)
                .radius(3.0)
                .fill(p.warn)
                .a11y_hidden();
            item = item.description(s.t("settingsUnsaved")).child(dot);
        }
        bar = bar.child(item);
    }
    bar
}

fn settings_loading(s: &State, p: &Palette) -> El {
    let mut loading = col()
        .key("settings-loading")
        .role("status")
        .label(s.t("loadingWorkspace"))
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_5)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border);
    for _ in 0..4 {
        loading = loading.child(ui::skeleton(p, 10.0, 34.0).w_frac(1.0));
    }
    loading
}

fn sticky_bar(s: &State, p: &Palette) -> El {
    let saving = s.settings.saving;
    let mut status = row()
        .key("settings-sticky-status")
        .grow(1.0)
        .shrink()
        .gap(SPACE_2)
        .center_y()
        .child(el().size(8.0, 8.0).radius(4.0).fill(p.warn).a11y_hidden())
        .child(
            text(s.t("settingsUnsaved"))
                .key("settings-sticky-label")
                .font(theme::label())
                .color(p.text),
        );
    if !s.settings.notice.is_empty() {
        status = status.child(line(
            "settings-sticky-notice",
            s.settings.notice.clone(),
            "status",
            p.success,
        ));
    }
    let discard = ui::button(
        p,
        "settings-discard",
        &s.t("settingsDiscard"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !saving,
        |s: &mut State, _tx: &mut Tx| actions::discard_settings_draft(s),
    );
    let save_label = s.t("save");
    let save = if saving {
        let spinner = ui::spinner(p, 14.0).key("spinner");
        let label = text(s.t("busy"))
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "settings-save",
            &save_label,
            vec![spinner, label],
            ButtonVariant::Primary,
            ButtonSize::Sm,
            false,
            |s: &mut State, _tx: &mut Tx| actions::save_settings(s),
        )
    } else {
        ui::button(
            p,
            "settings-save",
            &save_label,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::save_settings(s),
        )
    };
    row()
        .key("settings-sticky-bar")
        .role("region")
        .label(s.t("settingsUnsaved"))
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(4.0, 12.0, p.shadow_strong)
        .sticky_bottom(12.0)
        .child(status)
        .child(
            row()
                .key("settings-sticky-actions")
                .gap(SPACE_2)
                .shrink()
                .child(discard)
                .child(save),
        )
}
