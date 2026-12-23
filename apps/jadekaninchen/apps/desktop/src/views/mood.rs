//! Mood chip trigger and anchored mood popover.

use crate::actions;
use crate::format::format_clock_time;
use crate::logic::mood;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_FULL, SPACE_2, SPACE_3};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use crate::ui::feedback::spinner_colored;
use rune::{col, el, row, text, Align, Cursor, El, HasPopup, Side, Tx, TxHandler};

fn mood_label_key(level: &str) -> &'static str {
    match level {
        "bright" => "moodBright",
        "good" => "moodGood",
        "low" => "moodLow",
        "sad" => "moodSad",
        _ => "moodNormal",
    }
}

fn mood_icon_name(level: &str) -> &'static str {
    match level {
        "bright" => "sun",
        "good" => "check-circle",
        "low" => "moon",
        "sad" => "alert",
        _ => "activity",
    }
}

fn mood_color(p: &Palette, level: &str) -> rune::Color {
    match level {
        "bright" | "good" => p.success,
        "low" => p.warn,
        "sad" => p.danger,
        _ => p.accent,
    }
}

pub fn mood_chip(s: &State, p: &Palette) -> El {
    let (value, level) = match &s.mood {
        Some(resp) => (resp.mood.value, resp.mood.level.clone()),
        None => (mood::MOOD_BASELINE, "normal".to_string()),
    };
    let value_text = value.to_string();
    let label = s.t(mood_label_key(&level));
    let aria = s.tf(
        "moodChipAria",
        &[("label", &label), ("value", &value_text)],
    );
    let help = s.t("moodChipTitle");
    let open = s.mood_form.open;

    row()
        .key("mood-chip")
        .role("button")
        .label(&aria)
        .help(&help)
        .expanded(open)
        .has_popup(HasPopup::Dialog)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .h(30.0)
        .px(SPACE_3)
        .gap(6.0)
        .center_y()
        .radius(RADIUS_FULL)
        .fill(p.surface)
        .border(1.0, p.border_strong)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .on_press(TxHandler::new(|s: &mut State, _: &mut Tx| {
            let next = !s.mood_form.open;
            if next {
                let current = s
                    .mood
                    .as_ref()
                    .map(|resp| resp.mood.value)
                    .unwrap_or(mood::MOOD_BASELINE);
                s.mood_form.value = current;
                s.mood_form.value_text.replace_text(current.to_string());
                s.mood_form.error.clear();
            }
            s.mood_form.open = next;
        }))
        .child(
            ui::icon_colored(mood_icon_name(&level), 16.0, p.text_secondary).key("icon"),
        )
        .child(
            text(&label)
                .key("label")
                .font(theme::small())
                .color(p.text)
                .a11y_hidden(),
        )
        .child(
            text(&value_text)
                .key("value")
                .font(theme::label())
                .color(p.text_secondary)
                .a11y_hidden(),
        )
}

fn mood_save_button(s: &State, p: &Palette, busy: bool) -> El {
    if busy {
        let busy_label = s.t("busy");
        let spin = spinner_colored(14.0, p.text_inverse.alpha(0.35), p.text_inverse).key("spinner");
        let label = text(&busy_label)
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "mood-save",
            &busy_label,
            vec![spin, label],
            ButtonVariant::Primary,
            ButtonSize::Sm,
            false,
            |_: &mut State, _: &mut Tx| {},
        )
    } else {
        ui::button(
            p,
            "mood-save",
            &s.t("moodSave"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| {
                let value = s.mood_form.value;
                let reason = s.mood_form.reason.text.clone();
                actions::save_mood(s, value, &reason);
            },
        )
    }
}

