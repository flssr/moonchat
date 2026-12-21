//! Shared visual theme: semantic color palette, typography, spacing and radii.
//!
//! The visual language follows the Headless UI / Tailwind docs look: white cards on a
//! near-white page, thin gray borders, rounded corners, very light shadows, an indigo accent
//! and a zinc-based dark mode. Every value here is a semantic token so components and views
//! never hard-code hex colors.

use rune::tok::{Family, TextStyle};
use rune::Color;

/// Spacing scale in logical points (4 pt base grid).
pub const SPACE_1: f32 = 4.0;
pub const SPACE_2: f32 = 8.0;
pub const SPACE_3: f32 = 12.0;
pub const SPACE_4: f32 = 16.0;
pub const SPACE_5: f32 = 20.0;
pub const SPACE_6: f32 = 24.0;
pub const SPACE_7: f32 = 32.0;
pub const SPACE_8: f32 = 40.0;

/// Corner radii in logical points.
pub const RADIUS_SM: f32 = 6.0;
pub const RADIUS_MD: f32 = 8.0;
pub const RADIUS_LG: f32 = 12.0;
pub const RADIUS_XL: f32 = 16.0;
pub const RADIUS_FULL: f32 = 999.0;

/// Standard control heights.
pub const CONTROL_HEIGHT_SM: f32 = 28.0;
pub const CONTROL_HEIGHT_MD: f32 = 36.0;

/// Colors of one sync-state badge, pill or pipeline step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StateColors {
    pub bg: Color,
    pub border: Color,
    pub fg: Color,
}

/// All semantic color tokens for one appearance.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Palette {
    pub dark: bool,

    // Surfaces
    /// Page background behind cards.
    pub bg: Color,
    /// Navigation rail / sidebar background.
    pub rail: Color,
    /// Card and panel surface.
    pub surface: Color,
    /// Subtle inset surface (table headers, code blocks, segmented tracks).
    pub subtle: Color,
    /// Hover fill for interactive rows and controls.
    pub hover: Color,
    /// Pressed / selected fill.
    pub active: Color,
    /// Text input, select and control background.
    pub control: Color,
    /// Elevated surfaces: dialogs, drawers, menus, popovers and toasts.
    pub elevated: Color,

    // Borders
    pub border: Color,
    pub border_strong: Color,

    // Text
    pub text: Color,
    pub text_secondary: Color,
    pub text_tertiary: Color,
    /// Text and icons drawn on accent/danger fills.
    pub text_inverse: Color,

    // Accent
    pub accent: Color,
    pub accent_hover: Color,
    pub accent_soft: Color,
    /// Text drawn on `accent_soft` surfaces.
    pub accent_text: Color,
    /// Focus ring and focused input border color.
    pub focus: Color,

    // Semantic tones
    pub success: Color,
    pub success_soft: Color,
    pub success_border: Color,
    pub warn: Color,
    pub warn_soft: Color,
    pub warn_border: Color,
    pub danger: Color,
    pub danger_soft: Color,
    pub danger_border: Color,

    // Sync states
    pub state_live: StateColors,
    pub state_syncing: StateColors,
    pub state_ready: StateColors,
    pub state_connecting: StateColors,
    pub state_disconnected: StateColors,

    // Overlays
    /// Strong dimming layer behind dialogs.
    pub backdrop: Color,
    /// Lighter dimming layer behind drawers and anchored surfaces.
    pub scrim: Color,

    // Code / log surfaces
    pub code_bg: Color,
    pub code_text: Color,

    // Elevation and switch knob (supporting tokens)
    pub shadow: Color,
    pub shadow_soft: Color,
    pub shadow_strong: Color,
    pub knob: Color,
}

impl Palette {
    /// Maps a sync-state string (case-insensitive, tolerant of whitespace) to badge colors.
    /// Unknown states fall back to the disconnected palette.
    pub fn state_colors(&self, state: &str) -> StateColors {
        match state.trim().to_ascii_uppercase().as_str() {
            "LIVE" => self.state_live,
            "SYNCING" => self.state_syncing,
            "READY" => self.state_ready,
            "CONNECTING" => self.state_connecting,
            _ => self.state_disconnected,
        }
    }
}

