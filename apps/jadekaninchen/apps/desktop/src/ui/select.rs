//! Select (composable anchored listbox) and inline radio group.

use std::rc::Rc;

use rune::{
    col, el, row, text, Align, Color, Cursor, El, HasPopup, Key, KeyEvent, Mods, ScrollSpec, Side,
    Tx, TxHandler,
};

use crate::theme::{
    self, Palette, CONTROL_HEIGHT_MD, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3,
};

use super::icons::icon_colored;

type SelectActionHandler<S> = Rc<dyn Fn(&mut S, &mut Tx)>;
type SelectChoiceHandler<S> = Rc<dyn Fn(&mut S, &mut Tx, &str)>;

/// Composable select field. The caller owns the open flag and passes `overlay` (a root-level
/// overlay list appended after the main view) so the dropdown escapes clipping ancestors.
///
/// The trigger is keyed `key` and carries `role="combobox"`, `aria-expanded` and
/// `aria-controls`. While `open`, an anchored `role="listbox"` panel keyed `{key}-listbox` is
/// pushed into `overlay`: it anchors below the trigger, traps focus inside the options, closes
/// on Escape / outside press and returns focus to the trigger. Each option is keyed
/// `{key}-option-{id}` and choosing it calls `on_choose` and then `on_close`.
///
/// Wrap the returned trigger in [`super::form::field`] to attach a field label.
#[allow(clippy::too_many_arguments)]
pub fn select_field<S: 'static, I: AsRef<str>, L: AsRef<str>>(
    p: &Palette,
    key: &str,
    current_label: &str,
    open: bool,
    options: &[(I, L)],
    on_toggle: impl Fn(&mut S, &mut Tx) + 'static,
    on_choose: impl Fn(&mut S, &mut Tx, &str) + 'static,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    overlay: &mut Vec<El>,
) -> El {
    let listbox_key = format!("{key}-listbox");
    let toggle: SelectActionHandler<S> = Rc::new(on_toggle);
    let choose: SelectChoiceHandler<S> = Rc::new(on_choose);
    let close: SelectActionHandler<S> = Rc::new(on_close);

    let toggle_press = Rc::clone(&toggle);
    let toggle_key = Rc::clone(&toggle);
    let close_key = Rc::clone(&close);
    let trigger = row()
        .key(key)
        .role("combobox")
        .label(current_label)
        .a11y_value(current_label)
        .expanded(open)
        .has_popup(HasPopup::Listbox)
        .controls(listbox_key.clone())
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(CONTROL_HEIGHT_MD)
        .px(SPACE_3)
        .gap(SPACE_2)
        .center_y()
        .justify_between()
        .radius(RADIUS_MD)
        .fill(p.control)
        .border(1.0, if open { p.focus } else { p.border_strong })
        .hover_border(p.text_tertiary)
        .focus_border(p.focus)
        .focus_ring(2.0, 1.0, p.focus.alpha(0.30))
        .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
            toggle_press(s, tx);
        }))
        .on_key(move |s: &mut S, ev: &KeyEvent, tx: &mut Tx| -> bool {
            if ev.mods != Mods::default() {
                return false;
            }
            match &ev.key {
                Key::Enter | Key::Down | Key::Up => {
                    toggle_key(s, tx);
                    true
                }
                Key::Text(chunk) if chunk.as_str() == " " => {
                    toggle_key(s, tx);
                    true
                }
                Key::Escape if open => {
                    close_key(s, tx);
                    true
                }
                _ => false,
            }
        })
        .child(
            text(current_label)
                .key("label")
                .font(theme::body())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            icon_colored(
                if open { "chevron-up" } else { "chevron-down" },
                16.0,
                if open {
                    p.text_secondary
                } else {
                    p.text_tertiary
                },
            )
            .key("chevron"),
        );

    if open {
        let any_selected = options.iter().any(|(id, label)| {
            let id = id.as_ref();
            let label = label.as_ref();
            id == current_label || label == current_label
        });
        let close_modal = Rc::clone(&close);
        let close_escape = Rc::clone(&close);
        let mut list = col()
            .key("options")
            .w_full()
            .gap(2.0)
            .max_h(264.0)
            .min_h(0.0)
            .shrink()
            .scroll(ScrollSpec {
                stick_bottom: false,
            });
        for (idx, (id, label)) in options.iter().enumerate() {
            let id_ref = id.as_ref();
            let label_ref = label.as_ref();
            let selected = id_ref == current_label || label_ref == current_label;
            let is_tab_stop = selected || (!any_selected && idx == 0);
            let id_owned = id_ref.to_owned();
            let choose_opt = Rc::clone(&choose);
            let close_opt = Rc::clone(&close);
            let mut opt = row()
                .key(format!("{key}-option-{}", super::key_part(id_ref)))
                .role("option")
                .label(label_ref)
                .checked(selected)
                .focus_selected(is_tab_stop)
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .w_full()
                .h(34.0)
                .px(10.0)
                .gap(SPACE_2)
                .center_y()
                .radius(RADIUS_SM)
                .fill(if selected {
                    p.accent_soft
                } else {
                    Color::TRANSPARENT
                })
                .hover_fill(p.hover)
                .press_fill(p.active)
                .focus_ring(2.0, -2.0, p.focus)
                .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
                    choose_opt(s, tx, &id_owned);
                    close_opt(s, tx);
                }))
                .child(
                    text(label_ref)
                        .key("label")
                        .font(theme::label())
                        .color(if selected { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .truncate()
                        .a11y_hidden(),
                );
            if selected {
                opt = opt.child(icon_colored("check", 14.0, p.accent).key("check"));
            } else {
                opt = opt.child(el().key("check").size(14.0, 14.0).a11y_hidden());
            }
            list = list.child(opt);
        }

        let panel = col()
            .key(listbox_key)
            .role("listbox")
            .label(current_label)
            .w_fit()
            .min_w(220.0)
            .max_w(360.0)
            .padding(SPACE_1)
            .gap(2.0)
            .radius(RADIUS_MD)
            .fill(p.elevated)
            .border(1.0, p.border_strong)
            .shadow(6.0, 20.0, p.shadow_strong)
            .focus_group()
            .focus_follows()
            .modal_tx(true, move |s: &mut S, tx: &mut Tx| close_modal(s, tx))
            .on_escape(move |s: &mut S, tx: &mut Tx| close_escape(s, tx))
            .focus_return(key)
            .anchored_fit(key, Side::Bottom, Align::Start, 6.0)
            .child(list);
        overlay.push(panel);
    }

    trigger
}

