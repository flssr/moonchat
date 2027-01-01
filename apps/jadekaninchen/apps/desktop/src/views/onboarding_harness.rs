//! Step 2 harness discovery cards, inline remediation, and quick connection test
//! for onboarding and quick-add.

use super::onboarding_quickcheck::{quick_check_card, remediation_banner};
use crate::actions;
use crate::logic::engine_status;
use crate::logic::harness::{self as harness_logic, AvailabilityTone, DEFAULT_HARNESS_ID};
use crate::model::{HarnessProbeReport, PresetItem};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Cursor, El, Tx};

fn badge_tone(tone: AvailabilityTone) -> BadgeTone {
    match tone {
        AvailabilityTone::Success => BadgeTone::Success,
        AvailabilityTone::Warn => BadgeTone::Warn,
        AvailabilityTone::Danger => BadgeTone::Danger,
        AvailabilityTone::Neutral => BadgeTone::Neutral,
    }
}

fn skeleton_grid(p: &Palette, s: &State) -> El {
    let make_row = |idx: usize| {
        row()
            .key(format!("onboarding-skeleton-row-{idx}"))
            .w_full()
            .gap(SPACE_3)
            .child(
                col()
                    .key(format!("sk-card-{}", idx * 2))
                    .grow(1.0)
                    .min_w(0.0)
                    .padding(SPACE_3)
                    .gap(SPACE_2)
                    .radius(RADIUS_MD)
                    .fill(p.surface)
                    .border(1.0, p.border)
                    .child(ui::skeleton(p, 140.0, 16.0).key("t"))
                    .child(ui::skeleton(p, 96.0, 14.0).key("b"))
                    .child(ui::skeleton(p, 180.0, 12.0).key("s")),
            )
            .child(
                col()
                    .key(format!("sk-card-{}", idx * 2 + 1))
                    .grow(1.0)
                    .min_w(0.0)
                    .padding(SPACE_3)
                    .gap(SPACE_2)
                    .radius(RADIUS_MD)
                    .fill(p.surface)
                    .border(1.0, p.border)
                    .child(ui::skeleton(p, 140.0, 16.0).key("t"))
                    .child(ui::skeleton(p, 96.0, 14.0).key("b"))
                    .child(ui::skeleton(p, 180.0, 12.0).key("s")),
            )
    };
    col()
        .key("onboarding-probe-skeleton")
        .role("status")
        .label(s.t("harnessProbing"))
        .w_full()
        .gap(SPACE_3)
        .child(make_row(0))
        .child(make_row(1))
}