/// Free-function form of [`Palette::state_colors`].
pub fn state_colors(p: &Palette, state: &str) -> StateColors {
    p.state_colors(state)
}

/// Canonical uppercase display label for a known sync state, or `None` when unknown.
pub fn canonical_state(state: &str) -> Option<&'static str> {
    match state.trim().to_ascii_uppercase().as_str() {
        "LIVE" => Some("LIVE"),
        "SYNCING" => Some("SYNCING"),
        "READY" => Some("READY"),
        "CONNECTING" => Some("CONNECTING"),
        "DISCONNECTED" => Some("DISCONNECTED"),
        _ => None,
    }
}

/// Returns the light or dark palette.
pub fn palette(dark: bool) -> Palette {
    if dark {
        dark_palette()
    } else {
        light_palette()
    }
}

fn light_palette() -> Palette {
    let success_soft = Color::srgb(0xecfdf5);
    let warn_soft = Color::srgb(0xfffbeb);
    let danger_soft = Color::srgb(0xfef2f2);
    let accent_soft = Color::srgb(0xeef2ff);
    let black = Color::BLACK;
    Palette {
        dark: false,
        bg: Color::srgb(0xf9fafb),
        rail: Color::srgb(0xffffff),
        surface: Color::srgb(0xffffff),
        subtle: Color::srgb(0xf3f4f6),
        hover: Color::srgb(0xf3f4f6),
        active: Color::srgb(0xe5e7eb),
        control: Color::srgb(0xffffff),
        elevated: Color::srgb(0xffffff),
        border: Color::srgb(0xe5e7eb),
        border_strong: Color::srgb(0xd1d5db),
        text: Color::srgb(0x111827),
        text_secondary: Color::srgb(0x6b7280),
        text_tertiary: Color::srgb(0x9ca3af),
        text_inverse: Color::srgb(0xffffff),
        accent: Color::srgb(0x4f46e5),
        accent_hover: Color::srgb(0x4338ca),
        accent_soft,
        accent_text: Color::srgb(0x4338ca),
        focus: Color::srgb(0x6366f1),
        success: Color::srgb(0x059669),
        success_soft,
        success_border: Color::srgb(0xa7f3d0),
        warn: Color::srgb(0xd97706),
        warn_soft,
        warn_border: Color::srgb(0xfde68a),
        danger: Color::srgb(0xdc2626),
        danger_soft,
        danger_border: Color::srgb(0xfecaca),
        state_live: StateColors {
            bg: success_soft,
            border: Color::srgb(0xa7f3d0),
            fg: Color::srgb(0x059669),
        },
        state_syncing: StateColors {
            bg: accent_soft,
            border: Color::srgb(0xc7d2fe),
            fg: Color::srgb(0x4338ca),
        },
        state_ready: StateColors {
            bg: Color::srgb(0xf0f9ff),
            border: Color::srgb(0xbae6fd),
            fg: Color::srgb(0x0369a1),
        },
        state_connecting: StateColors {
            bg: warn_soft,
            border: Color::srgb(0xfde68a),
            fg: Color::srgb(0xd97706),
        },
        state_disconnected: StateColors {
            bg: danger_soft,
            border: Color::srgb(0xfecaca),
            fg: Color::srgb(0xdc2626),
        },
        backdrop: black.alpha(0.45),
        scrim: black.alpha(0.32),
        code_bg: Color::srgb(0xf3f4f6),
        code_text: Color::srgb(0x1f2937),
        shadow: black.alpha(0.07),
        shadow_soft: black.alpha(0.05),
        shadow_strong: black.alpha(0.18),
        knob: Color::srgb(0xffffff),
    }
}

