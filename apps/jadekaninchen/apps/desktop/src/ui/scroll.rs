//! Visible scroll bars: Rune viewports scroll without drawing any indicator of their own.

use crate::theme::Palette;
use rune::El;
use rune_kit_core::{ScrollBar, ScrollBarStyle};

fn bar_style(p: &Palette) -> ScrollBarStyle {
    // Always visible: an auto-hiding bar gives no hint that there is more content.
    ScrollBarStyle::neutral(p.dark)
        .thumb(p.border_strong)
        .thumb_hover(p.text_tertiary)
        .inside()
        .always_visible()
}

/// Adds a draggable bar along the right edge of a vertically scrolling, keyed `viewport`.
#[track_caller]
pub fn scroll_bar_y(p: &Palette, viewport: El) -> El {
    viewport.scroll_bar_styled(bar_style(p))
}

/// Adds a draggable bar along the bottom edge of a horizontally scrolling, keyed `viewport`.
#[track_caller]
pub fn scroll_bar_x(p: &Palette, viewport: El) -> El {
    viewport.scroll_bar_styled(bar_style(p).horizontal())
}
