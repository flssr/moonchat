//! Headless UI style buttons: primary/secondary/ghost/danger, icon buttons, links and copy.

use rune::tok::TextStyle;
use rune::{row, text, Color, Cursor, El, LiveRegion, Tx, TxHandler};

use crate::theme::{self, Palette, RADIUS_MD, RADIUS_SM};

/// Visual weight of a button.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonVariant {
    Primary,
    Secondary,
    Ghost,
    Danger,
}

/// Control height preset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ButtonSize {
    Sm,
    Md,
}

impl ButtonSize {
    fn height(self) -> f32 {
        match self {
            Self::Sm => theme::CONTROL_HEIGHT_SM,
            Self::Md => theme::CONTROL_HEIGHT_MD,
        }
    }

    fn padding_x(self) -> f32 {
        match self {
            Self::Sm => 10.0,
            Self::Md => 14.0,
        }
    }

    fn font(self) -> TextStyle {
        match self {
            Self::Sm => theme::label(),
            Self::Md => TextStyle::new(13.5, 500.0).lh(20.0),
        }
    }
}

fn foreground(p: &Palette, variant: ButtonVariant) -> Color {
    match variant {
        ButtonVariant::Primary | ButtonVariant::Danger => p.text_inverse,
        ButtonVariant::Secondary | ButtonVariant::Ghost => p.text,
    }
}

fn apply_variant(el: El, p: &Palette, variant: ButtonVariant) -> El {
    match variant {
        ButtonVariant::Primary => el
            .fill(p.accent)
            .border(1.0, p.accent)
            .hover_fill(p.accent_hover)
            .press_fill(p.accent_hover)
            .shadow(1.0, 2.0, p.shadow),
        ButtonVariant::Secondary => el
            .fill(p.surface)
            .border(1.0, p.border_strong)
            .hover_fill(p.hover)
            .press_fill(p.active)
            .shadow(1.0, 2.0, p.shadow),
        ButtonVariant::Ghost => el
            .fill(Color::TRANSPARENT)
            .hover_fill(p.hover)
            .press_fill(p.active),
        ButtonVariant::Danger => {
            let hover = if p.dark {
                p.danger.mix(Color::WHITE, 0.12)
            } else {
                p.danger.mix(Color::BLACK, 0.12)
            };
            let press = if p.dark {
                p.danger.mix(Color::WHITE, 0.22)
            } else {
                p.danger.mix(Color::BLACK, 0.22)
            };
            el.fill(p.danger)
                .border(1.0, p.danger)
                .hover_fill(hover)
                .press_fill(press)
                .shadow(1.0, 2.0, p.shadow)
        }
    }
}

/// Shared button shell; the handler is erased so non-generic helpers (copy) can reuse it too.
#[allow(clippy::too_many_arguments)]
fn build_button(
    p: &Palette,
    key: &str,
    a11y_label: &str,
    children: Vec<El>,
    variant: ButtonVariant,
    size: ButtonSize,
    enabled: bool,
    handler: TxHandler,
    icon_only: bool,
) -> El {
    let mut el = row()
        .key(key)
        .role("button")
        .label(a11y_label)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .h(size.height())
        .gap(6.0)
        .center_y()
        .justify_center()
        .radius(RADIUS_MD)
        .focus_ring(2.0, 2.0, p.focus);
    el = if icon_only {
        el.size(size.height(), size.height())
    } else {
        el.px(size.padding_x()).shrink()
    };
    el = apply_variant(el, p, variant).children(children);
    if enabled {
        el.cursor(Cursor::Pointer).on_press(handler)
    } else {
        el.dim(0.55)
    }
}

/// Text button. When `enabled` is false the button stays mounted, is marked disabled for
/// assistive tech and ignores presses.
pub fn button<S: 'static>(
    p: &Palette,
    key: &str,
    label: &str,
    variant: ButtonVariant,
    size: ButtonSize,
    enabled: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let fg = foreground(p, variant);
    let child = text(label)
        .key("label")
        .font(size.font())
        .color(fg)
        .a11y_hidden();
    build_button(
        p,
        key,
        label,
        vec![child],
        variant,
        size,
        enabled,
        TxHandler::new(on_press),
        false,
    )
}

