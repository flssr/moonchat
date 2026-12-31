//! Overlays: modal dialog, right-side drawer, anchored popover and inline confirm bar.

use std::rc::Rc;

use rune::{col, el, row, text, Align, El, ScrollSpec, Side, Tx, TxHandler};

use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4, SPACE_5, SPACE_6,
};

use super::buttons::{button, button_children, icon_button, ButtonSize, ButtonVariant};
use super::feedback::spinner_colored;
use super::scroll::scroll_bar_y;

type OverlayTxCallback<S> = Rc<dyn Fn(&mut S, &mut Tx)>;
type BoxedOverlayTxCallback<S> = Box<dyn Fn(&mut S, &mut Tx)>;

const MODAL_WIDTH: f32 = 460.0;
const FORM_MODAL_BODY_MAX_HEIGHT: f32 = 400.0;

fn header_title(p: &Palette, key: &str, title: &str) -> El {
    text(title)
        .key(key)
        .role("heading")
        .level(2)
        .font(theme::title())
        .color(p.text)
        .grow(1.0)
        .shrink()
        .wrap()
}

/// Centered modal dialog with a full-window scrim, `role="dialog"`, modal focus trap, Escape
/// and backdrop-click dismissal. When `open` is false a hidden placeholder keyed
/// `{key}-overlay` is returned so callers can always `.child(modal(...))`.
///
/// The panel is keyed `key`; its close button is `{key}-close`.
#[allow(clippy::too_many_arguments)]
pub fn modal<S: 'static>(
    p: &Palette,
    key: &str,
    open: bool,
    title: &str,
    close_label: &str,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    body: El,
    footer: Option<El>,
) -> El {
    modal_inner(
        p,
        key,
        open,
        title,
        close_label,
        MODAL_WIDTH,
        Some(Box::new(on_close)),
        body,
        footer,
    )
}

/// [`modal`] for multi-field forms: mounted only while open, with an explicit width and a
/// body that scrolls so the footer stays reachable at the minimum window height.
#[allow(clippy::too_many_arguments)]
pub fn form_modal<S: 'static>(
    p: &Palette,
    key: &str,
    title: &str,
    close_label: &str,
    width: f32,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    body: El,
    footer: El,
) -> El {
    let body = scroll_bar_y(
        p,
        col()
            .key(format!("{key}-scroll"))
            .w_full()
            .max_h(FORM_MODAL_BODY_MAX_HEIGHT)
            .scroll(ScrollSpec::default())
            .child(body),
    );
    modal_inner(
        p,
        key,
        true,
        title,
        close_label,
        width,
        Some(Box::new(on_close)),
        body,
        Some(footer),
    )
}

/// Blocking modal for fatal recovery flows: no close button and no scrim/Escape dismissal.
#[allow(clippy::too_many_arguments)]
pub fn modal_blocking<S: 'static>(
    p: &Palette,
    key: &str,
    open: bool,
    title: &str,
    body: El,
    footer: Option<El>,
) -> El {
    modal_inner::<S>(p, key, open, title, "", MODAL_WIDTH, None, body, footer)
}