/// Inline radio group for small option sets (no overlay required). Use inside
/// [`super::form::field`] to label the group.
pub fn radio_group<S: 'static, I: AsRef<str>, L: AsRef<str>>(
    p: &Palette,
    key: &str,
    options: &[(I, L)],
    selected_id: &str,
    on_select: impl Fn(&mut S, &mut Tx, &str) + 'static,
) -> El {
    let select: SelectChoiceHandler<S> = Rc::new(on_select);
    let mut group = col()
        .key(key)
        .role("radiogroup")
        .w_full()
        .gap(SPACE_1)
        .focus_group()
        .focus_follows();
    for (id, label) in options {
        let id_ref = id.as_ref();
        let label_ref = label.as_ref();
        let selected = id_ref == selected_id;
        let id_owned = id_ref.to_owned();
        let select = Rc::clone(&select);
        let mut indicator = el()
            .key("radio")
            .size(16.0, 16.0)
            .radius(8.0)
            .center()
            .border(1.0, if selected { p.accent } else { p.border_strong })
            .fill(p.control)
            .a11y_hidden();
        if selected {
            indicator = indicator.child(
                el().key("dot")
                    .size(8.0, 8.0)
                    .radius(4.0)
                    .fill(p.accent)
                    .a11y_hidden(),
            );
        }
        let option = row()
            .key(format!("{key}-option-{}", super::key_part(id_ref)))
            .role("radio")
            .label(label_ref)
            .checked(selected)
            .focus_selected(selected)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .w_full()
            .h(36.0)
            .px(10.0)
            .gap(10.0)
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
                    p.accent.alpha(0.45)
                } else {
                    p.border
                },
            )
            .hover_fill(if selected { p.accent_soft } else { p.hover })
            .press_fill(p.active)
            .focus_ring(2.0, -2.0, p.focus)
            .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
                select(s, tx, &id_owned);
            }))
            .child(indicator)
            .child(
                text(label_ref)
                    .key("label")
                    .font(theme::label())
                    .color(if selected { p.accent_text } else { p.text })
                    .grow(1.0)
                    .shrink()
                    .truncate()
                    .a11y_hidden(),
            );
        group = group.child(option);
    }
    group
}
