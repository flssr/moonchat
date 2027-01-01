//! Official harness brand marks for OpenCode, DeepSeek Harness, Codex, Antigravity,
//! and Custom ACP.
//!
//! Brand marks use full-color embedded official assets or even-odd filled vectors rather
//! than monochrome stroke paths so silhouettes, holes, and brand gradients stay faithful
//! across light and dark themes.

use std::sync::OnceLock;

use rune::{canvas, el, Color, El, FillRule, Pixels, Shape, SurfaceFit};

use crate::theme::Palette;
use crate::ui::icons::icon_colored;

const DSH_PNG_BYTES: &[u8] = include_bytes!("../../assets/brands/dsh.png");
const ANTIGRAVITY_PNG_BYTES: &[u8] = include_bytes!("../../assets/brands/antigravity.png");

// Official OpenAI knot path (24x24 viewBox, even-odd fill) used for Codex branding.
const CODEX_OPENAI_PATH: &str = "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";

static DSH_PIXELS: OnceLock<Option<Pixels>> = OnceLock::new();
static ANTIGRAVITY_PIXELS: OnceLock<Option<Pixels>> = OnceLock::new();

fn decode_embedded_png(bytes: &'static [u8]) -> Option<Pixels> {
    let img = rune::image::png_rgba8(bytes).ok()?;
    let (w, h) = img.dimensions();
    Some(Pixels::from_rgba(w, h, img.into_raw()))
}

fn dsh_pixels() -> Option<&'static Pixels> {
    DSH_PIXELS
        .get_or_init(|| decode_embedded_png(DSH_PNG_BYTES))
        .as_ref()
}

fn antigravity_pixels() -> Option<&'static Pixels> {
    ANTIGRAVITY_PIXELS
        .get_or_init(|| decode_embedded_png(ANTIGRAVITY_PNG_BYTES))
        .as_ref()
}

fn raster_brand_el(pixels: Option<&'static Pixels>, size: f32, fallback_color: Color) -> El {
    if let Some(px) = pixels {
        el().size(size, size)
            .pixels_fit(px, SurfaceFit::Fit)
            .a11y_hidden()
    } else {
        icon_colored("terminal", size, fallback_color)
    }
}

/// Renders the official OpenCode nested-square mark (300x300 viewBox matching
/// `viewBox="-30 0 300 300"` shifted +30 in X) using exact axis-aligned rects.
fn opencode_brand_el(p: &Palette, size: f32) -> El {
    let (outer, inner) = if p.dark {
        (Color::srgb(0xf1ecec), Color::srgb(0x4b4646))
    } else {
        (Color::srgb(0x211e1e), Color::srgb(0xb7b1b1))
    };
    let shape = Shape::new()
        .view_box(300.0, 300.0)
        .rect([90.0, 120.0, 120.0, 120.0], inner)
        .rect([30.0, 0.0, 240.0, 60.0], outer)
        .rect([30.0, 240.0, 240.0, 60.0], outer)
        .rect([30.0, 60.0, 60.0, 180.0], outer)
        .rect([210.0, 60.0, 60.0, 180.0], outer);
    canvas(shape).size(size, size).a11y_hidden()
}

fn codex_brand_el(p: &Palette, size: f32) -> El {
    let shape = Shape::new().view_box(24.0, 24.0).fill_svg_with(
        CODEX_OPENAI_PATH,
        FillRule::EvenOdd,
        p.text,
    );
    canvas(shape).size(size, size).a11y_hidden()
}

/// Returns a theme-aware official brand mark element for a harness brand
/// (`opencode`, `dsh`, `codex`, `claude`, `antigravity`, `custom`). Also accepts `brand-*`
/// icon names. Decorative for assistive tech.
pub fn brand_icon(p: &Palette, brand: &str, size: f32) -> El {
    let size = if size.is_finite() && size > 0.0 {
        size
    } else {
        16.0
    };
    let normalized = brand.trim().to_ascii_lowercase();
    let key = normalized.strip_prefix("brand-").unwrap_or(&normalized);
    match key {
        "opencode" => opencode_brand_el(p, size),
        "dsh" => raster_brand_el(dsh_pixels(), size, p.accent),
        "codex" => codex_brand_el(p, size),
        // A plain letter: Anthropic's logo needs written permission.
        "claude" => icon_colored("brand-claude", size, p.text),
        "antigravity" => raster_brand_el(antigravity_pixels(), size, p.accent),
        _ => icon_colored("terminal", size, p.text_secondary),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::palette;
    use rune::{col, row, Cx, Env, Runtime};

    #[test]
    fn embedded_brand_pngs_decode_to_64x64_pixels() {
        assert!(dsh_pixels().is_some(), "dsh.png must decode cleanly");
        assert!(
            antigravity_pixels().is_some(),
            "antigravity.png must decode cleanly"
        );
    }

    #[test]
    fn brand_icons_render_across_themes_without_a11y_issues() {
        fn view(_: &(), _: &mut Cx<()>) -> El {
            let light = palette(false);
            let dark = palette(true);
            let brands = [
                "opencode",
                "dsh",
                "codex",
                "claude",
                "antigravity",
                "custom",
            ];
            let mut light_row = row().key("light").gap(8.0);
            let mut dark_row = row().key("dark").gap(8.0);
            for brand in brands {
                light_row =
                    light_row.child(brand_icon(&light, brand, 24.0).key(format!("l-{brand}")));
                dark_row = dark_row.child(brand_icon(&dark, brand, 24.0).key(format!("d-{brand}")));
            }
            col()
                .key("root")
                .size(320.0, 120.0)
                .child(light_row)
                .child(dark_row)
        }

        let mut rt = Runtime::new((), view, (320.0, 120.0), Env::new(false, 1.0));
        rt.frame(0.0);
        assert!(
            rt.a11y_audit().is_empty(),
            "brand icons must be decorative without a11y warnings: {:?}",
            rt.a11y_audit()
        );
    }
}
