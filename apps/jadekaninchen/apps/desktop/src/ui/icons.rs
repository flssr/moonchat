//! Minimal line icons drawn as vector strokes on a 24x24 grid.
//!
//! Vector glyphs avoid missing Unicode symbol boxes in headless and web builds while keeping
//! icons crisp at any display scale. Icons are decorative: the wrapping control carries the
//! accessible label.

use rune::{canvas, Color, El, LineCap, Shape};

use crate::theme::Palette;

/// Returns a 16 pt icon tinted with the secondary text color.
pub fn icon(p: &Palette, name: &str) -> El {
    icon_colored(name, 16.0, p.text_secondary)
}

/// Returns an icon of `size` points in an explicit color. Decorative for assistive tech.
pub fn icon_colored(name: &str, size: f32, color: Color) -> El {
    let size = if size.is_finite() && size > 0.0 {
        size
    } else {
        16.0
    };
    let ratio = (size / 16.0).clamp(0.8, 1.6);
    let shape = Shape::new().view_box(24.0, 24.0).stroke_svg(
        path_for(name),
        1.75 * ratio,
        LineCap::Round,
        color,
    );
    canvas(shape).size(size, size).a11y_hidden()
}

fn path_for(name: &str) -> &'static str {
    match name {
        "overview" | "grid" | "dashboard" => {
            "M3 3h7v7H3z M14 3h7v7h-7z M14 14h7v7h-7z M3 14h7v7H3z"
        }
        "conversations" | "chat" | "message" => {
            "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
        }
        "presets" | "layers" | "stack" => {
            "M12 2 2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5"
        }
        "persona" | "personas" | "sparkles" => {
            "M12 3l1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5z M19 15l.75 2.25L22 18l-2.25.75L19 21l-.75-2.25L16 18l2.25-.75z"
        }
        "settings" | "gear" => {
            "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"
        }
        "sliders" => "M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6",
        "logs" | "file-text" | "document" => {
            "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M16 13H8 M16 17H8 M10 9H8"
        }
        "search" | "magnify" => "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z M21 21l-4.35-4.35",
        "plus" | "add" => "M12 5v14 M5 12h14",
        "minus" => "M5 12h14",
        "chevron" | "chevron-down" => "M6 9l6 6 6-6",
        "chevron-up" => "M18 15l-6-6-6 6",
        "chevron-right" => "M9 18l6-6-6-6",
        "chevron-left" => "M15 18l-6-6 6-6",
        "close" | "x" => "M18 6 6 18 M6 6l12 12",
        "check" => "M20 6 9 17l-5-5",
        "copy" => {
            "M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2z M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
        }
        "refresh" | "reload" => {
            "M23 4v6h-6 M1 20v-6h6 M3.51 9a9 9 0 0 1 14.85-3.36L23 10 M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
        }
        "trash" | "delete" => {
            "M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6"
        }
        "alert" | "warning" => {
            "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01"
        }
        "info" => "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 16v-4 M12 8h.01",
        "check-circle" => "M22 11.08V12a10 10 0 1 1-5.93-9.14 M22 4 12 14.01l-3-3",
        "play" => "M5 3l14 9-14 9V3z",
        "stop" => "M6 6h12v12H6z",
        "power" => "M18.36 6.64a9 9 0 1 1-12.73 0 M12 2v10",
        "user" => "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
        "key" => {
            "M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"
        }
        "moon" => "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z",
        "sun" => {
            "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 1v2 M12 21v2 M4.22 4.22l1.42 1.42 M18.36 18.36l1.42 1.42 M1 12h2 M21 12h2 M4.22 19.78l1.42-1.42 M18.36 5.64l1.42-1.42"
        }
        "arrow-left" => "M19 12H5 M12 19l-7-7 7-7",
        "arrow-right" => "M5 12h14 M12 5l7 7-7 7",
        "menu" => "M3 12h18 M3 6h18 M3 18h18",
        "more" => {
            "M12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z M19 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z M5 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"
        }
        "eye" => "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
        "eye-off" => {
            "M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24 M1 1l22 22"
        }
        "download" => "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3",
        "upload" => "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M17 8l-5-5-5 5 M12 3v12",
        "external" | "external-link" => {
            "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14 21 3"
        }
        "link" => {
            "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
        }
        "filter" => "M22 3H2l8 9.46V19l4 2v-8.54L22 3z",
        "send" => "M22 2 11 13 M22 2l-7 20-4-9-9-4 20-7z",
        "shield" => "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
        "clock" => "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z M12 6v6l4 2",
        "terminal" => "M4 17l6-6-6-6 M12 19h8",
        "activity" => "M22 12h-4l-3 9L9 3l-3 9H2",
        "lock" => "M19 11H5a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2z M7 11V7a5 5 0 0 1 10 0v4",
        "edit" | "pencil" => "M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z",
        "wifi" => "M5 12.55a11 11 0 0 1 14.08 0 M1.42 9a16 16 0 0 1 21.16 0 M8.53 16.11a6 6 0 0 1 6.95 0 M12 20h.01",
        "database" | "server" => {
            "M12 8c4.97 0 9-1.34 9-3s-4.03-3-9-3-9 1.34-9 3 4.03 3 9 3z M21 12c0 1.66-4 3-9 3s-9-1.34-9-3 M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"
        }
        "zap" | "bolt" => "M13 2 3 14h9l-1 8 10-12h-9l1-8z",
        "brand-opencode" => "M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5z M8 9l3 3-3 3 M13 15h3",
        "brand-dsh" => "M12 2 21 12 12 22 3 12 12 2z M12 7 16 12 12 17 8 12 12 7z",
        "brand-codex" => "M12 2 20.5 7v10L12 22 3.5 17V7L12 2z M12 7v10 M7.5 9.5 12 12l4.5-2.5",
        "brand-antigravity" => "M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
        "brand-custom" => "M12 3v3 M12 18v3 M4.93 4.93l2.12 2.12 M16.95 16.95l2.12 2.12 M3 12h3 M18 12h3 M4.93 19.07l2.12-2.12 M16.95 7.05l2.12-2.12 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
        "dot" => "M12 12h.01",
        _ => "M12 12h.01",
    }
}
