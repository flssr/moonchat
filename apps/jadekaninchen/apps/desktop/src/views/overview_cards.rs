//! Shared card and row helpers for the account overview view.

use crate::actions;
use crate::format::{format_number, format_relative_time, parse_ts_ms};
use crate::logic::engine_status::{self, EngineReadiness};
use crate::logic::harness::{self as harness_logic};
use crate::model::{AccountItem, ConversationItem};
use crate::state::{now_ms, State};
use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Cursor, El, TextStyle, Tx};

fn slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    if out.is_empty() {
        out.push_str("item");
    }
    out
}

pub(super) fn harness_health_chip(s: &State, p: &Palette, account: &AccountItem) -> El {
    let runtime = &account.runtime;
    let preset = s.presets.iter().find(|item| item.id == account.preset_id);
    let preset_name = preset
        .map(|item| item.name.clone())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| {
            if account.preset_id.trim().is_empty() {
                "—".to_string()
            } else {
                account.preset_id.clone()
            }
        });
    let harness_brand = runtime
        .harness_brand
        .as_deref()
        .or(account.harness_brand.as_deref())
        .filter(|b| !b.trim().is_empty())
        .map(str::to_string)
        .or_else(|| preset.map(harness_logic::normalize_brand))
        .unwrap_or_else(|| "custom".to_string());
    let active_model = runtime
        .active_model
        .as_deref()
        .or_else(|| preset.and_then(|item| item.model.as_deref()))
        .map(str::trim)
        .filter(|m| !m.is_empty());
    let harness_label = match active_model {
        Some(model) => format!("{preset_name} · {model}"),
        None => preset_name,
    };
    let probe = s.harness_probes.get(&account.preset_id);
    let fallback = s
        .created_start_error
        .as_ref()
        .filter(|(id, _)| id == &account.id)
        .map(|(_, error)| error);
    let status = engine_status::derive_engine_status(account, probe, fallback);
    let health_dot_color = match status.readiness {
        EngineReadiness::Verified => p.success,
        EngineReadiness::Unverified => p.warn,
        EngineReadiness::Failed => p.danger,
        EngineReadiness::NotReady => match status.probe_status.as_str() {
            "needs_auth" | "outdated" => p.warn,
            "error" => p.danger,
            _ => p.text_tertiary,
        },
    };
    let status_label = s.t(engine_status::readiness_label_key(&status));
    let harness_target_id = account.preset_id.clone();
    row()
        .key("overview-chip-harness")
        .role("button")
        .label(s.tf("overviewChipHarness", &[("name", &harness_label)]))
        .help(format!("{} — {status_label}", s.t("navPresets")))
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .radius(RADIUS_FULL)
        .h(26.0)
        .px(SPACE_2 + 2.0)
        .gap(6.0)
        .center_y()
        .fill(p.surface)
        .border(1.0, p.border)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, 1.0, p.focus)
        .on_press(move |s: &mut State, _tx: &mut Tx| {
            actions::open_harness_workbench(s, &harness_target_id);
        })
        .child(ui::brand_icon(p, &harness_brand, 14.0).key("icon"))
        .child(
            text(&harness_label)
                .key("label")
                .font(theme::small())
                .color(p.text)
                .a11y_hidden(),
        )
        .child(
            el().key("health-dot")
                .size(7.0, 7.0)
                .radius(RADIUS_FULL)
                .fill(health_dot_color)
                .a11y_hidden(),
        )
}

pub(super) fn activity_ms(item: &ConversationItem) -> i64 {
    item.last_activity_at
        .as_deref()
        .and_then(parse_ts_ms)
        .unwrap_or_else(|| item.latest_seq.parse::<i64>().unwrap_or(0))
}

pub(super) fn stat_card(p: &Palette, key: &str, value: String, label: String) -> El {
    col()
        .key(key)
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_4)
        .gap(2.0)
        .fill(p.surface)
        .radius(RADIUS_LG)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .child(
            text(value)
                .key("value")
                .font(TextStyle::new(21.0, 700.0).lh(28.0))
                .color(p.text),
        )
        .child(
            text(label)
                .key("label")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
}