/// Text button with a leading line icon.
#[allow(clippy::too_many_arguments)]
pub fn button_with_icon<S: 'static>(
    p: &Palette,
    key: &str,
    icon_name: &str,
    label: &str,
    variant: ButtonVariant,
    size: ButtonSize,
    enabled: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let fg = foreground(p, variant);
    let icon_el = super::icons::icon_colored(icon_name, 16.0, fg).key("icon");
    let label_el = text(label)
        .key("label")
        .font(size.font())
        .color(fg)
        .a11y_hidden();
    build_button(
        p,
        key,
        label,
        vec![icon_el, label_el],
        variant,
        size,
        enabled,
        TxHandler::new(on_press),
        false,
    )
}

/// Button with caller-composed children (for example an icon plus a count badge). The
/// accessible name still comes from `label`.
#[allow(clippy::too_many_arguments)]
pub fn button_children<S: 'static>(
    p: &Palette,
    key: &str,
    label: &str,
    children: Vec<El>,
    variant: ButtonVariant,
    size: ButtonSize,
    enabled: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    build_button(
        p,
        key,
        label,
        children,
        variant,
        size,
        enabled,
        TxHandler::new(on_press),
        false,
    )
}

/// Square ghost icon button (32 pt) with a tooltip and accessible label.
pub fn icon_button<S: 'static>(
    p: &Palette,
    key: &str,
    icon_name: &str,
    label: &str,
    enabled: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let icon_el = super::icons::icon_colored(icon_name, 16.0, p.text_secondary).key("icon");
    build_button(
        p,
        key,
        label,
        vec![icon_el],
        ButtonVariant::Ghost,
        ButtonSize::Md,
        enabled,
        TxHandler::new(on_press),
        true,
    )
    .help(label)
}

/// Inline text link button for in-app navigation and secondary actions.
pub fn link_button<S: 'static>(
    p: &Palette,
    key: &str,
    label: &str,
    enabled: bool,
    on_press: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let el = row()
        .key(key)
        .role("link")
        .label(label)
        .focusable(enabled)
        .disabled(!enabled)
        .focus_on_press()
        .press_on_return()
        .h(theme::CONTROL_HEIGHT_SM)
        .px(theme::SPACE_1)
        .center_y()
        .gap(theme::SPACE_1)
        .radius(RADIUS_SM)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.accent_soft)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .child(
            text(label)
                .key("label")
                .font(theme::label())
                .color(if enabled {
                    p.accent_text
                } else {
                    p.text_tertiary
                })
                .a11y_hidden(),
        );
    if enabled {
        el.cursor(Cursor::Pointer)
            .on_press(TxHandler::new(on_press))
    } else {
        el.dim(0.6)
    }
}

/// Copies `text` to the clipboard and announces `copied_label` through the live region.
pub fn copy_button(
    p: &Palette,
    key: &str,
    text_to_copy: &str,
    label: &str,
    copied_label: &str,
) -> El {
    let text_owned = text_to_copy.to_owned();
    let copied_owned = copied_label.to_owned();
    let handler = TxHandler::any(move |tx: &mut Tx| {
        tx.copy(text_owned.clone());
        tx.announce(copied_owned.clone(), LiveRegion::Polite);
    });
    let a11y = if label.is_empty() {
        copied_label
    } else {
        label
    };
    let mut children = vec![super::icons::icon_colored("copy", 14.0, p.text_secondary).key("icon")];
    if !label.is_empty() {
        children.push(
            text(label)
                .key("label")
                .font(theme::label())
                .color(p.text)
                .a11y_hidden(),
        );
    }
    build_button(
        p,
        key,
        a11y,
        children,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        handler,
        label.is_empty(),
    )
}
