//! Account overview: activation checklist, stats, connection controls and summaries.

use crate::actions;
use crate::format::{format_number, format_relative_time, parse_ts_ms};
use crate::forms::proactive_count_from_response;
use crate::logic::onboarding::{
    activation_complete, checklist_storage_key, derive_activation_checklist, ActivationItemId,
    ActivationState,
};
use crate::model::{AccountItem, ConversationItem, HumanError};
use crate::state::{now_ms, State};
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_3, SPACE_4, SPACE_5};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use crate::views::connection::{localize_human_error, state_machine_bar};
use rune::{col, el, row, text, Align, Color, Cursor, El, ScrollSpec, TextStyle, Tx};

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

fn ui_state_get(key: &str) -> Option<String> {
    crate::prefs::get(key)
}

fn ui_state_set(key: &str, value: &str) {
    crate::prefs::set(key, value);
}

fn item_slug(id: ActivationItemId) -> &'static str {
    match id {
        ActivationItemId::Key => "key",
        ActivationItemId::Connection => "connection",
        ActivationItemId::Message => "message",
    }
}

fn activity_ms(item: &ConversationItem) -> i64 {
    item.last_activity_at
        .as_deref()
        .and_then(parse_ts_ms)
        .unwrap_or_else(|| item.latest_seq.parse::<i64>().unwrap_or(0))
}

fn unavailable(p: &Palette, s: &State) -> El {
    let message = s
        .api_error
        .clone()
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| s.t("daemonDisconnected"));
    col()
        .key("overview-unavailable")
        .w_full()
        .h_full()
        .fill(p.bg)
        .center()
        .gap(SPACE_3)
        .padding(32.0)
        .child(
            el().key("unavailable-icon")
                .size(44.0, 44.0)
                .center()
                .radius(22.0)
                .fill(p.danger_soft)
                .border(1.0, p.danger_border)
                .child(ui::icon_colored("alert", 20.0, p.danger).key("icon")),
        )
        .child(
            text(s.t("unavailableTitle"))
                .key("unavailable-title")
                .role("heading")
                .level(2)
                .font(theme::title())
                .color(p.text)
                .align(Align::Center),
        )
        .child(
            text(message)
                .key("unavailable-message")
                .font(theme::small())
                .color(p.text_secondary)
                .max_w(420.0)
                .align(Align::Center)
                .wrap(),
        )
        .child(ui::button(
            p,
            "overview-retry",
            &s.t("retry"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _tx: &mut Tx| actions::refresh_all(s),
        ))
}