fn brand_card(
    s: &State,
    p: &Palette,
    profile: &PresetItem,
    probe: Option<&HarnessProbeReport>,
    selected: bool,
) -> El {
    let brand = harness_logic::normalize_brand(profile);
    let icon_name = harness_logic::brand_icon_name(&brand);
    let avail = probe
        .map(engine_status::probe_availability)
        .unwrap_or("unknown");
    let status_label = s.t(harness_logic::availability_label_key(avail));
    let tone = badge_tone(harness_logic::availability_tone(avail));
    let version = probe
        .and_then(|r| r.version.as_deref())
        .filter(|v| !v.trim().is_empty())
        .map(|v| format!("v{v}"));
    let summary = if let Some(probe) = probe {
        match avail {
            "unverified" => s.t("harnessStatusUnverified"),
            "failed" => probe
                .verification
                .as_ref()
                .and_then(|verification| verification.error.as_ref())
                .map(|error| crate::views::connection_error::localize_human_error(s, error).title)
                .unwrap_or_else(|| s.t("harnessStatusFailed")),
            _ => crate::views::connection_error::localize_probe_auth(s, probe),
        }
    } else if !profile.command.trim().is_empty() {
        profile.command.clone()
    } else {
        s.t(harness_logic::brand_description_key(&brand))
    };

    let indicator = el()
        .key("radio")
        .size(16.0, 16.0)
        .center()
        .radius(8.0)
        .fill(p.control)
        .border(1.0, if selected { p.accent } else { p.border_strong })
        .a11y_hidden();
    let indicator = if selected {
        indicator.child(
            el().key("dot")
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.accent)
                .a11y_hidden(),
        )
    } else {
        indicator
    };

    let mut meta_row = row()
        .key("meta")
        .w_full()
        .gap(6.0)
        .center_y()
        .flex_wrap()
        .child(ui::badge(p, &status_label, tone).key("status"));
    if let Some(ver) = version {
        meta_row = meta_row.child(
            text(ver)
                .key("version")
                .font(theme::mono_small())
                .color(p.text_tertiary)
                .a11y_hidden(),
        );
    }

    let id = profile.id.clone();
    let model_default = profile.model.clone().unwrap_or_default();
    let key = format!("onboarding-preset-option-{}", ui::key_part(&profile.id));
    let aria_label = format!("{} ({})", profile.name, status_label);
    col()
        .key(key)
        .role("radio")
        .label(aria_label)
        .checked(selected)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_3)
        .gap(6.0)
        .radius(RADIUS_MD)
        .fill(if selected { p.accent_soft } else { p.surface })
        .border(
            1.0,
            if selected {
                p.accent.alpha(0.55)
            } else {
                p.border
            },
        )
        .hover_fill(if selected { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .on_press(move |s: &mut State, _tx: &mut Tx| {
            s.onboarding.preset_id = id.clone();
            s.onboarding.user_selected_preset = true;
            s.onboarding.selected_model = model_default.clone();
            s.onboarding.test_result = None;
            s.onboarding.tested_key.clear();
            s.onboarding.auto_test_key.clear();
            s.onboarding.testing = false;
            s.onboarding.confirm_unready_harness = false;
            actions::maybe_auto_discover_onboarding_models(s);
            actions::maybe_auto_test_onboarding_harness(s);
        })
        .child(
            row()
                .key("head")
                .w_full()
                .gap(8.0)
                .center_y()
                .child(indicator)
                .child(ui::brand_icon(p, icon_name, 18.0).key("brand-icon"))
                .child(
                    text(&profile.name)
                        .key("title")
                        .font(theme::label())
                        .color(if selected { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .truncate()
                        .a11y_hidden(),
                ),
        )
        .child(meta_row)
        .child(
            text(summary)
                .key("summary")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .truncate()
                .a11y_hidden(),
        )
}

fn two_col_cards(
    s: &State,
    p: &Palette,
    group_key: &str,
    items: &[&PresetItem],
    selected_id: &str,
) -> El {
    let mut container = col().key(group_key).w_full().gap(SPACE_2);
    for (row_idx, chunk) in items.chunks(2).enumerate() {
        let mut r = row()
            .key(format!("{group_key}-r-{row_idx}"))
            .w_full()
            .gap(SPACE_2)
            .items_stretch();
        for profile in chunk {
            let probe = s.harness_probes.get(&profile.id);
            r = r.child(brand_card(s, p, profile, probe, selected_id == profile.id));
        }
        if chunk.len() == 1 {
            r = r.child(el().key("spacer").grow(1.0).min_w(0.0).a11y_hidden());
        }
        container = container.child(r);
    }
    container
}

pub(super) fn harness_picker_section(
    s: &State,
    p: &Palette,
    legend: String,
    hint: String,
    overlays: &mut Vec<El>,
) -> El {
    let default_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or(DEFAULT_HARNESS_ID);
    let selected_id = crate::logic::onboarding::effective_preset_id(
        &s.presets,
        &s.onboarding.preset_id,
        default_id,
    )
    .unwrap_or_else(|| s.onboarding.preset_id.clone());

    let rescan_btn = ui::button_with_icon(
        p,
        "onboarding-harness-rescan",
        "refresh",
        &s.t(if s.harness_probing {
            "harnessProbing"
        } else {
            "harnessRescan"
        }),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !s.harness_probing,
        |s: &mut State, _tx: &mut Tx| actions::probe_harnesses(s, None, false),
    );

    let header = row()
        .key("onboarding-presets-head")
        .w_full()
        .gap(SPACE_2)
        .items_start()
        .child(
            col()
                .key("text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(
                    text(legend.clone())
                        .key("label")
                        .font(theme::label())
                        .color(p.text),
                )
                .child(
                    text(hint)
                        .key("field-hint")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                ),
        )
        .child(rescan_btn);

    let mut section = col()
        .key("onboarding-presets-field")
        .w_full()
        .gap(SPACE_3)
        .child(header);

    if s.presets.is_empty() {
        return section.child(
            text(s.t("onboardingNoPresets"))
                .key("onboarding-no-presets")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }

    if s.harness_probing && s.harness_probes.is_empty() {
        return section.child(skeleton_grid(p, s));
    }

    let (ready, setup) =
        harness_logic::partition_onboarding_profiles(&s.presets, &s.harness_probes);
    let mut group = col()
        .key("onboarding-presets")
        .role("radiogroup")
        .label(legend)
        .w_full()
        .gap(SPACE_3);
    if !ready.is_empty() {
        group = group
            .child(
                text(s.tf(
                    "onboardingGroupReady",
                    &[("count", &ready.len().to_string())],
                ))
                .key("onboarding-group-ready-label")
                .font(theme::caption())
                .color(p.success),
            )
            .child(two_col_cards(
                s,
                p,
                "onboarding-group-ready",
                &ready,
                &selected_id,
            ));
    }
    if !setup.is_empty() {
        group = group
            .child(
                text(s.tf(
                    "onboardingGroupSetup",
                    &[("count", &setup.len().to_string())],
                ))
                .key("onboarding-group-setup-label")
                .font(theme::caption())
                .color(p.text_secondary),
            )
            .child(two_col_cards(
                s,
                p,
                "onboarding-group-setup",
                &setup,
                &selected_id,
            ));
    }
    section = section.child(group);

    if let Some(selected_profile) = s.presets.iter().find(|item| item.id == selected_id) {
        if let Some(probe) = s.harness_probes.get(&selected_profile.id) {
            if engine_status::probe_availability(probe) != "ready" {
                section = section.child(remediation_banner(s, p, selected_profile, probe));
            }
        }
        section = section.child(quick_check_card(s, p, selected_profile, overlays));
    }
    section
}
