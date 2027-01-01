//! Connection detail drawer plus shared sync-state and error presentation helpers.

use crate::actions;
use crate::format::format_datetime;
use crate::logic::engine_status::{self, EngineReadiness};
use crate::logic::harness as harness_logic;
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
pub(crate) use crate::views::connection_error::{
    localize_human_error, probe_remediation_error, remediation_actions,
};
use rune::{col, row, text, El, Tx};

const PIPELINE: [&str; 4] = ["CONNECTING", "READY", "SYNCING", "LIVE"];

/// Four-step sync pipeline indicator shared by the overview and the connection drawer.
pub(crate) fn state_machine_bar(p: &Palette, state: &str, aria_label: &str) -> El {
    let canonical = theme::canonical_state(state).unwrap_or("");
    let current_idx = PIPELINE.iter().position(|step| *step == canonical);
    let mut bar = row()
        .key("state-machine")
        .role("status")
        .label(aria_label)
        .w_full()
        .gap(6.0)
        .flex_wrap();
    for (idx, step) in PIPELINE.iter().enumerate() {
        let active = current_idx == Some(idx);
        let done = current_idx.is_some_and(|cur| idx < cur);
        let colors = p.state_colors(step);
        let (fg, bg, border) = if active {
            (colors.fg, colors.bg, colors.border)
        } else if done {
            (p.success, p.success_soft, p.success_border)
        } else {
            (p.text_tertiary, p.subtle, p.border)
        };
        let mut step_el = row()
            .key(format!("sm-{}", step.to_ascii_lowercase()))
            .h(24.0)
            .px(10.0)
            .gap(4.0)
            .center_y()
            .radius(RADIUS_FULL)
            .fill(bg)
            .border(1.0, border);
        if done {
            step_el = step_el.child(ui::icon_colored("check", 12.0, fg).key("done"));
        }
        step_el = step_el.child(text(*step).font(theme::caption()).color(fg).a11y_hidden());
        bar = bar.child(step_el);
    }
    bar
}

fn error_box(
    p: &Palette,
    key: &str,
    category: Option<&str>,
    title: &str,
    suggestion: &str,
    raw: &str,
    time: Option<String>,
) -> El {
    let mut box_el = col()
        .key(key)
        .w_full()
        .gap(6.0)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.danger_soft)
        .border(1.0, p.danger_border)
        .role("alert");
    if let Some(category) = category.map(str::trim).filter(|value| !value.is_empty()) {
        box_el = box_el.child(
            text(format!("[{category}]"))
                .key("category")
                .font(theme::small())
                .color(p.text_tertiary)
                .wrap_anywhere(),
        );
    }
    box_el = box_el.child(
        text(title.to_string())
            .key("title")
            .font(theme::subheading())
            .color(p.danger)
            .wrap_anywhere(),
    );
    if !suggestion.trim().is_empty() {
        box_el = box_el.child(
            text(suggestion.to_string())
                .key("suggestion")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap_anywhere(),
        );
    }
    if !raw.trim().is_empty() {
        box_el = box_el.child(
            text(raw.to_string())
                .key("raw")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .wrap_anywhere(),
        );
    }
    if let Some(time) = time {
        box_el = box_el.child(
            text(time)
                .key("time")
                .font(theme::small())
                .color(p.text_tertiary),
        );
    }
    box_el
}

fn kv_block(p: &Palette, key: &str, label: String, value: String, mono: bool) -> El {
    col()
        .key(key)
        .w_full()
        .gap(2.0)
        .child(
            text(label)
                .key("label")
                .font(theme::small())
                .color(p.text_secondary),
        )
        .child(
            text(value)
                .key("value")
                .font(if mono { theme::mono() } else { theme::body() })
                .color(p.text)
                .wrap_anywhere(),
        )
}

