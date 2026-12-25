//! Standalone persona management view: horizontal fence-row card gallery and inner editor.

use super::persona_detail::persona_detail_view;
use crate::actions;
use crate::forms::PersonaSubView;
use crate::model::PersonaItem;
use crate::state::{State, ViewKey};
use crate::theme::{
    self, Palette, RADIUS_FULL, RADIUS_LG, SPACE_1, SPACE_2, SPACE_3, SPACE_5, SPACE_6, SPACE_8,
};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Align, Color, Cursor, El, SurfaceFit, Tx};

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

fn persona_slat(s: &State, p: &Palette, persona: &PersonaItem, is_active: bool) -> El {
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

    let mut slat = el()
        .key(format!("persona-card-{}", ui::key_part(&persona.id)))
        .role("button")
        .label(label)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w(148.0)
        .h_full()
        .shrink()
        .radius(14.0)
        .clip_rounded(14.0)
        .fill(p.surface)
        .border(
            if is_active { 2.0 } else { 1.0 },
            if is_active { p.accent } else { p.border },
        )
        .hover_border(p.focus)
        .hover_scale(1.02)
        .hover_brightness(1.04)
        .focus_ring(2.0, 2.0, p.focus)
        .shadow(1.0, 4.0, p.shadow)
        .on_press(move |s: &mut State, _: &mut Tx| {
            actions::open_persona_card(s, &target_id);
        })
        .child(persona_cover_fill(s, p, &persona.id, &display_name));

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

    slat.child(
        row()
            .key("scrim")
            .pin(None, Some(0.0), Some(0.0), Some(0.0))
            .h(52.0)
            .px(10.0)
            .center()
            .fill(Color::srgb(0x09090b).alpha(0.74))
            .a11y_hidden()
            .child(
                text(display_name)
                    .key("name")
                    .font(rune::TextStyle::new(14.5, 700.0).lh(20.0))
                    .color(Color::WHITE)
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

pub fn persona_view(s: &State, p: &Palette) -> El {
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

    let mut fence = row()
        .key("persona-fence-row")
        .h(420.0)
        .gap(10.0)
        .py(4.0)
        .px(2.0)
        .items_stretch();
    for persona in personas {
        fence = fence.child(persona_slat(s, p, persona, persona.id == current_id));
    }
    fence = fence.child(add_slat(s, p));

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
        .child(ui::button_with_icon(
            p,
            "persona-new",
            "plus",
            &s.t("personaNewShort"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::open_new_persona(s),
        ));

    let count_text = s.tf(
        "personaFenceHint",
        &[("count", &personas.len().to_string())],
    );
    let mut inner = col()
        .key("persona-inner")
        .w_full()
        .max_w(1040.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_5)
        .child(header)
        .child(
            el().key("persona-fence-scroll")
                .w_full()
                .scroll_x()
                .child(fence),
        )
        .child(
            text(count_text)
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

    col()
        .key("persona")
        .role("region")
        .label(s.t("navPersona"))
        .w_full()
        .h_full()
        .fill(p.bg)
        .items_center()
        .child(inner)
}