#[allow(clippy::too_many_arguments)]
fn modal_inner<S: 'static>(
    p: &Palette,
    key: &str,
    open: bool,
    title: &str,
    close_label: &str,
    width: f32,
    on_close: Option<BoxedOverlayTxCallback<S>>,
    body: El,
    footer: Option<El>,
) -> El {
    let overlay_key = format!("{key}-overlay");
    if !open {
        return el().key(overlay_key).hidden(true).a11y_hidden();
    }
    let close: Option<OverlayTxCallback<S>> =
        on_close.map(|handler| Rc::from(handler) as OverlayTxCallback<S>);
    let title_key = format!("{key}-title");
    let mut header = row()
        .key("header")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(header_title(p, &title_key, title));
    if let Some(close) = &close {
        let close_button = Rc::clone(close);
        header = header.child(icon_button(
            p,
            &format!("{key}-close"),
            "close",
            close_label,
            true,
            move |s: &mut S, tx: &mut Tx| close_button(s, tx),
        ));
    }

    let mut panel = col()
        .key(key)
        .role("dialog")
        .label(title)
        .w(width)
        .max_w_frac(0.92)
        .padding(SPACE_6)
        .gap(SPACE_4)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(16.0, 48.0, p.shadow_strong)
        .child(header)
        .child(col().key("body").w_full().gap(SPACE_3).child(body));
    if let Some(close) = &close {
        let close_modal = Rc::clone(close);
        let close_escape = Rc::clone(close);
        panel = panel
            .modal_tx(true, move |s: &mut S, tx: &mut Tx| close_modal(s, tx))
            .on_escape(move |s: &mut S, tx: &mut Tx| close_escape(s, tx));
    } else {
        panel = panel.modal_tx(true, |_: &mut S, _: &mut Tx| {});
    }
    if let Some(footer) = footer {
        panel = panel.child(
            row()
                .key("footer")
                .w_full()
                .gap(SPACE_2)
                .justify_end()
                .child(footer),
        );
    }

    let mut scrim = el()
        .key(format!("{key}-scrim"))
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .fill(p.backdrop)
        .a11y_hidden();
    if let Some(close) = &close {
        let close_scrim = Rc::clone(close);
        scrim = scrim.on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
            close_scrim(s, tx);
        }));
    }
    el().key(overlay_key)
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .child(scrim)
        .child(
            col()
                .key(format!("{key}-layer"))
                .absolute(0.0, 0.0)
                .w_full()
                .h_full()
                .center()
                .child(panel),
        )
}

/// Right-side drawer with a dimmed scrim, `role="dialog"`, modal focus trap and Escape / scrim
/// dismissal. Mount it only while open (callers usually append the result conditionally).
///
/// The panel is keyed `key`; its close button is `{key}-close`.
#[allow(clippy::too_many_arguments)]
pub fn drawer<S: 'static>(
    p: &Palette,
    key: &str,
    title: &str,
    close_label: &str,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    width: f32,
    body: El,
    footer: Option<El>,
) -> El {
    let width = if width.is_finite() && width > 0.0 {
        width.max(260.0)
    } else {
        420.0
    };
    let close: OverlayTxCallback<S> = Rc::new(on_close);
    let close_modal = Rc::clone(&close);
    let close_escape = Rc::clone(&close);
    let close_scrim = Rc::clone(&close);
    let close_button = Rc::clone(&close);

    let title_key = format!("{key}-title");
    let close_btn = icon_button(
        p,
        &format!("{key}-close"),
        "close",
        close_label,
        true,
        move |s: &mut S, tx: &mut Tx| close_button(s, tx),
    );
    let header = row()
        .key("header")
        .w_full()
        .shrink()
        .h(56.0)
        .px(SPACE_5)
        .gap(SPACE_3)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(header_title(p, &title_key, title))
        .child(close_btn);

    let mut panel = col()
        .key(key)
        .role("dialog")
        .label(title)
        .modal_tx(true, move |s: &mut S, tx: &mut Tx| close_modal(s, tx))
        .on_escape(move |s: &mut S, tx: &mut Tx| close_escape(s, tx))
        .w(width)
        .max_w_frac(0.94)
        .h_full()
        .gap(0.0)
        .fill(p.elevated)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border_strong)
        .shadow(-12.0, 40.0, p.shadow_strong)
        .child(header)
        .child(scroll_bar_y(
            p,
            col()
                .key("body")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .padding(SPACE_5)
                .child(body),
        ));
    if let Some(footer) = footer {
        panel = panel.child(
            row()
                .key("footer")
                .w_full()
                .shrink()
                .px(SPACE_5)
                .py(SPACE_4)
                .gap(SPACE_2)
                .justify_end()
                .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
                .child(footer),
        );
    }

    el().key(format!("{key}-overlay"))
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .child(
            el().key(format!("{key}-scrim"))
                .absolute(0.0, 0.0)
                .w_full()
                .h_full()
                .fill(p.scrim)
                .a11y_hidden()
                .on_press(TxHandler::new(move |s: &mut S, tx: &mut Tx| {
                    close_scrim(s, tx);
                })),
        )
        .child(
            row()
                .key(format!("{key}-layer"))
                .absolute(0.0, 0.0)
                .w_full()
                .h_full()
                .justify_end()
                .child(panel),
        )
}