// Immediate-mode view helper passes each primitive directly; a parameter struct would churn every call site.
#[allow(clippy::too_many_arguments)]
fn action_button(
    p: &Palette,
    key: &str,
    icon_name: &str,
    label: &str,
    variant: ButtonVariant,
    enabled: bool,
    busy: bool,
    action: &'static str,
    account_id: &str,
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

fn engine_warning_section(
    s: &State,
    p: &Palette,
    account: &AccountItem,
    status: &engine_status::EngineStatus,
) -> El {
    let probe = s.harness_probes.get(&account.preset_id);
    let failed = status.readiness == EngineReadiness::Failed;
    let (bg, border, fg) = if failed {
        (p.danger_soft, p.danger_border, p.danger)
    } else {
        (p.warn_soft, p.warn_border, p.warn)
    };
    let localized_error = status
        .error
        .as_ref()
        .map(|error| localize_human_error(s, error));
    let mut section = col()
        .key("connection-engine-warning")
        .role("status")
        .w_full()
        .gap(6.0)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(bg)
        .border(1.0, border)
        .child(
            row()
                .w_full()
                .gap(6.0)
                .center_y()
                .child(ui::icon_colored("alert", 14.0, fg).key("icon"))
                .child(
                    text(s.t(engine_status::readiness_label_key(status)))
                        .key("title")
                        .font(theme::label())
                        .color(fg)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                ),
        );
    if let Some(error) = localized_error.as_ref() {
        section = section.child(
            text(error.title.clone())
                .key("error-title")
                .font(theme::small())
                .color(p.text)
                .wrap_anywhere(),
        );
        if !error.suggestion.trim().is_empty() {
            section = section.child(
                text(error.suggestion.clone())
                    .key("error-suggestion")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap_anywhere(),
            );
        }
        if !error.raw.trim().is_empty() {
            section = section.child(
                text(error.raw.clone())
                    .key("error-raw")
                    .font(theme::mono_small())
                    .color(p.text_secondary)
                    .wrap_anywhere(),
            );
        }
    } else if status.readiness == EngineReadiness::Unverified {
        section = section.child(
            text(s.t("connectionEngineUnverifiedBody"))
                .key("body")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    if let Some(verified) = probe.and_then(|report| report.verification.as_ref()) {
        let ts = if verified.status == "passed" {
            verified
                .verified_at
                .as_deref()
                .unwrap_or(&verified.checked_at)
        } else {
            verified.checked_at.as_str()
        };
        section = section.child(
            text(s.tf(
                "connectionEngineCheckedAt",
                &[("time", &format_datetime(ts, s.locale))],
            ))
            .key("checked-at")
            .font(theme::small())
            .color(p.text_tertiary),
        );
    }
    let remediation_human = localized_error
        .clone()
        .or_else(|| probe.and_then(|report| probe_remediation_error(s, report)));
    if let Some(human) = remediation_human.as_ref() {
        if let Some(rem) = remediation_actions(s, p, "connection-engine", human, &account.preset_id)
        {
            section = section.child(rem);
        }
    }
    let test_id = account.preset_id.clone();
    let testing = s.harness_testing.contains(&account.preset_id);
    let test_label = s.t(if testing { "busy" } else { "harnessTestBtn" });
    let mut test_children = Vec::new();
    if testing {
        test_children.push(ui::spinner(p, 13.0).key("spinner"));
    } else {
        test_children.push(ui::icon_colored("zap", 13.0, p.text).key("icon"));
    }
    test_children.push(
        text(test_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
    );
    let mut action_row = row()
        .key("connection-engine-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .child(ui::button_children(
            p,
            "connection-engine-test",
            &test_label,
            test_children,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !testing,
            move |s: &mut State, _tx: &mut Tx| {
                actions::test_harness(s, &test_id, false, false);
            },
        ));
    if remediation_human.is_none() {
        let open_id = account.preset_id.clone();
        action_row = action_row.child(ui::button(
            p,
            "connection-engine-open-harness",
            &s.t("harnessOpenSettings"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                s.connection_open = false;
                actions::open_harness_workbench(s, &open_id);
            },
        ));
    }
    section.child(action_row)
}

fn account_body(s: &State, p: &Palette, account: &AccountItem, busy: &str) -> El {
    let runtime = &account.runtime;
    let fallback = s
        .created_start_error
        .as_ref()
        .filter(|(id, _)| id == &account.id)
        .map(|(_, error)| error);
    let status = engine_status::derive_engine_status(
        account,
        s.harness_probes.get(&account.preset_id),
        fallback,
    );
    let engine_warn = engine_status::is_connected(&runtime.sync_state)
        && status.readiness != EngineReadiness::Verified;
    let mut status_row = row()
        .key("connection-status")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .flex_wrap()
        .child(ui::state_badge(p, &runtime.sync_state).key("connection-state-badge"));
    if engine_warn {
        let tone = if status.readiness == EngineReadiness::Unverified {
            BadgeTone::Warn
        } else {
            BadgeTone::Danger
        };
        status_row = status_row.child(
            ui::badge(p, &s.t(engine_status::readiness_label_key(&status)), tone)
                .key("connection-engine-badge"),
        );
    }
    status_row = status_row.child(
        text(s.t(if runtime.running {
            "running"
        } else {
            "stopped"
        }))
        .key("connection-running")
        .font(theme::small())
        .color(p.text_secondary),
    );
    if !busy.is_empty() {
        status_row = status_row
            .child(ui::spinner(p, 14.0).key("connection-spinner"))
            .child(
                text(s.t("busy"))
                    .key("connection-busy")
                    .font(theme::small())
                    .color(p.text_secondary),
            );
    }

    let error_section = if let Some(human) = &runtime.human_error {
        let localized = localize_human_error(s, human);
        let category_label = localized
            .brand
            .as_deref()
            .filter(|b| !b.is_empty())
            .map(harness_logic::brand_display_name)
            .unwrap_or(localized.category.as_str());
        let mut box_el = error_box(
            p,
            "connection-error-box",
            Some(category_label),
            &localized.title,
            &localized.suggestion,
            &localized.raw,
            runtime
                .last_error_at
                .as_deref()
                .map(|ts| format_datetime(ts, s.locale)),
        );
        if let Some(rem) =
            remediation_actions(s, p, "connection-error", &localized, &account.preset_id)
        {
            box_el = box_el.child(rem);
        }
        box_el
    } else if let Some(last) = runtime
        .last_error
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        error_box(
            p,
            "connection-error-box",
            None,
            &s.t("lastError"),
            "",
            last,
            runtime
                .last_error_at
                .as_deref()
                .map(|ts| format_datetime(ts, s.locale)),
        )
    } else {
        text(s.t("connectionNoError"))
            .key("connection-no-error")
            .font(theme::small())
            .color(p.text_secondary)
            .wrap()
    };

    let platform_value = match (
        runtime
            .platform_account_id
            .as_deref()
            .filter(|v| !v.is_empty()),
        runtime.display_name.as_deref().filter(|v| !v.is_empty()),
    ) {
        (Some(id), Some(name)) => format!("{id} ({name})"),
        (Some(id), None) => id.to_string(),
        (None, Some(name)) => format!("— ({name})"),
        (None, None) => "—".to_string(),
    };

    let kv = col()
        .key("connection-kv")
        .w_full()
        .gap(SPACE_3)
        .child(kv_block(
            p,
            "connection-kv-api-base",
            s.t("apiAddress"),
            if account.api_base.trim().is_empty() {
                "—".to_string()
            } else {
                account.api_base.clone()
            },
            true,
        ))
        .child(kv_block(
            p,
            "connection-kv-platform",
            s.t("platformId"),
            platform_value,
            true,
        ))
        .child(kv_block(
            p,
            "connection-kv-started",
            s.t("startedAt"),
            format_datetime(runtime.started_at.as_deref(), s.locale),
            true,
        ))
        .child(kv_block(
            p,
            "connection-kv-last-error",
            s.t("lastErrorAt"),
            format_datetime(runtime.last_error_at.as_deref(), s.locale),
            true,
        ));

    let mut body = col()
        .key("connection-body")
        .w_full()
        .gap(SPACE_4)
        .child(status_row)
        .child(state_machine_bar(
            p,
            &runtime.sync_state,
            &s.tf("stateSyncLabel", &[("state", &runtime.sync_state)]),
        ))
        .child(error_section);
    if runtime.human_error.is_none() && status.readiness != EngineReadiness::Verified {
        body = body.child(engine_warning_section(s, p, account, &status));
    }
    // The platform connection can be healthy while the account-data polls
    // fail; show the degraded data channel beside the connection error.
    if let Some(text) = s
        .account_data_error
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        body = body.child(error_box(
            p,
            "connection-account-data-error",
            None,
            &s.t("accountDataErrorTitle"),
            "",
            text,
            None,
        ));
    }
    body = body.child(kv);
    if !s.connection_error.trim().is_empty() {
        body = body.child(
            text(s.connection_error.clone())
                .key("connection-action-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap_anywhere(),
        );
    }
    body
}

fn daemon_body(s: &State, p: &Palette) -> El {
    let raw = s.api_error.clone().unwrap_or_default();
    let mut body = col()
        .key("connection-daemon")
        .w_full()
        .gap(SPACE_3)
        .child(error_box(
            p,
            "connection-daemon-error",
            None,
            &s.t("daemonDisconnected"),
            "",
            &raw,
            None,
        ))
        .child(
            text(s.t("daemonDisconnectedHint"))
                .key("connection-daemon-hint")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    if !s.connection_error.trim().is_empty() {
        body = body.child(
            text(s.connection_error.clone())
                .key("connection-action-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap_anywhere(),
        );
    }
    body
}

fn account_footer(s: &State, p: &Palette, account: &AccountItem, busy: &str) -> El {
    let running = account.runtime.running;
    let idle = busy.is_empty();
    row()
        .key("connection-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .justify_end()
        .child(action_button(
            p,
            "connection-start",
            "play",
            &s.t("start"),
            ButtonVariant::Primary,
            idle && !running,
            busy == "start",
            "start",
            &account.id,
        ))
        .child(action_button(
            p,
            "connection-stop",
            "stop",
            &s.t("stop"),
            ButtonVariant::Secondary,
            idle && running,
            busy == "stop",
            "stop",
            &account.id,
        ))
        .child(action_button(
            p,
            "connection-restart",
            "refresh",
            &s.t("restart"),
            ButtonVariant::Secondary,
            idle && running,
            busy == "restart",
            "restart",
            &account.id,
        ))
        .child(ui::button_with_icon(
            p,
            "connection-view-logs",
            "logs",
            &s.t("errorLogs"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
        ))
}

fn daemon_footer(s: &State, p: &Palette) -> El {
    let retrying = s.refreshing || s.retry_busy;
    let fg = p.text_inverse;
    let mut retry_children = Vec::new();
    if retrying {
        retry_children.push(ui::spinner(p, 14.0).key("spinner"));
    } else {
        retry_children.push(ui::icon_colored("refresh", 14.0, fg).key("icon"));
    }
    retry_children.push(
        text(s.t("retry"))
            .key("label")
            .font(theme::label())
            .color(fg)
            .a11y_hidden(),
    );
    row()
        .key("connection-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .justify_end()
        .child(ui::button_children(
            p,
            "connection-retry",
            &s.t("retry"),
            retry_children,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !retrying,
            |s: &mut State, _tx: &mut Tx| actions::refresh_all(s),
        ))
        .child(ui::button_with_icon(
            p,
            "connection-view-logs",
            "logs",
            &s.t("errorLogs"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
        ))
}

pub fn connection_drawer(s: &State, p: &Palette) -> Option<El> {
    if !s.connection_open {
        return None;
    }
    let title = s.t("connectionDetails");
    let account = s.current_account().cloned();
    let busy = s.connection_busy.clone();
    let daemon_unreachable = s.api_error.is_some() || s.status.is_none();
    let (body, footer) = match (&account, daemon_unreachable) {
        (Some(account), false) => (
            account_body(s, p, account, &busy),
            account_footer(s, p, account, &busy),
        ),
        _ => (daemon_body(s, p), daemon_footer(s, p)),
    };
    Some(ui::drawer(
        p,
        "connection-drawer",
        &title,
        &s.t("closeDrawer"),
        |s: &mut State, _tx: &mut Tx| actions::close_connection_drawer(s),
        380.0,
        body,
        Some(footer),
    ))
}
