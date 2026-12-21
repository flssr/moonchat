//! Bottom-right toast stack with optional inline action buttons.

use std::rc::Rc;

use rune::{col, row, text, El, Tx};

use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};

use super::buttons::{button, icon_button, ButtonSize, ButtonVariant};
use super::icons::icon_colored;

/// Visual tone of a toast notification.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToastTone {
    Info,
    Success,
    Warn,
    Error,
}

/// Optional inline action shown beside a toast message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToastAction {
    /// Identifier passed back to the action handler.
    pub id: String,
    /// Visible button label.
    pub label: String,
}

impl ToastAction {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
        }
    }
}

/// One toast entry rendered by [`toast_host`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ToastItem {
    pub id: String,
    pub message: String,
    pub detail: Option<String>,
    pub tone: ToastTone,
    pub action: Option<ToastAction>,
}

impl ToastItem {
    pub fn new(id: impl Into<String>, message: impl Into<String>, tone: ToastTone) -> Self {
        Self {
            id: id.into(),
            message: message.into(),
            detail: None,
            tone,
            action: None,
        }
    }

    pub fn info(id: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(id, message, ToastTone::Info)
    }

    pub fn success(id: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(id, message, ToastTone::Success)
    }

    pub fn warn(id: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(id, message, ToastTone::Warn)
    }

    pub fn error(id: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(id, message, ToastTone::Error)
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn with_action(mut self, id: impl Into<String>, label: impl Into<String>) -> Self {
        self.action = Some(ToastAction::new(id, label));
        self
    }
}

type DismissFn<S> = Rc<dyn Fn(&mut S, &mut Tx, &str)>;
type ActionFn<S> = Rc<dyn Fn(&mut S, &mut Tx, &str, &str)>;

fn tone_style(p: &Palette, tone: ToastTone) -> (rune::Color, &'static str, rune::Color) {
    match tone {
        ToastTone::Info => (p.accent, "info", p.border_strong),
        ToastTone::Success => (p.success, "check-circle", p.success_border),
        ToastTone::Warn => (p.warn, "alert", p.warn_border),
        ToastTone::Error => (p.danger, "alert", p.danger_border),
    }
}

fn build_toast_host<S: 'static>(
    p: &Palette,
    toasts: &[ToastItem],
    dismiss: DismissFn<S>,
    action_handler: Option<ActionFn<S>>,
) -> El {
    let mut host = col()
        .key("toast-host")
        .role("region")
        .label("Notifications")
        .pin(None, None, Some(SPACE_4), Some(SPACE_4))
        .w(360.0)
        .gap(SPACE_2);
    if toasts.is_empty() {
        return host.hidden(true);
    }

    for item in toasts {
        let (tone_color, icon_name, border) = tone_style(p, item.tone);
        let toast_key = format!("toast-{}", super::key_part(&item.id));
        let mut message_col = col().key("text").grow(1.0).shrink().gap(2.0).child(
            text(item.message.clone())
                .key("message")
                .font(theme::small())
                .color(p.text)
                .wrap(),
        );
        if let Some(detail) = &item.detail {
            message_col = message_col.child(
                text(detail.clone())
                    .key("detail")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            );
        }

        let mut card = row()
            .key(toast_key)
            .role(if item.tone == ToastTone::Error {
                "alert"
            } else {
                "status"
            })
            .w_full()
            .gap(10.0)
            .items_start()
            .padding(SPACE_3)
            .radius(RADIUS_MD)
            .fill(p.elevated)
            .border(1.0, border)
            .shadow(6.0, 20.0, p.shadow_strong)
            .child(icon_colored(icon_name, 16.0, tone_color).key("icon"))
            .child(message_col);

        if let Some(action) = &item.action {
            let action_key = format!("toast-{}-action", super::key_part(&item.id));
            let toast_id = item.id.clone();
            let action_id = action.id.clone();
            let label = action.label.clone();
            let action_el = if let Some(handler) = &action_handler {
                let handler = Rc::clone(handler);
                button(
                    p,
                    &action_key,
                    &label,
                    ButtonVariant::Ghost,
                    ButtonSize::Sm,
                    true,
                    move |s: &mut S, tx: &mut Tx| {
                        handler(s, tx, &toast_id, &action_id);
                    },
                )
            } else {
                let dismiss_action = Rc::clone(&dismiss);
                button(
                    p,
                    &action_key,
                    &label,
                    ButtonVariant::Ghost,
                    ButtonSize::Sm,
                    true,
                    move |s: &mut S, tx: &mut Tx| {
                        dismiss_action(s, tx, &toast_id);
                    },
                )
            };
            card = card.child(action_el);
        }

        let dismiss_key = format!("toast-{}-dismiss", super::key_part(&item.id));
        let dismiss_id = item.id.clone();
        let dismiss_btn_cb = Rc::clone(&dismiss);
        let dismiss_btn = icon_button(
            p,
            &dismiss_key,
            "close",
            "Dismiss",
            true,
            move |s: &mut S, tx: &mut Tx| {
                dismiss_btn_cb(s, tx, &dismiss_id);
            },
        );
        card = card.child(dismiss_btn);
        host = host.child(card);
    }
    host
}

/// Bottom-right toast stack. Clicking a toast's action button dismisses that toast; use
/// [`toast_host_with_actions`] when actions need their own handlers.
pub fn toast_host<S: 'static>(
    p: &Palette,
    toasts: &[ToastItem],
    on_dismiss: impl Fn(&mut S, &mut Tx, &str) + 'static,
) -> El {
    let dismiss: DismissFn<S> = Rc::new(on_dismiss);
    build_toast_host(p, toasts, dismiss, None)
}

/// [`toast_host`] whose action buttons call `on_action(s, tx, toast_id, action_id)`.
pub fn toast_host_with_actions<S: 'static>(
    p: &Palette,
    toasts: &[ToastItem],
    on_dismiss: impl Fn(&mut S, &mut Tx, &str) + 'static,
    on_action: impl Fn(&mut S, &mut Tx, &str, &str) + 'static,
) -> El {
    let dismiss: DismissFn<S> = Rc::new(on_dismiss);
    let action: ActionFn<S> = Rc::new(on_action);
    build_toast_host(p, toasts, dismiss, Some(action))
}
