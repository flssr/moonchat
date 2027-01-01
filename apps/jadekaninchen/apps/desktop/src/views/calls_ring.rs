//! The card about calls that the agent makes by itself.

use super::calls::{select, small};
use crate::actions;
use crate::model::CallChoice;
use crate::state::State;
use crate::theme::{Palette, SPACE_2, SPACE_3};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{row, El, Tx};

/// The quiet hours, as the hours in which calls are allowed: from their end to their start.
fn allowed(quiet_hours: &str) -> (&str, &str) {
    let (start, end) = quiet_hours.split_once('-').unwrap_or(("23:00", "08:00"));
    (end, start)
}

fn hours() -> Vec<CallChoice> {
    (0..24)
        .map(|hour| CallChoice {
            id: format!("{hour:02}:00"),
            name: format!("{hour:02}:00"),
            portrait: String::new(),
        })
        .collect()
}

fn hours_control(s: &State, p: &Palette, quiet_hours: &str, overlays: &mut Vec<El>) -> El {
    let (from, to) = allowed(quiet_hours);
    let (kept_from, kept_to) = (from.to_string(), to.to_string());
    let hours = hours();
    let first = select(
        s,
        p,
        "calls-ring-from".into(),
        from,
        "",
        &hours,
        move |s, id| actions::change_ring(s, "quietHours", format!("{kept_to}-{id}")),
        overlays,
    );
    let last = select(
        s,
        p,
        "calls-ring-to".into(),
        to,
        "",
        &hours,
        move |s, id| actions::change_ring(s, "quietHours", format!("{id}-{kept_from}")),
        overlays,
    );
    row()
        .key("calls-ring-hours")
        .gap(SPACE_2)
        .center_y()
        .child(first.w(104.0).label(s.t("callsRingFrom")))
        .child(small("–", p.text_secondary).a11y_hidden())
        .child(last.w(104.0).label(s.t("callsRingTo")))
}

pub(super) fn ring_card(s: &State, p: &Palette, overlays: &mut Vec<El>) -> Option<El> {
    let config = &s.calls.ring.as_ref()?.config;
    let enabled = config.enabled;
    let mut children = vec![ui::switch_setting_row(
        p,
        "calls-ring-enabled",
        &s.t("callsRingAllow"),
        Some(&s.t("callsRingAllowAbout")),
        enabled,
        true,
        move |s: &mut State, _: &mut Tx| actions::change_ring(s, "enabled", !enabled),
    )];
    if enabled {
        let times = [1, 2, 3].map(|n| (n.to_string(), n.to_string()));
        let times: Vec<(&str, String)> = times
            .iter()
            .map(|(id, name)| (id.as_str(), name.clone()))
            .collect();
        children.push(ui::setting_row(
            p,
            "calls-ring-hours-row",
            &s.t("callsRingHours"),
            Some(&s.t("callsRingHoursAbout")),
            hours_control(s, p, &config.quiet_hours, overlays),
        ));
        children.push(ui::setting_row(
            p,
            "calls-ring-times-row",
            &s.t("callsRingTimes"),
            Some(&s.t("callsRingTimesAbout")),
            ui::segmented_control(
                p,
                "calls-ring-times",
                &times,
                &config.max_per_day.to_string(),
                |s: &mut State, _: &mut Tx, id: &str| {
                    if let Ok(times) = id.parse::<u32>() {
                        actions::change_ring(s, "maxPerDay", times);
                    }
                },
            ),
        ));
    }
    let testing = s.calls.ring_testing;
    children.push(
        row()
            .key("calls-ring-test-row")
            .w_full()
            .gap(SPACE_3)
            .center_y()
            .px(SPACE_3)
            .child(
                small(s.t("callsRingTestAbout"), p.text_secondary)
                    .key("calls-ring-test-about")
                    .grow(1.0)
                    .shrink(),
            )
            .child(ui::button(
                p,
                "calls-ring-test",
                &s.t(if testing {
                    "callsOpening"
                } else {
                    "callsRingTest"
                }),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !testing,
                actions::test_ring,
            )),
    );
    Some(ui::card(
        p,
        "calls-ring-card",
        Some(&s.t("callsRing")),
        None,
        None,
        children,
    ))
}
