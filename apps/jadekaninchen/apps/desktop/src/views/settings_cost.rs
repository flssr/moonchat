//! Cost tab widgets for the settings view.

use crate::format;
use crate::logic::settings as settings_logic;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_FULL, SPACE_3};
use crate::ui;
use rune::{col, el, row, text, El};

pub(super) fn cost_panel(s: &State, p: &Palette) -> El {
    let Some(account) = s.current_account() else {
        return cost_empty(s, p);
    };
    let Some(cost) = &s.cost else {
        return cost_empty(s, p);
    };
    let calls_value = format!(
        "{} / {}",
        format::format_number(cost.calls as f64, s.locale),
        format::format_number(cost.daily_call_cap as f64, s.locale)
    );
    let spend_value = format!(
        "{} / {}",
        format::format_currency_usd(cost.spent_usd, s.locale, 4),
        format::format_currency_usd(cost.daily_budget_usd, s.locale, 2)
    );
    let calls_percent =
        settings_logic::usage_percent(cost.calls as f64, cost.daily_call_cap as f64);
    let spend_percent = settings_logic::usage_percent(cost.spent_usd, cost.daily_budget_usd);
    let account_label = s.tf("settingsCostAccount", &[("name", &account.label)]);
    ui::card(
        p,
        "settings-cost-card",
        None,
        None,
        None,
        vec![
            row()
                .key("settings-cost-meta")
                .w_full()
                .gap(SPACE_3)
                .center_y()
                .justify_between()
                .child(
                    text(account_label)
                        .key("settings-cost-account")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .grow(1.0)
                        .shrink(),
                )
                .child(
                    text(cost.date.clone())
                        .key("settings-cost-date")
                        .font(theme::mono_small())
                        .color(p.text_secondary)
                        .shrink(),
                ),
            cost_metric(
                p,
                "settings-cost-calls",
                &s.t("settingsCostCalls"),
                &calls_value,
                calls_percent,
            ),
            cost_metric(
                p,
                "settings-cost-spend",
                &s.t("settingsCostSpend"),
                &spend_value,
                spend_percent,
            ),
            text(s.t("settingsCostReadOnly"))
                .key("settings-cost-note")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        ],
    )
}

fn cost_metric(p: &Palette, key: &str, label: &str, value: &str, percent: f64) -> El {
    col()
        .key(key)
        .w_full()
        .gap(6.0)
        .child(
            row()
                .key("head")
                .w_full()
                .gap(SPACE_3)
                .center_y()
                .justify_between()
                .child(
                    text(label.to_string())
                        .key("label")
                        .font(theme::label())
                        .color(p.text),
                )
                .child(
                    text(value.to_string())
                        .key("value")
                        .font(theme::mono_small())
                        .color(p.text_secondary),
                ),
        )
        .child(progress_bar(p, &format!("{key}-bar"), label, percent))
}

fn progress_bar(p: &Palette, key: &str, label: &str, percent: f64) -> El {
    let frac = (percent.max(0.0) / 100.0).clamp(0.0, 1.0) as f32;
    let mut track = el()
        .key(key)
        .role("progressbar")
        .label(label.to_string())
        .range_value(percent, 0.0, 100.0)
        .w_full()
        .h(8.0)
        .radius(RADIUS_FULL)
        .fill(p.subtle);
    if frac > 0.0 {
        track = track.child(
            el().key("fill")
                .h(8.0)
                .w_frac(frac)
                .radius(RADIUS_FULL)
                .fill(p.accent)
                .a11y_hidden(),
        );
    }
    track
}

fn cost_empty(s: &State, p: &Palette) -> El {
    ui::card(
        p,
        "settings-cost-empty-card",
        None,
        None,
        None,
        vec![text(s.t("settingsCostEmpty"))
            .key("settings-cost-empty")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()],
    )
}