fn dark_palette() -> Palette {
    let success_soft = Color::srgb(0x064e3b).alpha(0.45);
    let warn_soft = Color::srgb(0x78350f).alpha(0.45);
    let danger_soft = Color::srgb(0x7f1d1d).alpha(0.45);
    let accent_soft = Color::srgb(0x312e81).alpha(0.45);
    let black = Color::BLACK;
    Palette {
        dark: true,
        bg: Color::srgb(0x09090b),
        rail: Color::srgb(0x111113),
        surface: Color::srgb(0x18181b),
        subtle: Color::srgb(0x27272a),
        hover: Color::srgb(0x27272a),
        active: Color::srgb(0x3f3f46),
        control: Color::srgb(0x111113),
        elevated: Color::srgb(0x202024),
        border: Color::srgb(0x27272a),
        border_strong: Color::srgb(0x3f3f46),
        text: Color::srgb(0xfafafa),
        text_secondary: Color::srgb(0xa1a1aa),
        text_tertiary: Color::srgb(0x71717a),
        text_inverse: Color::srgb(0x09090b),
        accent: Color::srgb(0x818cf8),
        accent_hover: Color::srgb(0xa5b4fc),
        accent_soft,
        accent_text: Color::srgb(0xc7d2fe),
        focus: Color::srgb(0xa5b4fc),
        success: Color::srgb(0x34d399),
        success_soft,
        success_border: Color::srgb(0x065f46),
        warn: Color::srgb(0xfbbf24),
        warn_soft,
        warn_border: Color::srgb(0x92400e),
        danger: Color::srgb(0xf87171),
        danger_soft,
        danger_border: Color::srgb(0x991b1b),
        state_live: StateColors {
            bg: success_soft,
            border: Color::srgb(0x065f46),
            fg: Color::srgb(0x34d399),
        },
        state_syncing: StateColors {
            bg: accent_soft,
            border: Color::srgb(0x3730a3),
            fg: Color::srgb(0xc7d2fe),
        },
        state_ready: StateColors {
            bg: Color::srgb(0x0c4a6e).alpha(0.45),
            border: Color::srgb(0x075985),
            fg: Color::srgb(0x38bdf8),
        },
        state_connecting: StateColors {
            bg: warn_soft,
            border: Color::srgb(0x92400e),
            fg: Color::srgb(0xfbbf24),
        },
        state_disconnected: StateColors {
            bg: danger_soft,
            border: Color::srgb(0x991b1b),
            fg: Color::srgb(0xf87171),
        },
        backdrop: black.alpha(0.65),
        scrim: black.alpha(0.50),
        code_bg: Color::srgb(0x18181b),
        code_text: Color::srgb(0xe4e4e7),
        shadow: black.alpha(0.45),
        shadow_soft: black.alpha(0.32),
        shadow_strong: black.alpha(0.60),
        knob: Color::srgb(0xfafafa),
    }
}

/// One physical pixel expressed in logical points for the given display scale.
pub fn hairline(scale: f32) -> f32 {
    if scale.is_finite() && scale > 0.0 {
        1.0 / scale
    } else {
        1.0
    }
}

// ---------------------------------------------------------------------------
// Typography (Inter is the embedded sans serif; monospace only for keys/logs)
// ---------------------------------------------------------------------------

/// Page-level hero title.
pub fn display() -> TextStyle {
    TextStyle::new(24.0, 700.0).lh(32.0).tracking(-0.2)
}

/// Page or large card title.
pub fn title() -> TextStyle {
    TextStyle::new(18.0, 600.0).lh(26.0).tracking(-0.1)
}

/// Section / dialog heading.
pub fn heading() -> TextStyle {
    TextStyle::new(15.0, 600.0).lh(22.0)
}

/// Compact sub-heading.
pub fn subheading() -> TextStyle {
    TextStyle::new(13.5, 600.0).lh(20.0)
}

/// Default paragraph and input text.
pub fn body() -> TextStyle {
    TextStyle::new(14.0, 400.0).lh(20.0)
}

/// Buttons, field labels and navigation items.
pub fn label() -> TextStyle {
    TextStyle::new(13.0, 500.0).lh(18.0)
}

/// Secondary and helper text.
pub fn small() -> TextStyle {
    TextStyle::new(12.5, 400.0).lh(18.0)
}

/// Eyebrow labels, badges and tiny meta text.
pub fn caption() -> TextStyle {
    TextStyle::new(11.5, 600.0).lh(16.0)
}

/// Monospace keys, commands and code.
pub fn mono() -> TextStyle {
    TextStyle::new(12.5, 400.0).lh(18.0).family(Family::Mono)
}

/// Smaller monospace for chips and dense metadata.
pub fn mono_small() -> TextStyle {
    TextStyle::new(11.5, 400.0).lh(16.0).family(Family::Mono)
}

