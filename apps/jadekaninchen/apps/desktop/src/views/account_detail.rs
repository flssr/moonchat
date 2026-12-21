//! Account detail page: basics, persona, group & proactive policy, credentials and danger zone.

use crate::actions;
use crate::format::{format_list, format_number};
use crate::forms::DetailAnchor;
use crate::i18n::Locale;
use crate::logic::account_detail::{
    account_detail_errors, parse_group_numbers_strict, parse_sender_ids, DetailField,
    DetailFieldError,
};
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_FULL, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4, SPACE_5, SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Cursor, El, ScrollSpec, TextEdit, Tx, TxHandler};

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

fn field_error_text(s: &State, errors: &[DetailFieldError], field: DetailField) -> Option<String> {
    if !s.detail.show_errors {
        return None;
    }
    errors
        .iter()
        .find(|e| e.field == field)
        .map(|e| s.t(e.message_key))
}

fn combine_messages(first: Option<String>, second: Option<String>) -> Option<String> {
    match (first, second) {
        (Some(a), Some(b)) => Some(format!("{a} {b}")),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

fn anchor_slug(anchor: DetailAnchor) -> &'static str {
    match anchor {
        DetailAnchor::Base => "base",
        DetailAnchor::Persona => "persona",
        DetailAnchor::Policy => "policy",
        DetailAnchor::Credentials => "credentials",
    }
}

pub(crate) fn anchor_section_key(anchor: DetailAnchor) -> &'static str {
    match anchor {
        DetailAnchor::Base => "sec-base",
        DetailAnchor::Persona => "sec-persona",
        DetailAnchor::Policy => "sec-policy",
        DetailAnchor::Credentials => "sec-credentials",
    }
}