/// Anchored popover panel below its trigger (start-aligned). Mount the returned element at the
/// root overlay layer so it escapes clipping ancestors. Hidden placeholder when `open` is false.
///
/// The panel is keyed `key`; dismissing via Escape, outside click or a control calls `on_close`.
pub fn popover<S: 'static>(
    p: &Palette,
    key: &str,
    trigger_key: &str,
    open: bool,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    content: El,
) -> El {
    popover_at(
        p,
        key,
        trigger_key,
        open,
        Side::Bottom,
        Align::Start,
        on_close,
        content,
    )
}

/// [`popover`] with an explicit preferred side and alignment. Anchoring flips sides and
/// alignment automatically when the preferred placement overflows the window.
#[allow(clippy::too_many_arguments)]
pub fn popover_at<S: 'static>(
    p: &Palette,
    key: &str,
    trigger_key: &str,
    open: bool,
    side: Side,
    align: Align,
    on_close: impl Fn(&mut S, &mut Tx) + 'static,
    content: El,
) -> El {
    if !open {
        return el().key(key).hidden(true).a11y_hidden();
    }
    let close: OverlayTxCallback<S> = Rc::new(on_close);
    let close_modal = Rc::clone(&close);
    let close_escape = Rc::clone(&close);
    col()
        .key(key)
        .role("dialog")
        .modal_tx(true, move |s: &mut S, tx: &mut Tx| close_modal(s, tx))
        .on_escape(move |s: &mut S, tx: &mut Tx| close_escape(s, tx))
        .focus_return(trigger_key)
        .anchored_fit(trigger_key, side, align, 6.0)
        .w_fit()
        .min_w(180.0)
        .max_w(420.0)
        .padding(SPACE_4)
        .gap(SPACE_3)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(8.0, 28.0, p.shadow_strong)
        .child(content)
}

/// Inline confirmation row with optional danger styling and busy state.
///
/// Root key is `inline-confirm`; buttons are `inline-confirm-yes` and `inline-confirm-no`.
#[allow(clippy::too_many_arguments)]
pub fn inline_confirm<S: 'static>(
    p: &Palette,
    message: &str,
    confirm_label: &str,
    cancel_label: &str,
    danger: bool,
    busy: bool,
    on_confirm: impl Fn(&mut S, &mut Tx) + 'static,
    on_cancel: impl Fn(&mut S, &mut Tx) + 'static,
) -> El {
    let cancel = button(
        p,
        "inline-confirm-no",
        cancel_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        on_cancel,
    );
    let variant = if danger {
        ButtonVariant::Danger
    } else {
        ButtonVariant::Primary
    };
    let confirm = if busy {
        let fg = p.text_inverse;
        let spin = spinner_colored(14.0, fg.alpha(0.35), fg).key("spinner");
        let label = text(confirm_label)
            .key("label")
            .font(theme::label())
            .color(fg)
            .a11y_hidden();
        button_children(
            p,
            "inline-confirm-yes",
            confirm_label,
            vec![spin, label],
            variant,
            ButtonSize::Sm,
            false,
            on_confirm,
        )
    } else {
        button(
            p,
            "inline-confirm-yes",
            confirm_label,
            variant,
            ButtonSize::Sm,
            true,
            on_confirm,
        )
    };
    row()
        .key("inline-confirm")
        .role("alertdialog")
        .label(message)
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(if danger { p.danger_soft } else { p.subtle })
        .border(1.0, if danger { p.danger_border } else { p.border })
        .child(
            text(message)
                .key("inline-confirm-message")
                .font(theme::small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        )
        .child(cancel)
        .child(confirm)
}