// Immediate-mode view helper passes each primitive directly; a parameter struct would churn every call site.
#[allow(clippy::too_many_arguments)]
pub(super) fn conn_button(
    p: &Palette,
    key: &str,
    icon_name: &str,
    label: &str,
    variant: ButtonVariant,
    enabled: bool,
    busy: bool,
    account_id: &str,
    action: &'static str,
) -> El {
    let fg = match variant {
        ButtonVariant::Primary | ButtonVariant::Danger => p.text_inverse,
        _ => p.text,
    };
    let mut children = Vec::new();
    if busy {
        children.push(ui::spinner(p, 14.0).key("spinner"));
    } else {
        children.push(ui::icon_colored(icon_name, 14.0, fg).key("icon"));
    }
    children.push(
        text(label.to_string())
            .key("label")
            .font(theme::label())
            .color(fg)
            .a11y_hidden(),
    );
    let account_id = account_id.to_string();
    ui::button_children(
        p,
        key,
        label,
        children,
        variant,
        ButtonSize::Sm,
        enabled,
        move |s: &mut State, _tx: &mut Tx| {
            actions::start_connection_action(s, &account_id, action);
        },
    )
}

pub(super) fn recent_row(s: &State, p: &Palette, item: &ConversationItem) -> El {
    let conv_key = item.conversation_key.clone();
    let is_room = item.conversation_type == "room";
    let type_label = if is_room {
        s.t("convTypeRoom")
    } else {
        s.t("convTypeDm")
    };
    let relative = format_relative_time(item.last_activity_at.as_deref(), s.locale, now_ms());
    let unread_text = (item.unread_count > 0).then(|| {
        s.tf(
            "convUnread",
            &[(
                "count",
                &format_number(f64::from(item.unread_count), s.locale),
            )],
        )
    });
    let display_title = item
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let primary_text = display_title.unwrap_or(&item.conversation_key);
    let open_label = s.t("recentOpen");
    let mut label_parts = vec![
        type_label.clone(),
        primary_text.to_string(),
        relative.clone(),
    ];
    if item.in_flight {
        label_parts.push(s.t("convInFlightShort"));
    }
    if item.is_backlog {
        label_parts.push(s.t("convBacklogShort"));
    }
    if let Some(unread) = &unread_text {
        label_parts.push(unread.clone());
    }
    label_parts.push(open_label.clone());
    let mut title_slot = row()
        .key("recent-title")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(6.0)
        .center_y()
        .child(
            text(primary_text.to_string())
                .key("recent-key")
                .font(if display_title.is_some() {
                    theme::label()
                } else {
                    theme::mono_small()
                })
                .color(p.text)
                .shrink()
                .truncate()
                .a11y_hidden(),
        );
    if display_title.is_some() {
        title_slot = title_slot.child(
            text(item.conversation_key.clone())
                .key("recent-raw-key")
                .font(theme::mono_small())
                .color(p.text_tertiary)
                .shrink()
                .truncate()
                .a11y_hidden(),
        );
    }
    let mut row_el = row()
        .key(format!("recent-row-{}", slug(&item.conversation_key)))
        .role("button")
        .label(label_parts.join(" "))
        .help(item.conversation_key.clone())
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(40.0)
        .px(8.0)
        .gap(10.0)
        .center_y()
        .radius(RADIUS_MD)
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, 2.0, p.focus)
        .on_press(move |s: &mut State, _tx: &mut Tx| {
            actions::open_conversation_from_overview(s, &conv_key);
        })
        .child(
            ui::badge(
                p,
                &type_label,
                if is_room {
                    BadgeTone::Accent
                } else {
                    BadgeTone::Neutral
                },
            )
            .key("recent-type"),
        )
        .child(title_slot)
        .child(
            text(relative)
                .key("recent-time")
                .font(theme::small())
                .color(p.text_tertiary)
                .a11y_hidden(),
        );
    if item.in_flight {
        row_el = row_el.child(
            ui::badge(p, &s.t("convInFlightShort"), BadgeTone::Success).key("recent-in-flight"),
        );
    }
    if item.is_backlog {
        row_el = row_el
            .child(ui::badge(p, &s.t("convBacklogShort"), BadgeTone::Warn).key("recent-backlog"));
    }
    if let Some(unread) = &unread_text {
        row_el = row_el.child(ui::badge(p, unread, BadgeTone::Accent).key("recent-unread"));
    }
    row_el.child(
        text(open_label)
            .key("recent-open")
            .font(theme::label())
            .color(p.accent_text)
            .a11y_hidden(),
    )
}