fn anchor_pill(p: &Palette, anchor: DetailAnchor, label: &str, active: bool) -> El {
    let (fill, border, ink) = if active {
        (p.accent_soft, p.accent.alpha(0.35), p.accent_text)
    } else {
        (Color::TRANSPARENT, p.border, p.text_secondary)
    };
    row()
        .key(format!("detail-anchor-{}", anchor_slug(anchor)))
        .role("button")
        .label(label)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .h(30.0)
        .px(SPACE_3)
        .center_y()
        .radius(RADIUS_FULL)
        .fill(fill)
        .border(1.0, border)
        .focus_ring(2.0, 2.0, p.focus)
        .hover_fill(if active { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .on_press(TxHandler::new(move |s: &mut State, tx: &mut Tx| {
            s.detail_anchor = anchor;
            tx.scroll_center_in_instant("account-detail", anchor_section_key(anchor));
        }))
        .child(
            text(label)
                .key("label")
                .font(theme::label())
                .color(ink)
                .a11y_hidden(),
        )
}

fn detail_header(s: &State, p: &Palette, account: &AccountItem, dirty: bool) -> El {
    let mut top_row = row()
        .key("detail-top-row")
        .w_full()
        .center_y()
        .gap(SPACE_3)
        .child(ui::button_with_icon(
            p,
            "detail-back",
            "arrow-left",
            &s.t("overviewBack"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| actions::request_detail_back(s),
        ))
        .child(el().key("detail-top-spacer").grow(1.0).shrink());
    if dirty {
        top_row = top_row.child(
            ui::badge(p, &s.t("settingsUnsaved"), BadgeTone::Warn).key("detail-dirty-badge"),
        );
    }
    let anchors = row()
        .key("detail-anchors")
        .role("navigation")
        .label(&s.t("detailAnchorsLabel"))
        .w_full()
        .gap(SPACE_2)
        .children(DetailAnchor::ALL.into_iter().map(|anchor| {
            let label = s.t(anchor.label_key());
            anchor_pill(p, anchor, &label, s.detail_anchor == anchor)
        }));
    col()
        .key("detail-header")
        .w_full()
        .gap(SPACE_3)
        .child(top_row)
        .child(
            text(&account.label)
                .key("detail-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text)
                .wrap(),
        )
        .child(anchors)
}

fn read_only_field_value(
    p: &Palette,
    key: &str,
    value: &str,
    missing: bool,
    copy: Option<El>,
) -> El {
    let value_box = row()
        .key(format!("{key}-box"))
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(36.0)
        .px(SPACE_3)
        .center_y()
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .child(
            text(value)
                .key(format!("{key}-value"))
                .font(if missing {
                    theme::body()
                } else {
                    theme::mono()
                })
                .color(if missing {
                    p.text_tertiary
                } else {
                    p.code_text
                })
                .truncate(),
        );
    let mut result = row()
        .key(key)
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(value_box);
    if let Some(copy) = copy {
        result = result.child(copy);
    }
    result
}

fn base_section(
    s: &State,
    p: &Palette,
    account: &AccountItem,
    errors: &[DetailFieldError],
    overlays: &mut Vec<El>,
) -> El {
    let label_error = field_error_text(s, errors, DetailField::Label);
    let api_error = field_error_text(s, errors, DetailField::ApiBase);
    let label_field = detail_input!(
        p,
        &s.t("accountName"),
        "detail-label",
        &s.detail.label,
        |s: &mut State| &mut s.detail.label,
        &s.t("accountNamePlaceholder"),
        None,
        label_error.as_deref()
    );

    let current_preset = s.detail.preset_id.trim().to_string();
    let mut preset_options: Vec<(String, String)> = s
        .presets
        .iter()
        .map(|preset| {
            (
                preset.id.clone(),
                format!("{} ({})", preset.name, preset.r#type),
            )
        })
        .collect();
    if !current_preset.is_empty() && !preset_options.iter().any(|(id, _)| id == &current_preset) {
        preset_options.push((current_preset.clone(), current_preset.clone()));
    }
    let current_preset_label = preset_options
        .iter()
        .find(|(id, _)| id == &current_preset)
        .map(|(_, label)| label.clone())
        .unwrap_or_else(|| {
            if current_preset.is_empty() {
                s.t("none")
            } else {
                current_preset.clone()
            }
        });
    let preset_select = ui::select_field(
        p,
        "detail-preset-select",
        &current_preset_label,
        s.detail_preset_open,
        &preset_options,
        |s: &mut State, _: &mut Tx| s.detail_preset_open = !s.detail_preset_open,
        |s: &mut State, _: &mut Tx, id: &str| {
            s.detail.preset_id = id.to_string();
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| s.detail_preset_open = false,
        overlays,
    );
    let preset_field = ui::field(
        p,
        &s.t("accountPreset"),
        Some(&s.t("detailPresetHint")),
        None,
        preset_select,
    );

    let api_input = ui::text_input_control(
        p,
        "detail-api-base",
        &s.detail.api_base,
        |s: &mut State| &mut s.detail.api_base,
        "https://api.mondchat.com",
        false,
        (),
    )
    .label(&s.t("accountApiBase"));
    let api_row = row()
        .key("detail-api-base-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(api_input)
        .child(ui::copy_button(
            p,
            "detail-copy-api-base",
            &s.detail.api_base.text,
            &s.t("copy"),
            &s.t("copied"),
        ));
    let api_field = ui::field(
        p,
        &s.t("accountApiBase"),
        None,
        api_error.as_deref(),
        api_row,
    );

    let platform_id = account
        .runtime
        .platform_account_id
        .clone()
        .unwrap_or_default();
    let platform_missing = platform_id.is_empty();
    let platform_text = if platform_missing {
        s.t("detailPlatformMissing")
    } else {
        platform_id.clone()
    };
    let platform_copy = (!platform_missing).then(|| {
        ui::copy_button(
            p,
            "detail-copy-platform-id",
            &platform_id,
            &s.t("copy"),
            &s.t("copied"),
        )
    });
    let platform_field = ui::field(
        p,
        &s.t("platformId"),
        None,
        None,
        read_only_field_value(
            p,
            "detail-platform-id",
            &platform_text,
            platform_missing,
            platform_copy,
        ),
    );

    let preset_missing = account.preset_id.is_empty();
    let preset_id_value = if preset_missing {
        "—".to_string()
    } else {
        account.preset_id.clone()
    };
    let preset_id_field = ui::field(
        p,
        &s.t("detailPresetId"),
        None,
        None,
        read_only_field_value(
            p,
            "detail-preset-id",
            &preset_id_value,
            preset_missing,
            Some(ui::copy_button(
                p,
                "detail-copy-preset-id",
                &account.preset_id,
                &s.t("copy"),
                &s.t("copied"),
            )),
        ),
    );
    ui::card(
        p,
        "sec-base",
        Some(&s.t("detailSectionBase")),
        Some(&s.t("detailSectionBaseDesc")),
        Some(ui::state_badge(p, &account.runtime.sync_state)),
        vec![
            label_field,
            preset_field,
            api_field,
            platform_field,
            preset_id_field,
        ],
    )
}

fn numeric_cell(key: &str, field: El) -> El {
    col().key(key).grow(1.0).shrink().min_w(0.0).child(field)
}

fn policy_section(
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
            text(&s.t("chatTitle"))
                .key("detail-policy-groups-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.text),
        )
        .child(
            text(&s.t("chatDesc"))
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
            text(&s.t("proactiveTitle"))
                .key("detail-proactive-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.text),
        )
        .child(
            text(&s.t("proactiveDesc"))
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
        vec![groups_block, proactive_block],
    )
}

struct SecretLabels<'a> {
    replace: &'a str,
    cancel: &'a str,
    stored: &'a str,
    missing: &'a str,
    no_value: &'a str,
    placeholder: &'a str,
}

#[allow(clippy::too_many_arguments)]
fn secret_row<S: 'static>(
    p: &Palette,
    prefix: &str,
    name: &str,
    hint: &str,
    has_key: bool,
    replacing: bool,
    edit: &TextEdit,
    access: impl for<'a> Fn(&'a mut S) -> &'a mut TextEdit + 'static,
    on_replace: impl Fn(&mut S, &mut Tx) + 'static,
    on_cancel: impl Fn(&mut S, &mut Tx) + 'static,
    labels: &SecretLabels<'_>,
) -> El {
    let mut head = row()
        .key(format!("{prefix}-head"))
        .w_full()
        .center_y()
        .gap(SPACE_2)
        .child(text(name).key("name").font(theme::label()).color(p.text))
        .child(
            ui::badge(
                p,
                if has_key {
                    labels.stored
                } else {
                    labels.missing
                },
                if has_key {
                    BadgeTone::Success
                } else {
                    BadgeTone::Warn
                },
            )
            .key(format!("{prefix}-badge")),
        )
        .child(el().key("spacer").grow(1.0).shrink());
    if replacing {
        head = head.child(ui::button(
            p,
            &format!("{prefix}-cancel"),
            labels.cancel,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            on_cancel,
        ));
    } else {
        head = head.child(ui::button(
            p,
            &format!("{prefix}-replace"),
            labels.replace,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            on_replace,
        ));
    }
    let mut body = col()
        .key(format!("{prefix}-row"))
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.surface)
        .border(1.0, p.border)
        .child(head);
    if replacing {
        body = body.child(
            ui::text_input_control::<S>(
                p,
                &format!("{prefix}-input"),
                edit,
                access,
                labels.placeholder,
                true,
                (),
            )
            .label(name),
        );
    } else {
        body = body.child(
            text(if has_key { hint } else { labels.no_value })
                .key(format!("{prefix}-hint"))
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    body
}

fn credentials_section(s: &State, p: &Palette, account: &AccountItem) -> El {
    let replace_label = s.t("secretReplace");
    let cancel_label = s.t("secretCancelReplace");
    let stored_label = s.t("secretStored");
    let missing_label = s.t("secretMissing");
    let no_value_label = s.t("secretNoValueHint");
    let placeholder_label = s.t("secretNewPlaceholder");
    let labels = SecretLabels {
        replace: &replace_label,
        cancel: &cancel_label,
        stored: &stored_label,
        missing: &missing_label,
        no_value: &no_value_label,
        placeholder: &placeholder_label,
    };
    let account_key_row = secret_row::<State>(
        p,
        "detail-account-key",
        &s.t("accountKey"),
        &s.t("accountKeyHint"),
        account.has_account_key,
        s.detail.account_key_replacing,
        &s.detail.account_key,
        |s: &mut State| &mut s.detail.account_key,
        |s: &mut State, _: &mut Tx| {
            s.detail.account_key_replacing = true;
            s.detail.account_key.replace_text("");
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| {
            s.detail.account_key_replacing = false;
            s.detail.account_key.replace_text("");
        },
        &labels,
    );
    let llm_key_row = secret_row::<State>(
        p,
        "detail-llm-api-key",
        &s.t("llmApiKey"),
        &s.t("llmApiKeyHint"),
        account.has_llm_api_key,
        s.detail.llm_api_key_replacing,
        &s.detail.llm_api_key,
        |s: &mut State| &mut s.detail.llm_api_key,
        |s: &mut State, _: &mut Tx| {
            s.detail.llm_api_key_replacing = true;
            s.detail.llm_api_key.replace_text("");
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| {
            s.detail.llm_api_key_replacing = false;
            s.detail.llm_api_key.replace_text("");
        },
        &labels,
    );

    let confirm_message = s.tf("dangerRemoveConfirm", &[("label", &account.label)]);
    let danger_action = if s.detail.remove_confirm {
        ui::inline_confirm(
            p,
            &confirm_message,
            &s.t("dangerConfirmRemove"),
            &s.t("cancel"),
            true,
            s.detail.removing,
            |s: &mut State, _: &mut Tx| actions::remove_account(s),
            |s: &mut State, _: &mut Tx| {
                s.detail.remove_confirm = false;
                s.detail.remove_error.clear();
            },
        )
    } else {
        row()
            .key("detail-remove-actions")
            .w_full()
            .child(ui::button(
                p,
                "detail-remove-btn",
                &s.t("dangerRemove"),
                ButtonVariant::Danger,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| {
                    s.detail.remove_confirm = true;
                    s.detail.remove_error.clear();
                },
            ))
    };
    let mut danger_col = col()
        .key("detail-danger-zone")
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_4)
        .radius(RADIUS_MD)
        .fill(p.danger_soft)
        .border(1.0, p.danger_border)
        .child(
            text(&s.t("dangerZoneTitle"))
                .key("detail-danger-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.danger),
        )
        .child(
            text(&s.t("dangerZoneDesc"))
                .key("detail-danger-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(danger_action);
    if !s.detail.remove_error.is_empty() {
        danger_col = danger_col.child(
            text(&s.detail.remove_error)
                .key("detail-remove-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    ui::card(
        p,
        "sec-credentials",
        Some(&s.t("detailSectionCredentials")),
        Some(&s.t("detailCredentialsDesc")),
        None,
        vec![account_key_row, llm_key_row, danger_col],
    )
}

fn save_bar(s: &State, p: &Palette) -> El {
    let busy_label = s.t("busy");
    let status_text = s.t("settingsUnsaved");
    let mut status = row()
        .key("detail-save-status")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .center_y()
        .gap(SPACE_2)
        .child(
            el().key("dot")
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.warn)
                .a11y_hidden(),
        )
        .child(
            text(&status_text)
                .key("detail-unsaved-label")
                .font(theme::label())
                .color(p.text),
        );
    if !s.detail.notice.is_empty() {
        status = status.child(
            text(&s.detail.notice)
                .key("detail-save-bar-notice")
                .font(theme::small())
                .color(p.text_secondary)
                .grow(1.0)
                .shrink()
                .truncate(),
        );
    }
    let save_btn = if s.detail.saving {
        let spin =
            crate::ui::feedback::spinner_colored(14.0, p.text_inverse.alpha(0.35), p.text_inverse)
                .key("spinner");
        let label = text(&busy_label)
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "detail-save",
            &busy_label,
            vec![spin, label],
            ButtonVariant::Primary,
            ButtonSize::Md,
            false,
            |s: &mut State, _: &mut Tx| actions::save_account_detail(s),
        )
    } else {
        ui::button(
            p,
            "detail-save",
            &s.t("save"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::save_account_detail(s),
        )
    };
    row()
        .key("detail-save-bar")
        .w_full()
        .h(56.0)
        .px(SPACE_4)
        .gap(SPACE_3)
        .center_y()
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(0.0, 8.0, p.shadow)
        .sticky_bottom(0.0)
        .child(status)
        .child(ui::button(
            p,
            "detail-discard",
            &s.t("settingsDiscard"),
            ButtonVariant::Secondary,
            ButtonSize::Md,
            !s.detail.saving,
            |s: &mut State, _: &mut Tx| actions::discard_detail_draft(s),
        ))
        .child(save_btn)
}

pub fn account_detail_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let Some(account) = s.current_account() else {
        return col()
            .key("account-detail")
            .w_full()
            .h_full()
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .padding(SPACE_6)
            .child(
                text(&s.t("viewEmptyNoAccount"))
                    .key("account-detail-empty")
                    .font(theme::body())
                    .color(p.text_secondary)
                    .wrap(),
            );
    };
    let proactive_cfg = s.proactive.as_ref().map(|resp| &resp.config);
    let drafts = s.detail.to_drafts(account, proactive_cfg);
    let errors = account_detail_errors(&drafts, proactive_cfg);
    let dirty = s.detail.is_dirty(account, proactive_cfg);

    let mut content = col()
        .key("account-detail-inner")
        .w_full()
        .max_w(900.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_5)
        .child(detail_header(s, p, account, dirty));
    if s.pending_nav.is_some() && dirty {
        content = content.child(ui::inline_confirm(
            p,
            &s.t("detailLeaveConfirm"),
            &s.t("detailLeaveDiscard"),
            &s.t("detailLeaveStay"),
            false,
            false,
            |s: &mut State, _: &mut Tx| actions::resolve_pending(s, true),
            |s: &mut State, _: &mut Tx| actions::resolve_pending(s, false),
        ));
    }
    content = content
        .child(base_section(s, p, account, &errors, overlays))
        .child(crate::views::persona::persona_section(s, p))
        .child(policy_section(s, p, account, &errors))
        .child(credentials_section(s, p, account));

    if dirty || s.detail.saving {
        content = content.child(save_bar(s, p));
    } else if !s.detail.notice.is_empty() {
        content = content.child(
            text(&s.detail.notice)
                .key("detail-notice")
                .role("status")
                .font(theme::small())
                .color(p.success)
                .wrap(),
        );
    }
    if !s.detail.error.is_empty() {
        content = content.child(
            text(&s.detail.error)
                .key("detail-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    col()
        .key("account-detail")
        .role("region")
        .label(&s.tf("detailPageLabel", &[("label", &account.label)]))
        .w_full()
        .h_full()
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .items_center()
        .child(content)
}
