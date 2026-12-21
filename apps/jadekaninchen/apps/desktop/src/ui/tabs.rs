//! Tabs (underline tablist) and segmented control (compact radio group).

use std::rc::Rc;

use rune::{row, text, Color, Cursor, El, TextStyle, Tx, TxHandler};

use crate::theme::{self, Palette, RADIUS_MD, RADIUS_SM, SPACE_2};

type TabsSelectHandler<S> = Rc<dyn Fn(&mut S, &mut Tx, &str)>;

fn tab_font(active: bool) -> TextStyle {
    TextStyle::new(13.0, if active { 600.0 } else { 500.0 }).lh(18.0)
}

/// Underline tab bar with `role="tablist"` / `role="tab"`, roving arrow-key focus and
/// automatic activation on arrow moves (`focus_group` + `focus_follows`).
pub fn tabs<S: 'static, I: AsRef<str>, L: AsRef<str>>(
    p: &Palette,
    key: &str,
    tabs: &[(I, L)],
    active_id: &str,
    on_select: impl Fn(&mut S, &mut Tx, &str) + 'static,
) -> El {
    let select: TabsSelectHandler<S> = Rc::new(on_select);
    let mut bar = row()
        .key(key)
        .role("tablist")
        .w_full()
        .gap(SPACE_2)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .focus_group()
        .focus_follows();

    for (id, label) in tabs {
        let id_ref = id.as_ref();
        let label_ref = label.as_ref();
        let active = id_ref == active_id;
        let id_owned = id_ref.to_owned();
        let select = Rc::clone(&select);
        let item = row()
            .key(format!("{key}-tab-{}", super::key_part(id_ref)))
            .role("tab")
            .label(label_ref)
            .checked(active)
            .focus_selected(active)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .h(36.0)
            .px(theme::SPACE_3)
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
            .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
                select(s, tx, &id_owned);
            }))
            .child(
                text(label_ref)
                    .key("label")
                    .font(tab_font(active))
                    .color(if active {
                        p.accent_text
                    } else {
                        p.text_secondary
                    })
                    .a11y_hidden(),
            );
        bar = bar.child(item);
    }
    bar
}

/// Compact segmented control (`role="radiogroup"` / `role="radio"`) for switching between a
/// few mutually exclusive modes. Arrow keys move and select through the focus group.
pub fn segmented_control<S: 'static, I: AsRef<str>, L: AsRef<str>>(
    p: &Palette,
    key: &str,
    options: &[(I, L)],
    active_id: &str,
    on_select: impl Fn(&mut S, &mut Tx, &str) + 'static,
) -> El {
    let select: TabsSelectHandler<S> = Rc::new(on_select);
    let mut group = row()
        .key(key)
        .role("radiogroup")
        .w_fit()
        .shrink()
        .gap(2.0)
        .padding(3.0)
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .focus_group()
        .focus_follows();

    for (id, label) in options {
        let id_ref = id.as_ref();
        let label_ref = label.as_ref();
        let active = id_ref == active_id;
        let id_owned = id_ref.to_owned();
        let select = Rc::clone(&select);
        let mut item = row()
            .key(format!("{key}-segment-{}", super::key_part(id_ref)))
            .role("radio")
            .label(label_ref)
            .checked(active)
            .focus_selected(active)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .h(28.0)
            .px(SPACE_2 + 2.0)
            .center_y()
            .radius(RADIUS_SM)
            .fill(if active {
                p.surface
            } else {
                Color::TRANSPARENT
            })
            .hover_fill(if active { p.surface } else { p.hover })
            .press_fill(p.active)
            .focus_ring(2.0, 1.0, p.focus)
            .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
                select(s, tx, &id_owned);
            }))
            .child(
                text(label_ref)
                    .key("label")
                    .font(tab_font(active))
                    .color(if active { p.text } else { p.text_secondary })
                    .a11y_hidden(),
            );
        if active {
            item = item.border(1.0, p.border).shadow(1.0, 2.0, p.shadow);
        }
        group = group.child(item);
    }
    group
}
