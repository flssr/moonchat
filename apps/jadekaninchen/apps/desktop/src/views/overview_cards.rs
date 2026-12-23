//! Shared card and row helpers for the account overview view.

use crate::actions;
use crate::format::{format_number, format_relative_time, parse_ts_ms};
use crate::model::ConversationItem;
use crate::state::{now_ms, State};
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, row, text, Color, Cursor, El, TextStyle, Tx};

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
    let open_label = s.t("recentOpen");
    let mut label_parts = vec![
        type_label.clone(),
        item.conversation_key.clone(),
        relative.clone(),
    ];
    if let Some(unread) = &unread_text {
        label_parts.push(unread.clone());
    }
    label_parts.push(open_label.clone());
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
        .child(
            text(item.conversation_key.clone())
                .key("recent-key")
                .font(theme::mono_small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            text(relative)
                .key("recent-time")
                .font(theme::small())
                .color(p.text_tertiary)
                .a11y_hidden(),
        );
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