/// Monospace log lines.
pub fn code() -> TextStyle {
    TextStyle::new(12.5, 400.0).lh(19.0).family(Family::Mono)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(c: Color) -> String {
        let s = c.hex();
        s[..7].to_ascii_lowercase()
    }

    #[test]
    fn light_palette_matches_contract_tokens() {
        let p = palette(false);
        assert!(!p.dark);
        assert_eq!(hex(p.bg), "#f9fafb");
        assert_eq!(hex(p.surface), "#ffffff");
        assert_eq!(hex(p.subtle), "#f3f4f6");
        assert_eq!(hex(p.hover), "#f3f4f6");
        assert_eq!(hex(p.active), "#e5e7eb");
        assert_eq!(hex(p.border), "#e5e7eb");
        assert_eq!(hex(p.border_strong), "#d1d5db");
        assert_eq!(hex(p.text), "#111827");
        assert_eq!(hex(p.text_secondary), "#6b7280");
        assert_eq!(hex(p.text_tertiary), "#9ca3af");
        assert_eq!(hex(p.accent), "#4f46e5");
        assert_eq!(hex(p.accent_hover), "#4338ca");
        assert_eq!(hex(p.accent_soft), "#eef2ff");
        assert_eq!(hex(p.success), "#059669");
        assert_eq!(hex(p.warn), "#d97706");
        assert_eq!(hex(p.danger), "#dc2626");
        assert_eq!(p.text_inverse, Color::WHITE);
    }

    #[test]
    fn dark_palette_matches_contract_tokens() {
        let p = palette(true);
        assert!(p.dark);
        assert_eq!(hex(p.bg), "#09090b");
        assert_eq!(hex(p.surface), "#18181b");
        assert_eq!(hex(p.subtle), "#27272a");
        assert_eq!(hex(p.hover), "#27272a");
        assert_eq!(hex(p.active), "#3f3f46");
        assert_eq!(hex(p.border), "#27272a");
        assert_eq!(hex(p.border_strong), "#3f3f46");
        assert_eq!(hex(p.text), "#fafafa");
        assert_eq!(hex(p.text_secondary), "#a1a1aa");
        assert_eq!(hex(p.text_tertiary), "#71717a");
        assert_eq!(hex(p.accent), "#818cf8");
        assert_eq!(hex(p.accent_hover), "#a5b4fc");
        assert_eq!(hex(p.accent_soft), "#312e81");
        assert!(p.accent_soft.a > 0.0 && p.accent_soft.a < 1.0);
        // Overlays stay translucent so the page shows through.
        assert!(p.backdrop.a > 0.0 && p.backdrop.a < 1.0);
        assert!(p.scrim.a > 0.0 && p.scrim.a < 1.0);
    }

    #[test]
    fn state_mapping_is_case_insensitive_and_falls_back() {
        let p = palette(false);
        assert_eq!(p.state_colors("LIVE"), p.state_live);
        assert_eq!(p.state_colors("  syncing "), p.state_syncing);
        assert_eq!(p.state_colors("Ready"), p.state_ready);
        assert_eq!(p.state_colors("CONNECTING"), p.state_connecting);
        assert_eq!(p.state_colors("DISCONNECTED"), p.state_disconnected);
        assert_eq!(p.state_colors("weird"), p.state_disconnected);
        assert_eq!(state_colors(&p, "live"), p.state_live);
        assert_eq!(canonical_state(" live "), Some("LIVE"));
        assert_eq!(canonical_state("nope"), None);
        // Every sync state has distinct foreground colors.
        let fgs = [
            p.state_live.fg,
            p.state_syncing.fg,
            p.state_ready.fg,
            p.state_connecting.fg,
            p.state_disconnected.fg,
        ];
        for i in 0..fgs.len() {
            for j in (i + 1)..fgs.len() {
                assert_ne!(fgs[i], fgs[j], "state colors {i} and {j} collide");
            }
        }
    }

    #[test]
    fn hairline_and_typography_scale() {
        assert!((hairline(2.0) - 0.5).abs() < 1e-6);
        assert_eq!(hairline(0.0), 1.0);
        assert_eq!(hairline(f32::NAN), 1.0);
        assert!(body().size > small().size);
        assert_eq!(mono().family, Family::Mono);
        assert_eq!(body().family, Family::Sans);
    }
}
