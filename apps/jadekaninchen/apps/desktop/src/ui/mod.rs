//! Shared Rune component primitives styled with the Headless UI visual language.
//!
//! Every primitive takes `&Palette` from [`crate::theme`], returns a `rune::El`, and keeps
//! interactive state data-driven: open flags, checked values and busy flags are passed in by
//! the caller, and all mutations flow through callbacks `|s: &mut S, tx: &mut Tx|`.
//!
//! Keys are stable so headless `Runtime` tests can target controls directly. Where a helper
//! derives a key (badges, options, overlay parts), callers can override the root key with
//! `.key(...)` on the returned element.

use rune::{Tx, TxHandler};

pub mod brand_icons;
pub mod buttons;
pub mod card;
pub mod feedback;
pub mod form;
pub mod icons;
pub mod overlay;
pub mod scroll;
pub mod select;
pub mod tabs;
pub mod toast;

#[cfg(test)]
mod tests;

pub use brand_icons::brand_icon;
pub use buttons::{
    button, button_children, button_with_icon, copy_button, icon_button, link_button, ButtonSize,
    ButtonVariant,
};
pub use card::{badge, card, state_badge, BadgeTone};
pub use feedback::{skeleton, spinner};
pub use form::{
    checkbox, field, setting_row, switch_control, switch_setting_row, text_input_control,
    textarea_control,
};
pub use icons::{icon, icon_colored};
pub use overlay::{drawer, form_modal, inline_confirm, modal, modal_blocking, popover, popover_at};
pub use scroll::{scroll_bar_x, scroll_bar_y};
pub use select::{radio_group, select_field};
pub use tabs::{segmented_control, tabs};
pub use toast::{toast_host, toast_host_with_actions, ToastAction, ToastItem, ToastTone};

/// Optional action adapter: accepts `()` for "no handler" or a `Fn(&mut S, &mut Tx)` closure.
///
/// This keeps optional callbacks ergonomic at call sites without forcing `Option<Box<dyn Fn>>`
/// or dummy closures.
pub trait IntoAction<S: 'static> {
    fn into_handler(self) -> Option<TxHandler>;
}

impl<S: 'static> IntoAction<S> for () {
    fn into_handler(self) -> Option<TxHandler> {
        None
    }
}

impl<S: 'static, F: Fn(&mut S, &mut Tx) + 'static> IntoAction<S> for F {
    fn into_handler(self) -> Option<TxHandler> {
        Some(TxHandler::new(self))
    }
}

/// Sanitizes an arbitrary identifier for use inside an element key path.
pub(crate) fn key_part(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    if out.is_empty() {
        out.push_str("item");
    }
    out
}
