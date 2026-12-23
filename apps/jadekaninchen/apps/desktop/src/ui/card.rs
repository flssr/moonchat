//! Cards, pills and sync-state badges.

use rune::{col, el, row, text, El};

use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_LG, SPACE_2, SPACE_3, SPACE_4, SPACE_5};

/// Semantic tone for [`badge`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadgeTone {
    Neutral,
    Accent,
    Success,
    Warn,
    Danger,
}

impl BadgeTone {
    fn slug(self) -> &'static str {
        match self {
            Self::Neutral => "neutral",
            Self::Accent => "accent",
            Self::Success => "success",
            Self::Warn => "warn",
            Self::Danger => "danger",
        }
    }

    fn colors(self, p: &Palette) -> (rune::Color, rune::Color, rune::Color) {
        match self {
            Self::Neutral => (p.subtle, p.border, p.text_secondary),
            Self::Accent => (p.accent_soft, p.accent.alpha(0.35), p.accent_text),
            Self::Success => (p.success_soft, p.success_border, p.success),
            Self::Warn => (p.warn_soft, p.warn_border, p.warn),
            Self::Danger => (p.danger_soft, p.danger_border, p.danger),
        }
    }
}

/// White surface card with optional title, description and header-right slot.
///
/// The root uses `key`; internal header/body keys are scoped under it. `children` are stacked
/// vertically with consistent gap.
pub fn card(
    p: &Palette,
    key: &str,
    title: Option<&str>,
    desc: Option<&str>,
    right: Option<El>,
    children: Vec<El>,
) -> El {
    let mut root = col()
        .key(key)
        .w_full()
        .padding(SPACE_5)
        .gap(SPACE_4)
        .fill(p.surface)
        .radius(RADIUS_LG)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow);

    let has_header = title.is_some() || desc.is_some() || right.is_some();
    if has_header {
        let mut heading_col = col().key("heading").grow(1.0).shrink().gap(2.0);
        if let Some(title) = title {
            heading_col = heading_col.child(
                text(title)
                    .key(format!("{key}-title"))
                    .role("heading")
                    .level(2)
                    .font(theme::heading())
                    .color(p.text)
                    .wrap(),
            );
        }
        if let Some(desc) = desc {
            heading_col = heading_col.child(
                text(desc)
                    .key(format!("{key}-desc"))
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            );
        }
        let mut header = row()
            .key("header")
            .w_full()
            .gap(SPACE_3)
            .items_start()
            .child(heading_col);
        if let Some(right) = right {
            header = header.child(row().key("right").center_y().shrink().child(right));
        }
        root = root.child(header);
    }

    if !children.is_empty() {
        root = root.child(col().key("body").w_full().gap(SPACE_3).children(children));
    }
    root
}

/// Pill badge in one of the semantic tones.
pub fn badge(p: &Palette, label: &str, tone: BadgeTone) -> El {
    let (bg, border, fg) = tone.colors(p);
    row()
        .key(format!("badge-{}", tone.slug()))
        .h(20.0)
        .px(SPACE_2)
        .gap(5.0)
        .center_y()
        .radius(RADIUS_FULL)
        .fill(bg)
        .border(1.0, border)
        .child(text(label).key("label").font(theme::caption()).color(fg))
}

/// Sync-state badge with a colored dot, mapped through the palette's state tokens.
pub fn state_badge(p: &Palette, sync_state: &str) -> El {
    let upper = theme::canonical_state(sync_state)
        .map(|s| s.to_owned())
        .unwrap_or_else(|| {
            let trimmed = sync_state.trim().to_ascii_uppercase();
            if trimmed.is_empty() {
                "UNKNOWN".to_owned()
            } else {
                trimmed
            }
        });
    let colors = p.state_colors(sync_state);
    row()
        .key(format!(
            "state-badge-{}",
            super::key_part(&upper).to_lowercase()
        ))
        .role("status")
        .label(upper.clone())
        .h(22.0)
        .px(9.0)
        .gap(6.0)
        .center_y()
        .radius(RADIUS_FULL)
        .fill(colors.bg)
        .border(1.0, colors.border)
        .child(
            el().key("dot")
                .size(6.0, 6.0)
                .radius(3.0)
                .fill(colors.fg)
                .a11y_hidden(),
        )
        .child(
            text(upper)
                .key("label")
                .font(theme::caption())
                .color(colors.fg)
                .a11y_hidden(),
        )
}