pub fn mood_popover(s: &State, p: &Palette) -> El {
    let (value, level, tone_tag, reason) = match &s.mood {
        Some(resp) => (
            resp.mood.value,
            resp.mood.level.clone(),
            resp.mood.tone_tag.clone(),
            resp.mood.reason.clone(),
        ),
        None => (
            mood::MOOD_BASELINE,
            "normal".to_string(),
            None,
            None,
        ),
    };
    let value_text = value.to_string();
    let label = s.t(mood_label_key(&level));
    let mood_value_text = s.tf("moodValue", &[("value", &value_text)]);
    let accent = mood_color(p, &level);
    let busy = !s.mood_form.busy.is_empty();

    let head = row()
        .key("mood-popover-head")
        .w_full()
        .center_y()
        .gap(SPACE_2)
        .child(
            text(&s.t("moodAccount"))
                .key("mood-popover-title")
                .font(theme::label())
                .color(p.text)
                .grow(1.0)
                .shrink(),
        )
        .child(
            text(&mood_value_text)
                .key("mood-popover-value")
                .font(theme::small())
                .color(p.text_secondary),
        );

    let mut summary_text = col()
        .key("mood-summary-text")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(SPACE_2)
        .child(
            row()
                .key("mood-summary-line")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    text(&label)
                        .key("mood-level-label")
                        .font(theme::subheading())
                        .color(p.text)
                        .grow(1.0)
                        .shrink(),
                ),
        );
    if let Some(tag) = tone_tag.as_deref().filter(|tag| !tag.trim().is_empty()) {
        summary_text = summary_text.child(
            ui::badge(p, tag, BadgeTone::Neutral).key("mood-tone-tag"),
        );
    }
    if let Some(reason_text) = reason.as_deref().filter(|r| !r.trim().is_empty()) {
        let reason_line = s.tf("moodReason", &[("reason", reason_text)]);
        summary_text = summary_text.child(
            text(&reason_line)
                .key("mood-summary-reason")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }

    let ratio = (value.clamp(0, 100) as f32) / 100.0;
    let bar = row()
        .key("mood-bar")
        .w_full()
        .h(8.0)
        .radius(4.0)
        .fill(p.subtle)
        .a11y_hidden()
        .child(
            el().key("mood-bar-fill")
                .w_frac(ratio)
                .h(8.0)
                .radius(4.0)
                .fill(accent),
        );

    let summary = col()
        .key("mood-summary")
        .w_full()
        .gap(SPACE_3)
        .child(
            row()
                .key("mood-summary-head")
                .w_full()
                .gap(SPACE_3)
                .center_y()
                .child(ui::icon_colored(mood_icon_name(&level), 26.0, accent).key("mood-icon"))
                .child(summary_text),
        )
        .child(bar);

    let quick = row()
        .key("mood-quick")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(ui::button(
            p,
            "mood-up",
            "+10",
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _: &mut Tx| {
                let action_label = s.t("moodUp");
                let reason = s.tf("moodQuickReason", &[("action", &action_label)]);
                let current = s
                    .mood
                    .as_ref()
                    .map(|resp| resp.mood.value)
                    .unwrap_or(mood::MOOD_BASELINE);
                actions::save_mood(s, mood::clamp_mood(f64::from(current + 10)), &reason);
            },
        ))
        .child(ui::button(
            p,
            "mood-down",
            "−10",
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _: &mut Tx| {
                let action_label = s.t("moodDown");
                let reason = s.tf("moodQuickReason", &[("action", &action_label)]);
                let current = s
                    .mood
                    .as_ref()
                    .map(|resp| resp.mood.value)
                    .unwrap_or(mood::MOOD_BASELINE);
                actions::save_mood(s, mood::clamp_mood(f64::from(current - 10)), &reason);
            },
        ))
        .child(ui::button(
            p,
            "mood-reset",
            &s.t("moodReset"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !busy,
            |s: &mut State, _: &mut Tx| {
                let action_label = s.t("moodReset");
                let reason = s.tf("moodQuickReason", &[("action", &action_label)]);
                actions::save_mood(s, mood::MOOD_BASELINE, &reason);
            },
        ));

    let mut chips = row().key("mood-value-chips").w_full().gap(SPACE_2).center_y();
    for preset in [20, 40, 60, 80, 95] {
        let selected = s.mood_form.value == preset;
        chips = chips.child(ui::button(
            p,
            &format!("mood-value-{preset}"),
            &preset.to_string(),
            if selected {
                ButtonVariant::Primary
            } else {
                ButtonVariant::Secondary
            },
            ButtonSize::Sm,
            true,
            move |s: &mut State, _: &mut Tx| {
                s.mood_form.value = preset;
                s.mood_form.value_text.replace_text(preset.to_string());
                s.mood_form.error.clear();
            },
        ));
    }
    let value_input = ui::text_input_control(
        p,
        "mood-value",
        &s.mood_form.value_text,
        |s: &mut State| &mut s.mood_form.value_text,
        "0-100",
        false,
        (),
    )
    .label(&s.t("moodDirectLabel"))
    .on_input_change(|s: &mut State, _tx: &mut Tx| {
        if let Ok(parsed) = s.mood_form.value_text.text.trim().parse::<i32>() {
            s.mood_form.value = mood::clamp_mood(f64::from(parsed));
        }
    });
    let direct = col()
        .key("mood-direct")
        .w_full()
        .gap(SPACE_3)
        .child(
            row()
                .key("mood-direct-head")
                .w_full()
                .center_y()
                .gap(SPACE_2)
                .child(
                    text(&s.t("moodDirectLabel"))
                        .key("mood-direct-label")
                        .font(theme::label())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                )
                .child(
                    text(&s.mood_form.value.to_string())
                        .key("mood-form-value")
                        .font(theme::label())
                        .color(p.accent_text),
                ),
        )
        .child(value_input)
        .child(chips)
        .child(ui::field(
            p,
            &s.t("moodReasonLabel"),
            None,
            None,
            ui::text_input_control(
                p,
                "mood-reason",
                &s.mood_form.reason,
                |s: &mut State| &mut s.mood_form.reason,
                &s.t("moodReasonPlaceholder"),
                false,
                |s: &mut State, _: &mut Tx| {
                    let value = s.mood_form.value;
                    let reason = s.mood_form.reason.text.clone();
                    actions::save_mood(s, value, &reason);
                },
            ),
        ))
        .child(
            row()
                .key("mood-direct-actions")
                .w_full()
                .justify_end()
                .child(mood_save_button(s, p, busy)),
        );

    let mut content = col()
        .key("mood-content")
        .w(300.0)
        .gap(SPACE_3)
        .child(head)
        .child(summary)
        .child(quick)
        .child(direct);
    if !s.mood_form.error.is_empty() {
        content = content.child(
            text(&s.mood_form.error)
                .key("mood-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }

    let history: Vec<&crate::model::MoodHistoryEntry> = s
        .mood
        .as_ref()
        .map(|resp| resp.history.iter().rev().take(5).collect())
        .unwrap_or_default();
    let mut history_col = col()
        .key("mood-history")
        .w_full()
        .gap(SPACE_2)
        .child(
            text(&s.t("moodHistory"))
                .key("mood-history-title")
                .font(theme::label())
                .color(p.text),
        );
    if history.is_empty() {
        history_col = history_col.child(
            text(&s.t("moodHistoryEmpty"))
                .key("mood-history-empty")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    } else {
        let mut list = col().key("mood-history-list").w_full().gap(SPACE_2);
        for (index, entry) in history.iter().enumerate() {
            let delta_text = if entry.delta >= 0 {
                format!("+{} → {}", entry.delta, entry.value)
            } else {
                format!("{} → {}", entry.delta, entry.value)
            };
            let why = entry
                .reason
                .as_deref()
                .filter(|text| !text.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| entry.source.clone());
            list = list.child(
                row()
                    .key(format!("mood-history-row-{index}"))
                    .w_full()
                    .gap(SPACE_2)
                    .center_y()
                    .child(
                        text(format_clock_time(entry.at as i64))
                            .key("time")
                            .font(theme::mono_small())
                            .color(p.text_tertiary),
                    )
                    .child(
                        text(&delta_text)
                            .key("delta")
                            .font(theme::mono_small())
                            .color(if entry.delta >= 0 { p.success } else { p.danger }),
                    )
                    .child(
                        text(&why)
                            .key("why")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .grow(1.0)
                            .shrink()
                            .truncate(),
                    ),
            );
        }
        history_col = history_col.child(list);
    }
    content = content.child(history_col);

    ui::popover_at(
        p,
        "mood-popover",
        "mood-chip",
        s.mood_form.open,
        Side::Top,
        Align::End,
        |s: &mut State, _: &mut Tx| {
            s.mood_form.open = false;
        },
        content,
    )
}