fn stat_card(p: &Palette, key: &str, value: String, label: String) -> El {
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
fn conn_button(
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

fn checklist_card(s: &State, p: &Palette, account: &AccountItem) -> Option<El> {
    let storage_key = checklist_storage_key(&account.id);
    if s.checklist_dismissed.contains(&account.id)
        || ui_state_get(&storage_key).as_deref() == Some("1")
    {
        return None;
    }
    let fallback: Option<HumanError> = s
        .created_start_error
        .as_ref()
        .filter(|(id, _)| id.as_str() == account.id.as_str())
        .map(|(_, human)| localize_human_error(s, human));
    let items = derive_activation_checklist(account, s.conversations.len(), fallback.as_ref());
    let complete = activation_complete(&items);
    let done_count = items
        .iter()
        .filter(|item| item.state == ActivationState::Done)
        .count();
    let default_expanded = items
        .iter()
        .find(|item| item.state == ActivationState::Failed)
        .map(|item| item_slug(item.id).to_string())
        .unwrap_or_default();
    let expanded = s
        .checklist_expanded
        .clone()
        .unwrap_or_else(|| default_expanded.clone());
    let localized_runtime_error = account
        .runtime
        .human_error
        .as_ref()
        .map(|human| localize_human_error(s, human));
    let account_id = account.id.clone();
    let dismiss_key = storage_key.clone();
    let dismiss_account = account.id.clone();

    let mut right = row().key("checklist-right").gap(8.0).center_y().child(
        text(s.tf(
            "checklistProgress",
            &[
                ("done", &done_count.to_string()),
                ("total", &items.len().to_string()),
            ],
        ))
        .key("checklist-progress")
        .font(theme::small())
        .color(p.text_secondary),
    );
    if complete {
        right = right.child(ui::button(
            p,
            "checklist-dismiss",
            &s.t("checklistDismiss"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                s.checklist_dismissed.insert(dismiss_account.clone());
                ui_state_set(&dismiss_key, "1");
            },
        ));
    }

    let mut children = Vec::new();
    for item in &items {
        let id_slug = item_slug(item.id);
        let title = match item.id {
            ActivationItemId::Key => s.t("checklistKeyTitle"),
            ActivationItemId::Connection => s.t("checklistConnectionTitle"),
            ActivationItemId::Message => s.t("checklistMessageTitle"),
        };
        let state_label = match item.state {
            ActivationState::Done => s.t("checklistStateDone"),
            ActivationState::Failed => s.t("checklistStateFailed"),
            ActivationState::Pending => s.t("checklistStatePending"),
        };
        let state_color = match item.state {
            ActivationState::Done => p.success,
            ActivationState::Failed => p.danger,
            ActivationState::Pending => p.text_secondary,
        };
        let status_icon = match item.state {
            ActivationState::Done => {
                ui::icon_colored("check-circle", 16.0, p.success).key("status-icon")
            }
            ActivationState::Failed => ui::icon_colored("alert", 16.0, p.danger).key("status-icon"),
            ActivationState::Pending => el()
                .key("status-icon")
                .size(14.0, 14.0)
                .radius(7.0)
                .border(1.5, p.border_strong)
                .a11y_hidden(),
        };
        let is_open = expanded == id_slug;
        let id_slug_owned = id_slug.to_string();
        let default_expanded_press = default_expanded.clone();
        let toggle_row = row()
            .key(format!("checklist-row-{id_slug}"))
            .role("button")
            .label(title.clone())
            .expanded(is_open)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .w_full()
            .h(34.0)
            .px(8.0)
            .gap(10.0)
            .center_y()
            .radius(RADIUS_MD)
            .fill(Color::TRANSPARENT)
            .hover_fill(p.hover)
            .press_fill(p.active)
            .focus_ring(2.0, 2.0, p.focus)
            .on_press(move |s: &mut State, _tx: &mut Tx| {
                let current = s
                    .checklist_expanded
                    .clone()
                    .unwrap_or_else(|| default_expanded_press.clone());
                s.checklist_expanded = Some(if current == id_slug_owned {
                    String::new()
                } else {
                    id_slug_owned.clone()
                });
            })
            .child(status_icon)
            .child(
                text(title)
                    .key("title")
                    .font(theme::label())
                    .color(p.text)
                    .grow(1.0)
                    .shrink()
                    .truncate()
                    .a11y_hidden(),
            )
            .child(
                text(state_label)
                    .key("state")
                    .font(theme::small())
                    .color(state_color)
                    .a11y_hidden(),
            )
            .child(
                ui::icon_colored(
                    if is_open {
                        "chevron-up"
                    } else {
                        "chevron-down"
                    },
                    14.0,
                    p.text_tertiary,
                )
                .key("chevron"),
            );

        let mut item_col = col()
            .key(format!("checklist-item-{id_slug}"))
            .w_full()
            .gap(0.0)
            .child(toggle_row);
        if is_open {
            let mut detail = col()
                .key(format!("checklist-detail-{id_slug}"))
                .w_full()
                .gap(8.0)
                .pl(34.0)
                .pr(8.0)
                .pb(8.0);
            match item.id {
                ActivationItemId::Key => {
                    detail = detail.child(
                        text(s.t("checklistKeyDetail"))
                            .key("key-detail")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .wrap(),
                    );
                    if item.state == ActivationState::Failed {
                        detail = detail.child(
                            text(s.t("checklistKeyMissing"))
                                .key("key-missing")
                                .role("alert")
                                .font(theme::small())
                                .color(p.danger)
                                .wrap(),
                        );
                    }
                }
                ActivationItemId::Connection => {
                    let sync_state = item.sync_state.clone().unwrap_or_default();
                    let display_title = localized_runtime_error
                        .as_ref()
                        .map(|human| human.title.clone())
                        .filter(|title| !title.trim().is_empty())
                        .or_else(|| {
                            item.error_title
                                .clone()
                                .filter(|title| !title.trim().is_empty())
                        })
                        .unwrap_or_default();
                    let status_line = if !display_title.is_empty() {
                        s.tf(
                            "checklistConnectionFailedDetail",
                            &[
                                ("label", &s.t("checklistConnectionFailed")),
                                ("detail", &display_title),
                            ],
                        )
                    } else if item.state == ActivationState::Done {
                        s.t("checklistConnectionDetail")
                    } else {
                        s.t("checklistConnectionPending")
                    };
                    let mut status_meta = row()
                        .key("checklist-connection-meta")
                        .gap(8.0)
                        .center_y()
                        .flex_wrap();
                    if !sync_state.trim().is_empty() {
                        status_meta = status_meta
                            .child(ui::state_badge(p, &sync_state).key("checklist-state-badge"));
                    }
                    status_meta = status_meta.child(
                        text(status_line)
                            .key("status")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .wrap(),
                    );
                    detail = detail.child(status_meta);
                    if !display_title.is_empty() {
                        let raw = localized_runtime_error
                            .as_ref()
                            .map(|human| human.raw.clone())
                            .filter(|raw| !raw.trim().is_empty())
                            .or_else(|| item.error_raw.clone())
                            .unwrap_or_default();
                        let mut error_box = col()
                            .key("checklist-error")
                            .role("alert")
                            .w_full()
                            .gap(4.0)
                            .padding(SPACE_3)
                            .radius(RADIUS_MD)
                            .fill(p.danger_soft)
                            .border(1.0, p.danger_border)
                            .child(
                                text(display_title.clone())
                                    .key("error-title")
                                    .font(theme::subheading())
                                    .color(p.danger)
                                    .wrap_anywhere(),
                            );
                        if let Some(suggestion) = localized_runtime_error
                            .as_ref()
                            .map(|human| human.suggestion.clone())
                            .filter(|text| !text.trim().is_empty())
                        {
                            error_box = error_box.child(
                                text(suggestion)
                                    .key("error-suggestion")
                                    .font(theme::small())
                                    .color(p.text_secondary)
                                    .wrap_anywhere(),
                            );
                        }
                        if !raw.trim().is_empty() {
                            error_box = error_box.child(
                                text(raw)
                                    .key("error-raw")
                                    .font(theme::mono_small())
                                    .color(p.text_secondary)
                                    .wrap_anywhere(),
                            );
                        }
                        detail = detail.child(error_box);
                    }
                    let retrying = s.connection_busy == "restart" || s.retry_busy;
                    let retry_id = account_id.clone();
                    let fg = p.text_inverse;
                    let mut retry_children = Vec::new();
                    if retrying {
                        retry_children.push(ui::spinner(p, 13.0).key("spinner"));
                    } else {
                        retry_children.push(ui::icon_colored("refresh", 13.0, fg).key("icon"));
                    }
                    retry_children.push(
                        text(s.t("errorRetry"))
                            .key("label")
                            .font(theme::label())
                            .color(fg)
                            .a11y_hidden(),
                    );
                    detail = detail.child(
                        row()
                            .key("checklist-actions")
                            .w_full()
                            .gap(6.0)
                            .flex_wrap()
                            .child(ui::button_children(
                                p,
                                "checklist-retry",
                                &s.t("errorRetry"),
                                retry_children,
                                ButtonVariant::Primary,
                                ButtonSize::Sm,
                                !retrying,
                                move |s: &mut State, _tx: &mut Tx| {
                                    if s.status.is_none() || s.api_error.is_some() {
                                        actions::refresh_all(s);
                                    } else {
                                        actions::start_connection_action(s, &retry_id, "restart");
                                    }
                                },
                            ))
                            .child(ui::button(
                                p,
                                "checklist-logs",
                                &s.t("errorLogs"),
                                ButtonVariant::Secondary,
                                ButtonSize::Sm,
                                true,
                                |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
                            ))
                            .child(ui::button(
                                p,
                                "checklist-edit",
                                &s.t("checklistEdit"),
                                ButtonVariant::Secondary,
                                ButtonSize::Sm,
                                true,
                                |s: &mut State, _tx: &mut Tx| {
                                    actions::open_detail(s, crate::forms::DetailAnchor::Base);
                                },
                            )),
                    );
                }
                ActivationItemId::Message => {
                    let line = if item.state == ActivationState::Done {
                        s.tf(
                            "checklistMessageDetail",
                            &[
                                (
                                    "conversations",
                                    &format_number(
                                        item.conversation_count.unwrap_or(0) as f64,
                                        s.locale,
                                    ),
                                ),
                                (
                                    "messages",
                                    &format_number(
                                        item.message_count.unwrap_or(0) as f64,
                                        s.locale,
                                    ),
                                ),
                            ],
                        )
                    } else {
                        s.t("checklistMessagePending")
                    };
                    detail = detail.child(
                        text(line)
                            .key("message-detail")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .wrap(),
                    );
                }
            }
            item_col = item_col.child(detail);
        }
        children.push(item_col);
    }

    Some(ui::card(
        p,
        "checklist",
        Some(&s.t("checklistTitle")),
        None,
        Some(right),
        children,
    ))
}

fn recent_row(s: &State, p: &Palette, item: &ConversationItem) -> El {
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

fn account_overview(s: &State, p: &Palette, account: &AccountItem, overlays: &mut Vec<El>) -> El {
    let runtime = &account.runtime;
    let preset = s
        .presets
        .iter()
        .find(|preset| preset.id == account.preset_id);
    let preset_name = preset
        .map(|preset| preset.name.clone())
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| {
            if account.preset_id.trim().is_empty() {
                "—".to_string()
            } else {
                account.preset_id.clone()
            }
        });
    let is_direct = preset
        .map(|preset| preset.r#type == "direct-llm")
        .unwrap_or(false);
    let mode_label = s.t(if is_direct {
        "overviewModeLlm"
    } else {
        "overviewModeAcp"
    });
    let persona_id = account
        .persona
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| "default".to_string());
    let persona_name = s
        .personas
        .as_ref()
        .and_then(|personas| {
            personas
                .personas
                .iter()
                .find(|persona| persona.id == persona_id)
                .map(|persona| persona.name.clone())
        })
        .filter(|name| !name.trim().is_empty())
        .unwrap_or(persona_id);
    let chips = row()
        .key("overview-chips")
        .gap(6.0)
        .flex_wrap()
        .child(
            ui::badge(
                p,
                &s.tf("overviewChipPreset", &[("name", &preset_name)]),
                BadgeTone::Neutral,
            )
            .key("overview-chip-preset"),
        )
        .child(
            ui::badge(
                p,
                &s.tf("overviewChipMode", &[("name", &mode_label)]),
                BadgeTone::Neutral,
            )
            .key("overview-chip-mode"),
        )
        .child(
            ui::badge(
                p,
                &s.tf("overviewChipPersona", &[("name", &persona_name)]),
                BadgeTone::Neutral,
            )
            .key("overview-chip-persona"),
        );

    let mood_chip = crate::views::mood::mood_chip(s, p);
    overlays.push(crate::views::mood::mood_popover(s, p));

    let header = row()
        .key("overview-header")
        .w_full()
        .gap(12.0)
        .items_start()
        .child(
            col()
                .key("overview-heading")
                .grow(1.0)
                .shrink()
                .gap(6.0)
                .child(
                    text(account.label.clone())
                        .key("overview-title")
                        .role("heading")
                        .level(1)
                        .font(theme::display())
                        .color(p.text)
                        .wrap(),
                )
                .child(chips),
        )
        .child(el().key("overview-mood").shrink().child(mood_chip))
        .child(ui::button(
            p,
            "overview-manage",
            &s.t("overviewManage"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| {
                actions::open_detail(s, crate::forms::DetailAnchor::Base);
            },
        ));

    let total_unread: u32 = s.conversations.iter().map(|item| item.unread_count).sum();
    let messages_value = runtime
        .stats
        .as_ref()
        .map(|stats| {
            format!(
                "{} / {}",
                format_number(stats.inbound_received as f64, s.locale),
                format_number(stats.outbound_sent as f64, s.locale)
            )
        })
        .unwrap_or_else(|| {
            format!(
                "{} / {}",
                format_number(0.0, s.locale),
                format_number(0.0, s.locale)
            )
        });
    let cost_value = match &s.cost {
        Some(cost) => format!(
            "{} / {}",
            format_number(f64::from(cost.calls), s.locale),
            format_number(f64::from(cost.daily_call_cap), s.locale)
        ),
        None => format_number(0.0, s.locale),
    };
    let stats_row = row()
        .key("overview-stats")
        .w_full()
        .gap(12.0)
        .items_start()
        .child(stat_card(
            p,
            "overview-stat-conversations",
            format_number(s.conversations.len() as f64, s.locale),
            s.t("statsConversations"),
        ))
        .child(stat_card(
            p,
            "overview-stat-unread",
            format_number(f64::from(total_unread), s.locale),
            s.t("statsUnread"),
        ))
        .child(stat_card(
            p,
            "overview-stat-messages",
            messages_value,
            s.t("statsMessages"),
        ))
        .child(stat_card(
            p,
            "overview-stat-cost",
            cost_value,
            s.t("statsCost"),
        ));

    let busy = !s.connection_busy.is_empty();
    let can_control = !busy && !s.batch_running;
    let running = runtime.running;
    let mut connection_children = vec![state_machine_bar(
        p,
        &runtime.sync_state,
        &s.tf("stateSyncLabel", &[("state", &runtime.sync_state)]),
    )];
    connection_children.push(
        col()
            .key("overview-api-base")
            .w_full()
            .gap(2.0)
            .child(
                text(s.t("apiAddress"))
                    .key("label")
                    .font(theme::small())
                    .color(p.text_secondary),
            )
            .child(
                text(if account.api_base.trim().is_empty() {
                    "—".to_string()
                } else {
                    account.api_base.clone()
                })
                .key("value")
                .font(theme::mono())
                .color(p.text)
                .wrap_anywhere(),
            ),
    );
    connection_children.push(
        row()
            .key("overview-connection-actions")
            .w_full()
            .gap(8.0)
            .flex_wrap()
            .child(conn_button(
                p,
                "overview-conn-start",
                "play",
                &s.t("start"),
                ButtonVariant::Primary,
                can_control && !running,
                s.connection_busy == "start",
                &account.id,
                "start",
            ))
            .child(conn_button(
                p,
                "overview-conn-stop",
                "stop",
                &s.t("stop"),
                ButtonVariant::Secondary,
                can_control && running,
                s.connection_busy == "stop",
                &account.id,
                "stop",
            ))
            .child(conn_button(
                p,
                "overview-conn-restart",
                "refresh",
                &s.t("restart"),
                ButtonVariant::Secondary,
                can_control && running,
                s.connection_busy == "restart",
                &account.id,
                "restart",
            ))
            .child(ui::button(
                p,
                "overview-conn-details",
                &s.t("connectionDetails"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::open_connection_drawer(s),
            )),
    );
    if !s.connection_error.trim().is_empty() {
        connection_children.push(
            text(s.connection_error.clone())
                .key("overview-connection-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap_anywhere(),
        );
    }
    let connection_card = ui::card(
        p,
        "overview-connection",
        Some(&s.t("overviewConnectionTitle")),
        None,
        Some(ui::state_badge(p, &runtime.sync_state).key("overview-connection-badge")),
        connection_children,
    );

    let policy = &account.group_policy;
    let mention_line = s.t(if policy.require_mention_or_reply {
        "overviewPolicyMentionOn"
    } else {
        "overviewPolicyMentionOff"
    });
    let rooms_line = if policy.allowed_room_ids.is_empty() {
        s.t("overviewPolicyAllRooms")
    } else {
        s.tf(
            "overviewPolicyRooms",
            &[(
                "count",
                &format_number(policy.allowed_room_ids.len() as f64, s.locale),
            )],
        )
    };
    let cooldown_min = (policy.cooldown_ms as f64 / 60_000.0).round();
    let breaker_line = s.tf(
        "overviewPolicyBreaker",
        &[
            (
                "max",
                &format_number(
                    f64::from(policy.max_consecutive_auto_replies.max(1)),
                    s.locale,
                ),
            ),
            ("minutes", &format_number(cooldown_min, s.locale)),
        ],
    );
    let policy_card = ui::card(
        p,
        "overview-policy",
        Some(&s.t("chatTitle")),
        None,
        Some(ui::button(
            p,
            "overview-policy-configure",
            &s.t("overviewConfigure"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut Tx| {
                let anchor = crate::forms::DetailAnchor::Policy;
                actions::open_detail(s, anchor);
                tx.scroll_center_in_instant(
                    "account-detail",
                    crate::views::account_detail::anchor_section_key(anchor),
                );
            },
        )),
        vec![
            text(mention_line)
                .key("overview-policy-mention")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
            text(rooms_line)
                .key("overview-policy-rooms")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
            text(breaker_line)
                .key("overview-policy-breaker")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
        ],
    );

    let proactive_cfg = actions::proactive_config(s);
    let (tracked, reminders) = proactive_count_from_response(s.proactive.as_ref());
    let proactive_line = match proactive_cfg {
        Some(config) if !config.enabled => s.t("overviewProactiveOff"),
        Some(config) => {
            let quiet = if config.quiet_hours.trim().is_empty() {
                "—".to_string()
            } else {
                config.quiet_hours.clone()
            };
            s.tf(
                "overviewProactiveOn",
                &[
                    (
                        "idle",
                        &format_number(f64::from(config.idle_minutes), s.locale),
                    ),
                    ("quiet", &quiet),
                ],
            )
        }
        None => s.tf("overviewProactiveOn", &[("idle", "—"), ("quiet", "—")]),
    };
    let proactive_tracked = s.tf(
        "overviewProactiveTracked",
        &[
            ("count", &format_number(tracked as f64, s.locale)),
            ("reminders", &format_number(reminders as f64, s.locale)),
        ],
    );
    let proactive_card = ui::card(
        p,
        "overview-proactive",
        Some(&s.t("proactiveTitle")),
        None,
        Some(ui::button(
            p,
            "overview-proactive-configure",
            &s.t("overviewConfigure"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut Tx| {
                let anchor = crate::forms::DetailAnchor::Policy;
                actions::open_detail(s, anchor);
                tx.scroll_center_in_instant(
                    "account-detail",
                    crate::views::account_detail::anchor_section_key(anchor),
                );
            },
        )),
        vec![
            text(proactive_line)
                .key("overview-proactive-line")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
            text(proactive_tracked)
                .key("overview-proactive-tracked")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
        ],
    );

    let summary_row = row()
        .key("overview-summary-row")
        .w_full()
        .gap(12.0)
        .items_start()
        .child(
            el().key("overview-policy-slot")
                .grow(1.0)
                .min_w(0.0)
                .child(policy_card),
        )
        .child(
            el().key("overview-proactive-slot")
                .grow(1.0)
                .min_w(0.0)
                .child(proactive_card),
        );

    let mut recent: Vec<ConversationItem> = s.conversations.clone();
    recent.sort_by_key(|item| std::cmp::Reverse(activity_ms(item)));
    recent.truncate(5);
    let recent_children = if recent.is_empty() {
        vec![row()
            .key("overview-recent-empty")
            .w_full()
            .gap(10.0)
            .center_y()
            .child(
                text(s.t("recentConversationsEmpty"))
                    .key("empty-text")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .grow(1.0)
                    .shrink()
                    .wrap(),
            )
            .child(ui::button(
                p,
                "overview-recent-refresh",
                &s.t("refresh"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::refresh_all(s),
            ))]
    } else {
        recent.iter().map(|item| recent_row(s, p, item)).collect()
    };
    let recent_card = ui::card(
        p,
        "overview-recent",
        Some(&s.t("recentConversationsTitle")),
        None,
        Some(
            ui::badge(
                p,
                &format_number(s.conversations.len() as f64, s.locale),
                BadgeTone::Neutral,
            )
            .key("overview-recent-count"),
        ),
        recent_children,
    );

    let mut inner = col()
        .key("overview-inner")
        .w_full()
        .max_w(900.0)
        .gap(SPACE_4)
        .child(header);
    if let Some(checklist) = checklist_card(s, p, account) {
        inner = inner.child(checklist);
    }
    inner = inner
        .child(stats_row)
        .child(connection_card)
        .child(summary_row)
        .child(recent_card);

    col()
        .key("overview")
        .w_full()
        .h_full()
        .fill(p.bg)
        .scroll(ScrollSpec::default())
        .child(
            row()
                .key("overview-center")
                .w_full()
                .justify_center()
                .px(SPACE_5)
                .py(SPACE_5)
                .child(inner),
        )
}

pub fn overview_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    if s.show_onboarding() {
        return crate::views::onboarding::onboarding_view(s, p, overlays);
    }
    if s.status.is_none() {
        return unavailable(p, s);
    }
    let Some(account) = s.current_account().cloned() else {
        return unavailable(p, s);
    };
    account_overview(s, p, &account, overlays)
}
