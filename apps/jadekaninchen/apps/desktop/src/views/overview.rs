//! Account overview: activation checklist, stats, connection controls and summaries.

use super::overview_cards::{activity_ms, conn_button, harness_health_chip, recent_row, stat_card};
use super::overview_checklist::checklist_card;
use super::overview_engine_warning::engine_warning_card;
use crate::actions;
use crate::format::format_number;
use crate::forms::proactive_count_from_response;
use crate::logic::engine_status::{self, EngineReadiness};
use crate::model::{AccountItem, ConversationItem};
use crate::state::{DaemonPhase, State, ViewKey};
use crate::theme::{self, Palette, RADIUS_FULL, SPACE_3, SPACE_4, SPACE_5};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use crate::views::connection::state_machine_bar;
use rune::{col, el, row, text, Align, Cursor, El, ScrollSpec, Tx};

fn starting_service(p: &Palette, s: &State) -> El {
    col()
        .key("overview-starting")
        .role("status")
        .label(s.t("startingServiceTitle"))
        .w_full()
        .h_full()
        .fill(p.bg)
        .center()
        .gap(SPACE_3)
        .padding(32.0)
        .child(ui::spinner(p, 28.0).key("starting-spinner"))
        .child(
            text(s.t("startingServiceTitle"))
                .key("starting-title")
                .role("heading")
                .level(2)
                .font(theme::title())
                .color(p.text)
                .align(Align::Center),
        )
        .child(
            text(s.t("startingServiceDesc"))
                .key("starting-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .max_w(420.0)
                .align(Align::Center)
                .wrap(),
        )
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

fn account_overview(s: &State, p: &Palette, account: &AccountItem, overlays: &mut Vec<El>) -> El {
    let runtime = &account.runtime;
    let engine_status = {
        let fallback = s
            .created_start_error
            .as_ref()
            .filter(|(id, _)| id == &account.id)
            .map(|(_, error)| error);
        engine_status::derive_engine_status(
            account,
            s.harness_probes.get(&account.preset_id),
            fallback,
        )
    };
    let engine_connected = engine_status::is_connected(&runtime.sync_state);
    let engine_warn = engine_connected && engine_status.readiness != EngineReadiness::Verified;
    let harness_chip = harness_health_chip(s, p, account);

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
        .center_y()
        .child(harness_chip)
        .child({
            let persona_chip_label = s.tf("overviewChipPersona", &[("name", &persona_name)]);
            row()
                .key("overview-chip-persona")
                .role("button")
                .label(persona_chip_label.clone())
                .help(s.t("navPersona"))
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .radius(RADIUS_FULL)
                .min_h(24.0)
                .padding(2.0)
                .center_y()
                .hover_fill(p.hover)
                .press_fill(p.active)
                .focus_ring(2.0, 1.0, p.focus)
                .on_press(|s: &mut State, _tx: &mut Tx| {
                    actions::request_view(s, ViewKey::Persona);
                })
                .child(
                    ui::badge(p, &persona_chip_label, BadgeTone::Neutral)
                        .key("overview-chip-persona-badge"),
                )
        });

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
    if engine_warn {
        let tone = if engine_status.readiness == EngineReadiness::Unverified {
            p.warn
        } else {
            p.danger
        };
        connection_children.push(
            row()
                .key("overview-connection-engine-warning")
                .role("status")
                .w_full()
                .gap(6.0)
                .items_start()
                .child(ui::icon_colored("alert", 14.0, tone).key("icon"))
                .child(
                    text(s.tf(
                        "overviewConnectionEngineWarning",
                        &[(
                            "status",
                            &s.t(engine_status::readiness_label_key(&engine_status)),
                        )],
                    ))
                    .key("text")
                    .font(theme::small())
                    .color(tone)
                    .grow(1.0)
                    .shrink()
                    .wrap(),
                ),
        );
    }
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
    let connection_badge = if engine_warn {
        let tone = if engine_status.readiness == EngineReadiness::Unverified {
            BadgeTone::Warn
        } else {
            BadgeTone::Danger
        };
        row()
            .key("overview-connection-badges")
            .gap(6.0)
            .center_y()
            .flex_wrap()
            .child(ui::state_badge(p, &runtime.sync_state).key("overview-connection-badge"))
            .child(
                ui::badge(
                    p,
                    &s.t(engine_status::readiness_label_key(&engine_status)),
                    tone,
                )
                .key("overview-connection-engine-badge"),
            )
    } else {
        ui::state_badge(p, &runtime.sync_state).key("overview-connection-badge")
    };
    let connection_card = ui::card(
        p,
        "overview-connection",
        Some(&s.t("overviewConnectionTitle")),
        None,
        Some(connection_badge),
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
    if engine_warn {
        inner = inner.child(engine_warning_card(s, p, account, &engine_status));
    }
    inner = inner
        .child(stats_row)
        .child(connection_card)
        .child(summary_row)
        .child(recent_card);

    let page = col()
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
        );
    ui::scroll_bar_y(p, page)
}

pub fn overview_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    if s.show_onboarding() {
        return crate::views::onboarding::onboarding_view(s, p, overlays);
    }
    if s.status.is_none() {
        if s.daemon_phase == DaemonPhase::Starting && s.api_error.is_none() {
            return starting_service(p, s);
        }
        return unavailable(p, s);
    }
    let Some(account) = s.current_account().cloned() else {
        return unavailable(p, s);
    };
    account_overview(s, p, &account, overlays)
}
