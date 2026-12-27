//! Standalone persona management view: horizontal fence-row card gallery and inner editor.

use super::persona_detail::persona_detail_view;
use crate::actions;
use crate::forms::PersonaSubView;
use crate::model::PersonaItem;
use crate::state::{State, ViewKey};
use crate::theme::{
    self, Palette, RADIUS_FULL, RADIUS_LG, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3,
    SPACE_5, SPACE_6, SPACE_8,
};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{
    col, el, row, text, Align, Color, Cursor, El, PointerPress, ScrollSpec, Side, SurfaceFit, Tx,
};

/// Room under the cards so the horizontal scroll bar never covers a persona name.
const FENCE_BAR_SPACE: f32 = 14.0;

fn empty_no_account(s: &State, p: &Palette) -> El {
    let card = col()
        .key("persona-empty")
        .w_full()
        .max_w(480.0)
        .items_center()
        .gap(SPACE_3)
        .padding(SPACE_8)
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .child(
            text(s.t("personaEmptyNoAccount"))
                .key("persona-empty-text")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(ui::button(
            p,
            "persona-go-connect",
            &s.t("goConnect"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::request_view(s, ViewKey::Overview),
        ));
    col()
        .key("persona")
        .role("region")
        .label(s.t("navPersona"))
        .w_full()
        .h_full()
        .fill(p.bg)
        .center()
        .padding(SPACE_6)
        .child(card)
}

pub(super) fn persona_cover_fill(s: &State, p: &Palette, persona_id: &str, name: &str) -> El {
    let account_id = s.active_account_id();
    let key = actions::persona_cover_key(&account_id, persona_id);
    if let Some((_, img)) = s.persona_covers.get(&key) {
        return el()
            .key("cover-img")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .pixels_fit(img.pixels(), SurfaceFit::Fill)
            .surface_anchor(Align::Center, Align::Start)
            .a11y_hidden();
    }
    let initial = name
        .chars()
        .next()
        .map(|c| c.to_uppercase().to_string())
        .unwrap_or_else(|| "?".to_string());
    col()
        .key("cover-placeholder")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .fill(p.accent_soft)
        .center()
        .a11y_hidden()
        .child(
            text(initial)
                .key("cover-initial")
                .font(rune::TextStyle::new(36.0, 700.0).lh(44.0))
                .color(p.accent_text)
                .a11y_hidden(),
        )
}

#[allow(clippy::too_many_arguments)]
fn persona_slat(
    s: &State,
    p: &Palette,
    persona: &PersonaItem,
    is_active: bool,
    batch_mode: bool,
    is_selected: bool,
    is_menu_target: bool,
    deletable: bool,
    busy: bool,
) -> El {
    let display_name = if persona.name.trim().is_empty() {
        persona.id.clone()
    } else {
        persona.name.clone()
    };
    let label = if is_active {
        format!("{display_name} ({})", s.t("personaCurrent"))
    } else {
        display_name.clone()
    };
    let target_id = persona.id.clone();

    let (border_width, border_color) = if batch_mode && is_selected {
        (2.0, p.danger)
    } else if !batch_mode && is_menu_target {
        (2.0, p.focus)
    } else if is_active {
        (2.0, p.accent)
    } else {
        (1.0, p.border)
    };

    let mut slat = el()
        .key(format!("persona-card-{}", ui::key_part(&persona.id)))
        .label(label)
        .w(148.0)
        .h_full()
        .shrink()
        .radius(14.0)
        .clip_rounded(14.0)
        .fill(p.surface)
        .border(border_width, border_color)
        .focus_ring(2.0, 2.0, p.focus)
        .shadow(1.0, 4.0, p.shadow)
        .child(persona_cover_fill(s, p, &persona.id, &display_name));

    if batch_mode {
        let interactive = deletable && !busy;
        slat = slat
            .role("checkbox")
            .checked(is_selected)
            .focusable(interactive)
            .disabled(!interactive);
        if interactive {
            slat = slat
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .hover_border(if is_selected { p.danger } else { p.focus })
                .hover_brightness(1.03)
                .on_press(move |s: &mut State, _: &mut Tx| {
                    actions::toggle_persona_batch_select(s, &target_id);
                });
        } else {
            slat = slat.dim(0.48);
        }
    } else {
        let menu_target_id = persona.id.clone();
        slat = slat
            .role("button")
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .hover_border(p.focus)
            .hover_scale(1.02)
            .hover_brightness(1.04)
            .on_press(move |s: &mut State, _: &mut Tx| {
                actions::open_persona_card(s, &target_id);
            })
            .on_secondary_press(move |s: &mut State, pos: PointerPress, _: &mut Tx| {
                actions::open_persona_context_menu(s, &menu_target_id, pos.x, pos.y);
            });
    }

    if is_active {
        slat = slat.child(
            row()
                .key("active-pill")
                .absolute(0.0, 10.0)
                .w_full()
                .justify_center()
                .a11y_hidden()
                .child(
                    row()
                        .key("active-pill-inner")
                        .h(22.0)
                        .px(9.0)
                        .gap(5.0)
                        .center_y()
                        .radius(RADIUS_FULL)
                        .fill(if p.dark {
                            p.accent
                        } else {
                            Color::srgb(0x111827).alpha(0.76)
                        })
                        .child(
                            el().key("dot")
                                .size(6.0, 6.0)
                                .radius(3.0)
                                .fill(if p.dark { p.text_inverse } else { p.success })
                                .a11y_hidden(),
                        )
                        .child(
                            text(s.t("personaCurrent"))
                                .key("label")
                                .font(theme::caption())
                                .color(if p.dark { p.text_inverse } else { Color::WHITE })
                                .a11y_hidden(),
                        ),
                ),
        );
    }

    if batch_mode && deletable {
        let mut badge = el()
            .key("batch-check")
            .pin(None, Some(10.0), Some(10.0), None)
            .size(22.0, 22.0)
            .radius(6.0)
            .center()
            .fill(if is_selected {
                p.danger
            } else {
                Color::srgb(0x09090b).alpha(0.44)
            })
            .border(
                1.5,
                if is_selected {
                    p.danger
                } else {
                    Color::WHITE.alpha(0.78)
                },
            )
            .a11y_hidden();
        if is_selected {
            badge = badge.child(ui::icon_colored("check", 13.0, p.text_inverse).key("mark"));
        }
        slat = slat.child(badge);
    }

    let scrim_base = Color::srgb(0x09090b);
    slat.child(
        col()
            .key("scrim")
            // Pin left/right/bottom so the gradient sits flush along the bottom edge of the portrait.
            .pin(Some(0.0), None, Some(0.0), Some(0.0))
            .h(104.0)
            .px(12.0)
            .pb(14.0)
            .justify_end()
            .items_center()
            .linear_gradient(
                std::f32::consts::PI,
                [
                    (0.0, scrim_base.alpha(0.0)),
                    (0.38, scrim_base.alpha(0.10)),
                    (0.72, scrim_base.alpha(0.42)),
                    (1.0, scrim_base.alpha(0.74)),
                ],
            )
            .a11y_hidden()
            .child(
                text(display_name)
                    .key("name")
                    .max_w_full()
                    .font(rune::TextStyle::new(13.5, 500.0).lh(18.0).tracking(0.35))
                    .color(Color::srgb(0xfafafa).alpha(0.95))
                    .text_shadow(0.0, 1.0, 3.0, Color::BLACK.alpha(0.45))
                    .truncate()
                    .a11y_hidden(),
            ),
    )
}

fn add_slat(s: &State, p: &Palette) -> El {
    col()
        .key("persona-card-new")
        .role("button")
        .label(s.t("personaNewShort"))
        .help(s.t("personaNewShort"))
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w(74.0)
        .h_full()
        .shrink()
        .center()
        .gap(SPACE_2)
        .px(SPACE_2)
        .radius(14.0)
        .fill(Color::TRANSPARENT)
        .border(1.5, p.border_strong)
        .hover_fill(p.accent_soft)
        .hover_border(p.accent)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .on_press(|s: &mut State, _: &mut Tx| {
            actions::open_new_persona(s);
        })
        .child(
            el().key("icon-box")
                .size(34.0, 34.0)
                .center()
                .radius(10.0)
                .fill(p.surface)
                .border(1.0, p.border_strong)
                .a11y_hidden()
                .child(ui::icon_colored("plus", 16.0, p.text_secondary).key("icon")),
        )
        .child(
            text(s.t("personaNewShort"))
                .key("label")
                .font(theme::caption())
                .color(p.text_secondary)
                .a11y_hidden(),
        )
}

fn context_menu_item(
    p: &Palette,
    key: &str,
    icon_name: &str,
    label: &str,
    danger: bool,
    enabled: bool,
    on_press: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    let fg = if danger { p.danger } else { p.text };
    let icon_color = if danger { p.danger } else { p.text_secondary };
    let hover = if danger { p.danger_soft } else { p.hover };
    let mut item = row()
        .key(key)
        .role("menuitem")
        .label(label)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .w_full()
        .h(32.0)
        .px(10.0)
        .gap(8.0)
        .center_y()
        .radius(RADIUS_SM)
        .fill(Color::TRANSPARENT)
        .focus_ring(2.0, -2.0, p.focus)
        .child(ui::icon_colored(icon_name, 14.0, icon_color).key("icon"))
        .child(
            text(label)
                .key("label")
                .font(theme::label())
                .color(fg)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        );
    if enabled {
        item = item
            .cursor(Cursor::Pointer)
            .hover_fill(hover)
            .press_fill(p.active)
            .on_press(on_press);
    } else {
        item = item.dim(0.45);
    }
    item
}

fn persona_context_menu_overlay(
    s: &State,
    p: &Palette,
    persona: &PersonaItem,
    x: f32,
    y: f32,
    current_id: &str,
) -> El {
    let display_name = if persona.name.trim().is_empty() {
        persona.id.as_str()
    } else {
        persona.name.as_str()
    };
    let is_active = persona.id == current_id;
    let deletable = actions::persona_deletable(&persona.id, current_id);
    let busy = !s.persona_form.busy.is_empty();
    let use_id = persona.id.clone();
    let del_id = persona.id.clone();

    let menu = col()
        .key("persona-context-menu")
        .role("menu")
        .label(display_name)
        .anchored_rect_fit([x, y, 0.0, 0.0], Side::Bottom, Align::Start, 0.0)
        .w(156.0)
        .padding(4.0)
        .gap(2.0)
        .radius(RADIUS_MD)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(6.0, 20.0, p.shadow_strong)
        .modal_tx(true, |s: &mut State, _: &mut Tx| {
            actions::close_persona_context_menu(s);
        })
        .on_escape(|s: &mut State, _: &mut Tx| {
            actions::close_persona_context_menu(s);
        })
        .child(context_menu_item(
            p,
            "persona-context-use",
            "check",
            &s.t("personaContextUse"),
            false,
            !is_active && !busy,
            move |s: &mut State, _: &mut Tx| actions::activate_persona(s, &use_id),
        ))
        .child(context_menu_item(
            p,
            "persona-context-delete",
            "trash",
            &s.t("delete"),
            true,
            deletable && !busy,
            move |s: &mut State, _: &mut Tx| actions::request_persona_delete(s, &del_id),
        ));

    el().key("persona-context-overlay")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .child(
            el().key("persona-context-scrim")
                .absolute(0.0, 0.0)
                .w_full()
                .h_full()
                .fill(Color::TRANSPARENT)
                .a11y_hidden()
                .on_press(|s: &mut State, _: &mut Tx| {
                    actions::close_persona_context_menu(s);
                }),
        )
        .child(menu)
}

pub fn persona_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let Some(account) = s.current_account() else {
        return empty_no_account(s, p);
    };
    if s.persona_form.sub_view == PersonaSubView::Detail {
        return persona_detail_view(s, p, account);
    }

    let personas: &[PersonaItem] = s
        .personas
        .as_ref()
        .map(|resp| resp.personas.as_slice())
        .unwrap_or(&[]);
    let current_id = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    let batch_mode = s.persona_form.batch_mode;
    let busy = !s.persona_form.busy.is_empty();
    let deletable_count = personas
        .iter()
        .filter(|persona| actions::persona_deletable(&persona.id, current_id))
        .count();
    let selected_count = s.persona_form.batch_selected.len();

    let context_target_id = (!batch_mode)
        .then_some(s.persona_form.context_menu.as_ref())
        .flatten()
        .map(|menu| menu.persona_id.as_str());

    let mut fence = row()
        .key("persona-fence-row")
        .h(420.0 + FENCE_BAR_SPACE)
        .gap(10.0)
        .pt(4.0)
        .pb(4.0 + FENCE_BAR_SPACE)
        .px(2.0)
        .items_stretch();
    for persona in personas {
        let is_active = persona.id == current_id;
        let deletable = actions::persona_deletable(&persona.id, current_id);
        let is_selected = s.persona_form.batch_selected.contains(&persona.id);
        let is_menu_target = context_target_id == Some(persona.id.as_str());
        fence = fence.child(persona_slat(
            s,
            p,
            persona,
            is_active,
            batch_mode,
            is_selected,
            is_menu_target,
            deletable,
            busy,
        ));
    }
    if !batch_mode {
        fence = fence.child(add_slat(s, p));
    }

    let header_actions = if batch_mode {
        let all_selected = deletable_count > 0 && selected_count >= deletable_count;
        let select_all_label = s.t(if all_selected {
            "personaBatchClearAll"
        } else {
            "personaBatchSelectAll"
        });
        let delete_label = if selected_count > 0 {
            s.tf(
                "personaBatchDeleteCount",
                &[("count", &selected_count.to_string())],
            )
        } else {
            s.t("delete")
        };
        row()
            .key("persona-header-actions")
            .gap(SPACE_2)
            .center_y()
            .shrink()
            .child(ui::button(
                p,
                "persona-batch-select-all",
                &select_all_label,
                ButtonVariant::Secondary,
                ButtonSize::Md,
                deletable_count > 0 && !busy,
                |s: &mut State, _: &mut Tx| actions::toggle_persona_batch_select_all(s),
            ))
            .child(ui::button_with_icon(
                p,
                "persona-batch-delete",
                "trash",
                &delete_label,
                ButtonVariant::Danger,
                ButtonSize::Md,
                selected_count > 0 && !busy,
                |s: &mut State, _: &mut Tx| actions::request_persona_batch_delete(s),
            ))
            .child(ui::button(
                p,
                "persona-batch-cancel",
                &s.t("cancel"),
                ButtonVariant::Secondary,
                ButtonSize::Md,
                !busy,
                |s: &mut State, _: &mut Tx| actions::exit_persona_batch_mode(s),
            ))
    } else {
        row()
            .key("persona-header-actions")
            .gap(SPACE_2)
            .center_y()
            .shrink()
            .child(ui::button_with_icon(
                p,
                "persona-batch-enter",
                "trash",
                &s.t("personaBatchDelete"),
                ButtonVariant::Secondary,
                ButtonSize::Md,
                deletable_count > 0 && !busy,
                |s: &mut State, _: &mut Tx| actions::enter_persona_batch_mode(s),
            ))
            .child(ui::button_with_icon(
                p,
                "persona-new",
                "plus",
                &s.t("personaNewShort"),
                ButtonVariant::Primary,
                ButtonSize::Md,
                !busy,
                |s: &mut State, _: &mut Tx| actions::open_new_persona(s),
            ))
    };

    let header = row()
        .key("persona-header")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            col()
                .key("persona-header-text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(SPACE_1)
                .child(
                    text(s.t("navPersona"))
                        .key("persona-title")
                        .role("heading")
                        .level(1)
                        .font(theme::display())
                        .color(p.text),
                )
                .child(
                    text(s.t("personaDesc"))
                        .key("persona-desc")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                ),
        )
        .child(header_actions);

    let hint_text = if batch_mode {
        s.tf(
            "personaBatchHint",
            &[
                ("selected", &selected_count.to_string()),
                ("total", &deletable_count.to_string()),
            ],
        )
    } else {
        s.tf(
            "personaFenceHint",
            &[("count", &personas.len().to_string())],
        )
    };

    let mut inner = col()
        .key("persona-inner")
        .w_full()
        .max_w(1040.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_5)
        .child(header);

    if batch_mode && s.persona_form.batch_confirming && selected_count > 0 {
        let confirm_message = s.tf(
            "personaBatchConfirmDelete",
            &[("count", &selected_count.to_string())],
        );
        inner = inner.child(ui::inline_confirm(
            p,
            &confirm_message,
            &s.t("delete"),
            &s.t("cancel"),
            true,
            s.persona_form.busy == "batch-delete",
            |s: &mut State, _: &mut Tx| actions::confirm_persona_batch_delete(s),
            |s: &mut State, _: &mut Tx| actions::cancel_persona_batch_delete(s),
        ));
    } else if !batch_mode {
        if let Some(delete_id) = s.persona_form.delete_confirm_id.as_deref() {
            let delete_label = personas
                .iter()
                .find(|persona| persona.id == delete_id)
                .map(|persona| {
                    if persona.name.trim().is_empty() {
                        persona.id.as_str()
                    } else {
                        persona.name.as_str()
                    }
                })
                .unwrap_or(delete_id);
            let confirm_message = s.tf("personaConfirmDelete", &[("id", delete_label)]);
            inner = inner.child(ui::inline_confirm(
                p,
                &confirm_message,
                &s.t("delete"),
                &s.t("cancel"),
                true,
                s.persona_form.busy == "delete",
                |s: &mut State, _: &mut Tx| actions::confirm_persona_delete(s),
                |s: &mut State, _: &mut Tx| actions::cancel_persona_delete(s),
            ));
        }
    }

    if !batch_mode {
        if let Some(menu) = &s.persona_form.context_menu {
            if let Some(persona) = personas.iter().find(|item| item.id == menu.persona_id) {
                overlays.push(persona_context_menu_overlay(
                    s, p, persona, menu.x, menu.y, current_id,
                ));
            }
        }
    }

    inner = inner
        .child(ui::scroll_bar_x(
            p,
            el().key("persona-fence-scroll")
                .w_full()
                .scroll_x()
                .scroll_mouse_drag(true)
                .scroll_x_wheel(true)
                .scroll_edge_fade(20.0)
                .cursor(Cursor::Grab)
                .child(fence),
        ))
        .child(
            text(hint_text)
                .key("persona-fence-hint")
                .font(theme::small())
                .color(p.text_tertiary)
                .wrap(),
        );
    if !s.persona_form.notice.is_empty() {
        inner = inner.child(
            text(&s.persona_form.notice)
                .key("persona-notice")
                .role("status")
                .font(theme::small())
                .color(p.success)
                .wrap(),
        );
    }
    if !s.persona_form.error.is_empty() {
        inner = inner.child(
            text(&s.persona_form.error)
                .key("persona-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }

    let page = col()
        .key("persona")
        .role("region")
        .label(s.t("navPersona"))
        .w_full()
        .h_full()
        .min_h(0.0)
        .fill(p.bg)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .items_center()
        .child(inner);
    ui::scroll_bar_y(p, page)
}
