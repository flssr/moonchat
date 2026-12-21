//! Loading and placeholder feedback: spinner ring and skeleton bars.

use rune::{canvas, el, Color, El, LineCap, LoopSpec, Shape};

use crate::theme::{Palette, RADIUS_SM};

/// Rotating arc spinner in the accent color.
pub fn spinner(p: &Palette, size: f32) -> El {
    spinner_colored(size, p.border_strong.alpha(0.6), p.accent)
}

/// Spinner drawn in caller-provided colors (used on colored buttons and toasts).
pub(crate) fn spinner_colored(size: f32, track: Color, ink: Color) -> El {
    let size = if size.is_finite() && size > 0.0 {
        size
    } else {
        16.0
    };
    let stroke = (size * 0.12).clamp(1.4, 2.4);
    let ring = Shape::new().view_box(16.0, 16.0).stroke_svg(
        "M8 2a6 6 0 1 0 0 12a6 6 0 1 0 0-12",
        stroke,
        LineCap::Round,
        track,
    );
    let arc = Shape::new().view_box(16.0, 16.0).stroke_svg(
        "M8 2a6 6 0 0 1 5.2 3",
        stroke,
        LineCap::Round,
        ink,
    );
    el().role("progressbar")
        .label("Loading")
        .size(size, size)
        .child(
            canvas(ring)
                .key("ring")
                .absolute(0.0, 0.0)
                .size(size, size)
                .a11y_hidden(),
        )
        .child(
            canvas(arc)
                .key("arc")
                .absolute(0.0, 0.0)
                .size(size, size)
                .looping(LoopSpec::rotation(0.9).essential(true))
                .a11y_hidden(),
        )
}

/// Rounded gray placeholder block for not-yet-loaded content.
pub fn skeleton(p: &Palette, w: f32, h: f32) -> El {
    el().size(w.max(1.0), h.max(1.0))
        .radius(RADIUS_SM)
        .fill(p.subtle)
        .a11y_hidden()
}
