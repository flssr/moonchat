//! Form primitives: fields, text inputs, textareas, switches, setting rows and checkboxes.

use rune::tok::motion;
use rune::{
    auto_grow, col, edit_access, el, row, text, text_input, Align, Color, Cursor, El, TextEdit, Tx,
    TxHandler,
};

use crate::theme::{
    self, Palette, CONTROL_HEIGHT_MD, RADIUS_FULL, RADIUS_MD, RADIUS_SM, SPACE_1, SPACE_2, SPACE_3,
};

use super::icons::icon_colored;
use super::IntoAction;

/// Labeled field wrapper with hint or error text.
///
/// The child is given `label` as its accessible name and, when present, linked to the hint or
/// error through `described_by`. An error is announced assertively and marks the child invalid.
pub fn field(p: &Palette, label: &str, hint: Option<&str>, error: Option<&str>, child: El) -> El {
    let mut root = col().w_full().gap(6.0);
    let mut child = child.label(label);
    if let Some(err) = error {
        child = child.invalid(true).described_by("field-error");
        root = root
            .child(text(label).key("label").font(theme::label()).color(p.text))
            .child(child)
            .child(
                text(err)
                    .key("field-error")
                    .role("alert")
                    .font(theme::small())
                    .color(p.danger)
                    .wrap(),
            );
    } else {
        if hint.is_some() {
            child = child.described_by("field-hint");
        }
        root = root
            .child(text(label).key("label").font(theme::label()).color(p.text))
            .child(child);
        if let Some(hint) = hint {
            root = root.child(
                text(hint)
                    .key("field-hint")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            );
        }
    }
    root
}

/// Single-line text input bound to a `TextEdit` in state.
///
/// `on_submit` accepts either `()` (no submit handling) or a `|s: &mut S, tx: &mut Tx|` closure;
/// Return submits a single-line field.
#[allow(clippy::too_many_arguments)]
pub fn text_input_control<S: 'static>(
    p: &Palette,
    key: &str,
    edit: &TextEdit,
    access: impl for<'a> Fn(&'a mut S) -> &'a mut TextEdit + 'static,
    placeholder: &str,
    secure: bool,
    on_submit: impl IntoAction<S>,
) -> El {
    let mut input = text_input(edit, theme::body())
        .key(key)
        .placeholder(placeholder, p.text_tertiary)
        .color(p.text)
        .caret(p.accent, p.accent.alpha(0.25))
        .single_line()
        .align_y(Align::Center)
        .w_full()
        .h(CONTROL_HEIGHT_MD)
        .px(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.control)
        .border(1.0, p.border_strong)
        .hover_border(p.text_tertiary)
        .focus_border(p.focus)
        .focus_ring(2.0, 1.0, p.focus.alpha(0.30))
        .on_edit(edit_access(access));
    if secure {
        input = input.secure();
    }
    if let Some(handler) = on_submit.into_handler() {
        input = input.on_submit_handler(handler);
    }
    input
}

/// Multi-line textarea bound to a `TextEdit` in state.
///
/// With `return_inserts_newline` true, plain Return inserts a newline and the primary
/// modifier (Ctrl/Cmd) plus Return submits; otherwise plain Return submits.
#[allow(clippy::too_many_arguments)]
pub fn textarea_control<S: 'static>(
    p: &Palette,
    key: &str,
    edit: &TextEdit,
    access: impl for<'a> Fn(&'a mut S) -> &'a mut TextEdit + 'static,
    label: &str,
    placeholder: &str,
    min_height: f32,
    return_inserts_newline: bool,
    on_submit: impl IntoAction<S>,
) -> El {
    let min_height = if min_height.is_finite() && min_height > 0.0 {
        min_height.max(64.0)
    } else {
        96.0
    };
    let line_height = 21.0;
    let padding = SPACE_3;
    let min_lines = (((min_height - 2.0 * padding).max(line_height)) / line_height).ceil() as usize;
    let max_lines = ((320.0 / line_height).floor() as usize).max(min_lines);
    let mut field = text_input(edit, theme::body().lh(line_height))
        .placeholder(placeholder, p.text_tertiary)
        .color(p.text)
        .caret(p.accent, p.accent.alpha(0.25))
        .w_full()
        .return_inserts_newline(return_inserts_newline)
        .on_edit(edit_access(access));
    if !label.is_empty() {
        field = field.label(label);
    }
    if let Some(handler) = on_submit.into_handler() {
        field = field.on_submit_handler(handler);
    }
    // auto_grow clips and scrolls at the viewport cap; max_h alone lets text paint past the box.
    auto_grow(field, min_lines, max_lines)
        .key(key)
        .role("textbox")
        .w_full()
        .padding(padding)
        .radius(RADIUS_MD)
        .fill(p.control)
        .border(1.0, p.border_strong)
        .hover_border(p.text_tertiary)
        .focus_within_ring(2.0, 1.0, p.focus.alpha(0.30))
        .focus_within_flat()
}

