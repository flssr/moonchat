//! Group and proactive policy section of the account detail view.

use super::account_detail::field_error_text;
use crate::format::{format_list, format_number};
use crate::i18n::Locale;
use crate::logic::account_detail::{
    parse_group_numbers_strict, parse_sender_ids, DetailField, DetailFieldError,
};
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui;
use rune::{col, el, row, text, El, TextEdit, Tx};

macro_rules! detail_input {
    ($p:expr, $label:expr, $key:literal, $edit:expr, $access:expr, $ph:expr, $hint:expr, $err:expr) => {
        ui::field(
            $p,
            $label,
            $hint,
            $err,
            ui::text_input_control($p, $key, $edit, $access, $ph, false, ()),
        )
    };
}

// Keep long whitelists truncated so the preview stays one readable line.
fn format_group_number_list(numbers: &[String], locale: Locale) -> String {
    let shown: Vec<String> = numbers.iter().take(12).map(|n| format!("G{n}")).collect();
    let list = format_list(&shown, locale);
    if numbers.len() > 12 {
        format!("{list} …")
    } else {
        list
    }
}

fn combine_messages(first: Option<String>, second: Option<String>) -> Option<String> {
    match (first, second) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn numeric_cell(key: &str, field: El) -> El {
    col().key(key).grow(1.0).shrink().min_w(0.0).child(field)
}

/// How much this account may talk with the owner's other AI accounts.
fn ai_chat_block(s: &State, p: &Palette) -> El {
    let error = |edit: &TextEdit| {
        (s.detail.show_errors && !edit.text.trim().parse::<i64>().is_ok_and(|v| v >= 1))
            .then(|| s.t("accountErrNumber"))
    };
    let turns_error = error(&s.detail.ai_chat_max_turns);
    let cooldown_error = error(&s.detail.ai_chat_cooldown_min);
    let day_error = error(&s.detail.ai_chat_max_per_day);
    col()
        .key("detail-policy-ai-chat")
        .w_full()
        .gap(SPACE_3)
        .child(
            text(s.t("aiChatTitle"))
                .key("detail-policy-ai-chat-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.text),
        )
        .child(ui::switch_setting_row(
            p,
            "detail-ai-chat-enabled",
            &s.t("aiChatEnabled"),
            Some(&s.t("aiChatEnabledHint")),
            s.detail.ai_chat_enabled,
            true,
            |s: &mut State, _: &mut Tx| {
                s.detail.ai_chat_enabled = !s.detail.ai_chat_enabled;
                s.detail.notice.clear();
            },
        ))
        .child(
            row()
                .key("detail-ai-chat-numbers")
                .w_full()
                .gap(SPACE_4)
                .child(numeric_cell(
                    "detail-ai-chat-max-turns-cell",
                    detail_input!(
                        p,
                        &s.t("aiChatMaxTurns"),
                        "detail-ai-chat-max-turns",
                        &s.detail.ai_chat_max_turns,
                        |s: &mut State| &mut s.detail.ai_chat_max_turns,
                        "8",
                        None,
                        turns_error.as_deref()
                    ),
                ))
                .child(numeric_cell(
                    "detail-ai-chat-cooldown-cell",
                    detail_input!(
                        p,
                        &s.t("aiChatCooldownMin"),
                        "detail-ai-chat-cooldown-min",
                        &s.detail.ai_chat_cooldown_min,
                        |s: &mut State| &mut s.detail.ai_chat_cooldown_min,
                        "10",
                        None,
                        cooldown_error.as_deref()
                    ),
                ))
                .child(numeric_cell(
                    "detail-ai-chat-max-per-day-cell",
                    detail_input!(
                        p,
                        &s.t("aiChatMaxPerDay"),
                        "detail-ai-chat-max-per-day",
                        &s.detail.ai_chat_max_per_day,
                        |s: &mut State| &mut s.detail.ai_chat_max_per_day,
                        "60",
                        None,
                        day_error.as_deref()
                    ),
                )),
        )
        .child(
            text(s.t("aiChatLimitsHint"))
                .key("detail-ai-chat-limits-hint")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
}

pub(super) fn policy_section(
    s: &State,
    p: &Palette,
    account: &AccountItem,
    errors: &[DetailFieldError],
) -> El {
    let rooms = parse_group_numbers_strict(&s.detail.whitelist.text);
    let senders = parse_sender_ids(&s.detail.ignore_senders.text);
    let live_groups = (!rooms.invalid.is_empty()).then(|| {
        s.tf(
            "detailInvalidGroups",
            &[
                ("count", &rooms.invalid.len().to_string()),
                ("list", &rooms.invalid.join(", ")),
            ],
        )
    });
    let live_senders = (!senders.invalid.is_empty()).then(|| {
        s.tf(
            "detailInvalidSenders",
            &[
                ("count", &senders.invalid.len().to_string()),
                ("list", &senders.invalid.join(", ")),
            ],
        )
    });
    let whitelist_error = combine_messages(
        field_error_text(s, errors, DetailField::Whitelist),
        live_groups,
    );
    let senders_error = combine_messages(
        field_error_text(s, errors, DetailField::IgnoreSenders),
        live_senders,
    );
    let number_error = field_error_text(s, errors, DetailField::Numbers);
    let max_replies_error = number_error.clone().filter(|_| {
        !s.detail
            .max_replies
            .text
            .trim()
            .parse::<i64>()
            .is_ok_and(|v| v >= 1)
    });
    let cooldown_error = number_error.filter(|_| {
        !s.detail
            .cooldown_min
            .text
            .trim()
            .parse::<i64>()
            .is_ok_and(|v| v >= 1)
    });
    let preview_text = if rooms.numbers.is_empty() {
        s.t("chatWhitelistAll")
    } else {
        s.tf(
            "chatWhitelistList",
            &[
                (
                    "count",
                    &format_number(rooms.numbers.len() as f64, s.locale),
                ),
                ("list", &format_group_number_list(&rooms.numbers, s.locale)),
            ],
        )
    };
    let callout = row()
        .key("detail-whitelist-preview")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .child(
            el().key("dot")
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.success)
                .a11y_hidden(),
        )
        .child(
            text(&preview_text)
                .key("detail-whitelist-preview-text")
                .font(theme::small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        );

    let groups_block = col()
        .key("detail-policy-groups")
        .w_full()
        .gap(SPACE_3)
        .child(
            text(s.t("chatTitle"))
                .key("detail-policy-groups-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.text),
        )
        .child(
            text(s.t("chatDesc"))
                .key("detail-policy-groups-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(ui::switch_setting_row(
            p,
            "detail-require-mention",
            &s.t("chatRequireMention"),
            Some(&s.t("chatRequireMentionHint")),
            s.detail.require_mention,
            true,
            |s: &mut State, _: &mut Tx| {
                s.detail.require_mention = !s.detail.require_mention;
                s.detail.notice.clear();
            },
        ))
        .child(detail_input!(
            p,
            &s.t("groupWhitelist"),
            "detail-whitelist",
            &s.detail.whitelist,
            |s: &mut State| &mut s.detail.whitelist,
            "G1, G3",
            Some(&s.t("groupWhitelistHint")),
            whitelist_error.as_deref()
        ))
        .child(detail_input!(
            p,
            &s.t("chatIgnoreSenders"),
            "detail-ignore-senders",
            &s.detail.ignore_senders,
            |s: &mut State| &mut s.detail.ignore_senders,
            "100000010, 100000011",
            Some(&s.t("chatIgnoreSendersHint")),
            senders_error.as_deref()
        ))
        .child(
            row()
                .key("detail-policy-numbers")
                .w_full()
                .gap(SPACE_4)
                .child(numeric_cell(
                    "detail-max-replies-cell",
                    detail_input!(
                        p,
                        &s.t("chatMaxReplies"),
                        "detail-max-replies",
                        &s.detail.max_replies,
                        |s: &mut State| &mut s.detail.max_replies,
                        "3",
                        None,
                        max_replies_error.as_deref()
                    ),
                ))
                .child(numeric_cell(
                    "detail-cooldown-cell",
                    detail_input!(
                        p,
                        &s.t("chatCooldownMin"),
                        "detail-cooldown-min",
                        &s.detail.cooldown_min,
                        |s: &mut State| &mut s.detail.cooldown_min,
                        "5",
                        None,
                        cooldown_error.as_deref()
                    ),
                )),
        )
        .child(callout);
    let ai_chat_block = ai_chat_block(s, p);

    let proactive_cfg = s.proactive.as_ref().map(|resp| &resp.config);
    let checked = s.detail.show_errors;
    let invalid_number = |edit: &TextEdit| {
        let raw = edit.text.trim();
        checked && !raw.parse::<i64>().is_ok_and(|v| v >= 1)
    };
    let number_msg = || s.t("accountErrNumber");
    let idle_error = invalid_number(&s.detail.idle_minutes).then(number_msg);
    let per_hour_error = invalid_number(&s.detail.max_per_hour_conv).then(number_msg);
    let per_day_error = invalid_number(&s.detail.max_per_day_conv).then(number_msg);
    let account_hour_error = invalid_number(&s.detail.account_max_per_hour).then(number_msg);
    let quiet_error = field_error_text(s, errors, DetailField::QuietHours);
    let drafts = s.detail.to_drafts(account, proactive_cfg);
    let quiet_value = if drafts.proactive.quiet_hours.is_empty() {
        "—".to_string()
    } else {
        drafts.proactive.quiet_hours.clone()
    };
    let summary_text = s.tf(
        "proactiveSummary",
        &[
            ("idle", &drafts.proactive.idle_minutes.to_string()),
            ("max", &drafts.proactive.max_per_hour_per_conv.to_string()),
            ("quiet", &quiet_value),
        ],
    );
    let (tracked, reminders) = crate::forms::proactive_count_from_response(s.proactive.as_ref());
    let tracked_text = s.tf(
        "proactiveTracked",
        &[
            ("count", &tracked.to_string()),
            ("reminders", &reminders.to_string()),
        ],
    );
    let proactive_block = col()
        .key("detail-policy-proactive")
        .w_full()
        .gap(SPACE_3)
        .child(
            text(s.t("proactiveTitle"))
                .key("detail-proactive-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.text),
        )
        .child(
            text(s.t("proactiveDesc"))
                .key("detail-proactive-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(ui::switch_setting_row(
            p,
            "detail-proactive-enabled",
            &s.t("proactiveEnabled"),
            None,
            s.detail.proactive_enabled,
            true,
            |s: &mut State, _: &mut Tx| {
                s.detail.proactive_enabled = !s.detail.proactive_enabled;
                s.detail.notice.clear();
            },
        ))
        .child(detail_input!(
            p,
            &s.t("quiet"),
            "detail-quiet-hours",
            &s.detail.quiet_hours,
            |s: &mut State| &mut s.detail.quiet_hours,
            "23:00-08:00",
            Some(&s.t("quietHint")),
            quiet_error.as_deref()
        ))
        .child(
            row()
                .key("detail-proactive-numbers-row-1")
                .w_full()
                .gap(SPACE_4)
                .child(numeric_cell(
                    "detail-idle-cell",
                    detail_input!(
                        p,
                        &s.t("idle"),
                        "detail-idle-minutes",
                        &s.detail.idle_minutes,
                        |s: &mut State| &mut s.detail.idle_minutes,
                        "120",
                        None,
                        idle_error.as_deref()
                    ),
                ))
                .child(numeric_cell(
                    "detail-per-hour-conv-cell",
                    detail_input!(
                        p,
                        &s.t("perHourConv"),
                        "detail-max-per-hour-conv",
                        &s.detail.max_per_hour_conv,
                        |s: &mut State| &mut s.detail.max_per_hour_conv,
                        "1",
                        None,
                        per_hour_error.as_deref()
                    ),
                )),
        )
        .child(
            row()
                .key("detail-proactive-numbers-row-2")
                .w_full()
                .gap(SPACE_4)
                .child(numeric_cell(
                    "detail-per-day-conv-cell",
                    detail_input!(
                        p,
                        &s.t("perDayConv"),
                        "detail-max-per-day-conv",
                        &s.detail.max_per_day_conv,
                        |s: &mut State| &mut s.detail.max_per_day_conv,
                        "3",
                        None,
                        per_day_error.as_deref()
                    ),
                ))
                .child(numeric_cell(
                    "detail-account-hour-cell",
                    detail_input!(
                        p,
                        &s.t("perHourAcc"),
                        "detail-account-max-per-hour",
                        &s.detail.account_max_per_hour,
                        |s: &mut State| &mut s.detail.account_max_per_hour,
                        "6",
                        None,
                        account_hour_error.as_deref()
                    ),
                )),
        )
        .child(ui::switch_setting_row(
            p,
            "detail-allow-group-silence",
            &s.t("allowGroupSilence"),
            None,
            s.detail.allow_group_silence,
            true,
            |s: &mut State, _: &mut Tx| {
                s.detail.allow_group_silence = !s.detail.allow_group_silence;
                s.detail.notice.clear();
            },
        ))
        .child(ui::switch_setting_row(
            p,
            "detail-allow-group-proactive",
            &s.t("allowGroupProactive"),
            None,
            s.detail.allow_group_proactive,
            true,
            |s: &mut State, _: &mut Tx| {
                s.detail.allow_group_proactive = !s.detail.allow_group_proactive;
                s.detail.notice.clear();
            },
        ))
        .child(
            row()
                .key("detail-proactive-summary")
                .w_full()
                .padding(SPACE_3)
                .radius(RADIUS_MD)
                .fill(p.subtle)
                .border(1.0, p.border)
                .child(
                    col()
                        .key("text")
                        .w_full()
                        .gap(2.0)
                        .child(
                            text(&summary_text)
                                .key("detail-proactive-summary-text")
                                .font(theme::small())
                                .color(p.text)
                                .wrap(),
                        )
                        .child(
                            text(&tracked_text)
                                .key("detail-proactive-tracked")
                                .font(theme::small())
                                .color(p.text_secondary)
                                .wrap(),
                        ),
                ),
        );
    ui::card(
        p,
        "sec-policy",
        Some(&s.t("detailSectionPolicy")),
        None,
        None,
        vec![groups_block, ai_chat_block, proactive_block],
    )
}
