//! Account overview: activation checklist, stats, connection controls and summaries.

use super::overview_cards::{activity_ms, conn_button, recent_row, stat_card};
use super::overview_checklist::checklist_card;
use crate::actions;
use crate::format::format_number;
use crate::forms::proactive_count_from_response;
use crate::logic::account_detail::llm_key_missing;
use crate::model::{AccountItem, ConversationItem};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_3, SPACE_4, SPACE_5};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use crate::views::account_detail::open_credentials;
use crate::views::connection::state_machine_bar;
use rune::{col, el, row, text, Align, El, ScrollSpec, Tx};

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
    if llm_key_missing(account, &s.presets) {
        inner = inner.child(llm_key_notice(s, p));
    }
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

/// The account still connects without an LLM key, so replies would fail with no visible cause.
fn llm_key_notice(s: &State, p: &Palette) -> El {
    row()
        .key("overview-llm-key-missing")
        .role("status")
        .w_full()
        .gap(SPACE_3)
        .center_y()
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.warn_soft)
        .border(1.0, p.warn_border)
        .child(ui::icon_colored("alert", 16.0, p.warn).key("icon"))
        .child(
            text(s.t("llmKeyMissingNotice"))
                .key("message")
                .font(theme::small())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .wrap(),
        )
        .child(ui::button(
            p,
            "overview-llm-key-fix",
            &s.t("llmKeyMissingAction"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut Tx| {
                open_credentials(s, tx);
                s.detail.llm_api_key_replacing = true;
            },
        ))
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