const SWITCH_W: f32 = 44.0;
const SWITCH_H: f32 = 24.0;
const SWITCH_KNOB: f32 = 18.0;
const SWITCH_INSET: f32 = 3.0;

/// Pure visual switch track + sliding knob; accessibility and press handling are added by the
/// wrapping control (`switch_control` / `switch_setting_row`).
fn switch_visual(p: &Palette, on: bool) -> El {
    el().size(SWITCH_W, SWITCH_H)
        .radius(SWITCH_H / 2.0)
        .fill(if on { p.accent } else { p.active })
        .motion(motion::SNAPPY)
        .child(
            el().key("knob")
                .size(SWITCH_KNOB, SWITCH_KNOB)
                .absolute(
                    if on {
                        SWITCH_W - SWITCH_KNOB - SWITCH_INSET
                    } else {
                        SWITCH_INSET
                    },
                    SWITCH_INSET,
                )
                .radius(SWITCH_KNOB / 2.0)
                .fill(p.knob)
                .shadow(1.0, 2.0, p.shadow_strong)
                .a11y_hidden(),
        )
}

/// Standalone role="switch" toggle with a SNAPPY animated knob.
pub fn switch_control<S: 'static>(
    p: &Palette,
    key: &str,
    on: bool,
    label: &str,
    enabled: bool,
    on_toggle: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let mut control = switch_visual(p, on)
        .key(key)
        .role("switch")
        .label(label)
        .checked(on)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .focus_ring(2.0, 2.0, p.focus)
        .focus_ring_radius(RADIUS_FULL);
    if enabled {
        control = control
            .cursor(Cursor::Pointer)
            .on_press(TxHandler::new(on_toggle));
    } else {
        control = control.dim(0.55);
    }
    control
}

/// Generic label + description + trailing control row for settings pages.
pub fn setting_row(
    p: &Palette,
    key: &str,
    label: &str,
    description: Option<&str>,
    control: El,
) -> El {
    let mut text_col = col()
        .key("text")
        .grow(1.0)
        .shrink()
        .gap(2.0)
        .child(text(label).key("label").font(theme::label()).color(p.text));
    if let Some(desc) = description {
        text_col = text_col.child(
            text(desc)
                .key("desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    row()
        .key(key)
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .child(text_col)
        .child(el().key("control").shrink().center_y().child(control))
}

/// Whole-row toggle: pressing anywhere on the row flips the switch. The row owns the switch
/// role and accessible state while the trailing track is purely visual.
#[allow(clippy::too_many_arguments)]
pub fn switch_setting_row<S: 'static>(
    p: &Palette,
    key: &str,
    label: &str,
    description: Option<&str>,
    on: bool,
    enabled: bool,
    on_toggle: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let mut text_col = col().key("text").grow(1.0).shrink().gap(2.0).child(
        text(label)
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
    );
    if let Some(desc) = description {
        text_col = text_col.child(
            text(desc)
                .key("desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap()
                .a11y_hidden(),
        );
    }
    let track = switch_visual(p, on).key("track").a11y_hidden();
    let mut row_el = row()
        .key(key)
        .role("switch")
        .label(label)
        .checked(on)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .child(text_col)
        .child(track);
    if enabled {
        row_el = row_el
            .cursor(Cursor::Pointer)
            .on_press(TxHandler::new(on_toggle));
    } else {
        row_el = row_el.dim(0.55);
    }
    row_el
}

/// Checkbox row with a square indicator; pressing the label toggles it too.
pub fn checkbox<S: 'static>(
    p: &Palette,
    key: &str,
    checked: bool,
    label: &str,
    enabled: bool,
    on_toggle: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let mut box_el = el()
        .key("box")
        .size(18.0, 18.0)
        .center()
        .radius(4.0)
        .fill(if checked { p.accent } else { p.control })
        .border(1.0, if checked { p.accent } else { p.border_strong })
        .a11y_hidden();
    if checked {
        box_el = box_el.child(icon_colored("check", 12.0, p.text_inverse).key("mark"));
    }
    let mut row_el = row()
        .key(key)
        .role("checkbox")
        .label(label)
        .checked(checked)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .h(32.0)
        .px(SPACE_1)
        .gap(SPACE_2)
        .center_y()
        .radius(RADIUS_SM)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .child(box_el)
        .child(
            text(label)
                .key("label")
                .font(theme::body())
                .color(p.text)
                .a11y_hidden(),
        );
    if enabled {
        row_el = row_el
            .cursor(Cursor::Pointer)
            .on_press(TxHandler::new(on_toggle));
    } else {
        row_el = row_el.dim(0.55);
    }
    row_el
}
