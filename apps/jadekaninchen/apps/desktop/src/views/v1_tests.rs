//! Headless interaction coverage for the shell, overview, onboarding, logs,
//! command palette and connection drawer.

use crate::forms::*;
use crate::state::*;
use crate::views;
use rune::{Cx, El, Env, Key, KeyEvent, Mods, Runtime, Shell};

#[cfg(test)]
#[path = "v1_account_nav_tests.rs"]
mod account_nav;
#[cfg(test)]
#[path = "v1_drawers_tests.rs"]
mod drawers;
#[cfg(test)]
#[path = "v1_guide_tests.rs"]
mod guide_tests;
#[cfg(test)]
#[path = "v1_harness_onboarding_tests.rs"]
mod harness_onboarding_tests;
#[cfg(test)]
#[path = "v1_harness_tests.rs"]
mod harness_tests;
#[cfg(test)]
#[path = "v1_onboarding_logs_tests.rs"]
mod onboarding_logs;
#[cfg(test)]
#[path = "v1_update_tests.rs"]
mod update_tests;

fn press_key<S: 'static>(rt: &mut Runtime<S>, key: Key) {
    rt.key(KeyEvent {
        key,
        mods: Mods::default(),
    });
    rt.frame(0.0);
}

fn type_text<S: 'static>(rt: &mut Runtime<S>, text: &str) {
    press_key(rt, Key::Text(text.to_owned()));
}

fn app_view(s: &State, cx: &mut Cx<State>) -> El {
    views::view(s, cx)
}

fn live_keys(rt: &Runtime<State>) -> Vec<String> {
    rt.elements()
        .into_iter()
        .filter(|e| !e.exiting)
        .filter_map(|e| e.key)
        .collect()
}

fn has(rt: &Runtime<State>, key: &str) -> bool {
    live_keys(rt).iter().any(|k| k == key)
}

fn assert_has(rt: &Runtime<State>, keys: &[&str]) {
    let live = live_keys(rt);
    for key in keys {
        assert!(
            live.iter().any(|k| k == key),
            "missing key {key}; sample: {:?}",
            &live[..live.len().min(60)]
        );
    }
}

fn assert_a11y(rt: &Runtime<State>) {
    let issues = rt.a11y_audit();
    assert!(issues.is_empty(), "a11y issues: {issues:#?}");
}

fn scene_state(scene: &str) -> State {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, scene);
    state
}

fn overview_state() -> State {
    scene_state("overview")
}

fn without_accounts(mut state: State) -> State {
    if let Some(status) = &mut state.status {
        status.accounts.clear();
    }
    state
}

fn runtime(state: State) -> Runtime<State> {
    let mut rt = Runtime::new(state, app_view, (1140.0, 780.0), Env::new(false, 1.0));
    rt.frame(0.0);
    rt
}

fn reveal_in(rt: &mut Runtime<State>, scope: &str, key: &str) {
    let scope = scope.to_string();
    let key = key.to_string();
    rt.update(|_, tx| tx.scroll_center_in_instant(scope, key));
    rt.frame(0.0);
    rt.frame(0.0);
}

fn rename_account(state: &mut State, id: &str) {
    if let Some(status) = &mut state.status {
        for account in &mut status.accounts {
            if account.id == "acc-rabbit" {
                account.id = id.to_string();
                account.runtime.id = id.to_string();
            }
        }
    }
    if state.selected_account_id == "acc-rabbit" {
        state.selected_account_id = id.to_string();
    }
    if let Some((account_id, _)) = state.created_start_error.as_mut() {
        if account_id == "acc-rabbit" {
            *account_id = id.to_string();
        }
    }
}

fn clear_ui_state_for(account_id: &str) {
    let path = crate::shell::resolve_home_dir(None).join("ui-state.json");
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(mut map) = serde_json::from_str::<serde_json::Value>(&raw)
        .ok()
        .and_then(|value| value.as_object().cloned())
        .ok_or(())
    else {
        return;
    };
    let prefix = crate::logic::onboarding::checklist_storage_key(account_id);
    map.retain(|key, _| !key.starts_with(&prefix));
    if let Ok(text) = serde_json::to_string_pretty(&serde_json::Value::Object(map)) {
        let _ = std::fs::write(&path, text);
    }
}

#[test]
fn overview_scene_and_controls() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    rename_account(&mut state, "acc-overview-test");
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "app-root",
            "topbar",
            "brand-title",
            "account-select",
            "topbar-connection",
            "topbar-state-badge",
            "topbar-updated",
            "topbar-command",
            "topbar-refresh",
            "locale-select",
            "rail",
            "rail-check-acc-overview-test",
            "rail-account-acc-overview-test",
            "rail-add-account",
            "nav-overview",
            "nav-conversations",
            "nav-persona",
            "nav-presets",
            "nav-settings",
            "nav-logs",
            "rail-toggle",
            "main",
            "overview",
            "overview-title",
            "overview-chip-harness",
            "overview-chip-persona",
            "mood-chip",
            "overview-manage",
            "checklist",
            "checklist-row-key",
            "checklist-row-connection",
            "checklist-row-message",
            "checklist-dismiss",
            "overview-stat-conversations",
            "overview-stat-unread",
            "overview-stat-messages",
            "overview-stat-cost",
            "overview-connection",
            "overview-connection-badge",
            "overview-conn-start",
            "overview-conn-stop",
            "overview-conn-restart",
            "overview-conn-details",
            "overview-policy",
            "overview-policy-configure",
            "overview-proactive",
            "overview-proactive-configure",
            "overview-recent",
            "recent-row-dm-100000004",
        ],
    );

    rt.click("checklist-row-key");
    rt.frame(0.0);
    assert_has(&rt, &["checklist-detail-key", "checklist-row-connection"]);
    rt.click("checklist-row-connection");
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "checklist-detail-connection",
            "checklist-retry",
            "checklist-logs",
            "checklist-edit",
        ],
    );
    rt.click("checklist-edit");
    rt.frame(0.0);
    assert_eq!(rt.state.overview_sub_view, OverviewSubView::Detail);

    rt.update(|s, _| {
        s.overview_sub_view = OverviewSubView::Summary;
        s.detail_anchor = DetailAnchor::Base;
    });
    rt.frame(0.0);
    reveal_in(&mut rt, "overview", "overview-policy-configure");
    rt.click("overview-policy-configure");
    rt.frame(0.0);
    assert_eq!(rt.state.overview_sub_view, OverviewSubView::Detail);
    assert_eq!(rt.state.detail_anchor, DetailAnchor::Policy);

    rt.update(|s, _| {
        s.overview_sub_view = OverviewSubView::Summary;
        s.detail_anchor = DetailAnchor::Base;
    });
    rt.frame(0.0);
    rt.click("overview-conn-details");
    rt.frame(0.0);
    assert!(rt.state.connection_open);
    assert_has(
        &rt,
        &[
            "connection-drawer",
            "connection-start",
            "connection-stop",
            "connection-restart",
            "connection-view-logs",
        ],
    );
    assert_a11y(&rt);
    rt.click("connection-view-logs");
    rt.frame(0.0);
    assert!(rt.state.logs_form.open);
    assert_eq!(rt.state.logs_form.level, LogLevel::Error);
    assert_eq!(rt.state.logs_form.account_filter, "acc-overview-test");
    clear_ui_state_for("acc-overview-test");
}

#[test]
fn overview_recent_click_and_checklist_dismissal() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    rename_account(&mut state, "acc-overview-test");
    let mut rt = runtime(state);
    reveal_in(&mut rt, "overview", "recent-row-dm-100000004");
    rt.click("recent-row-dm-100000004");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Conversations);
    assert_eq!(rt.state.workbench.selected_key, "dm:100000004");
    clear_ui_state_for("acc-overview-test");

    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    let dismiss_id = format!("acc-overview-dismiss-{}", std::process::id());
    rename_account(&mut state, &dismiss_id);
    let mut rt = runtime(state);
    rt.click("checklist-dismiss");
    rt.frame(0.0);
    assert!(!has(&rt, "checklist"), "dismissed checklist hidden");
    clear_ui_state_for(&dismiss_id);
}

#[test]
fn shell_rail_batch_and_selects() {
    let mut rt = runtime(overview_state());
    rt.click("rail-toggle");
    rt.frame(0.0);
    assert!(rt.state.rail_collapsed);
    assert_has(
        &rt,
        &[
            "nav-overview",
            "nav-logs",
            "rail-account-acc-rabbit",
            "rail-add-account",
            "rail-toggle",
        ],
    );
    assert_a11y(&rt);
    rt.click("rail-toggle");
    rt.frame(0.0);
    assert!(!rt.state.rail_collapsed);

    rt.click("rail-check-acc-rabbit");
    rt.frame(0.0);
    assert!(rt.state.checked_accounts.contains("acc-rabbit"));
    assert_has(
        &rt,
        &[
            "batch-dock",
            "batch-bar",
            "batch-count",
            "batch-start",
            "batch-stop",
            "batch-cancel",
        ],
    );
    rt.click("batch-cancel");
    rt.frame(0.0);
    assert!(rt.state.checked_accounts.is_empty());
    assert!(!has(&rt, "batch-bar"));

    rt.click("locale-select");
    rt.frame(0.0);
    assert!(rt.state.locale_open);
    assert_has(&rt, &["locale-select-listbox", "locale-select-option-en"]);
    rt.click("locale-select-option-en");
    rt.frame(0.0);
    assert_eq!(rt.state.locale, crate::i18n::Locale::En);
    assert!(!rt.state.locale_open);

    rt.click("account-select");
    rt.frame(0.0);
    assert!(rt.state.account_select_open);
    assert_has(&rt, &["account-select-listbox"]);
    rt.click("account-select-option-acc-rabbit");
    rt.frame(0.0);
    assert!(!rt.state.account_select_open);

    rt.click("topbar-command");
    rt.frame(0.0);
    assert!(rt.state.command_open);
    press_key(&mut rt, Key::Escape);
    assert!(!rt.state.command_open);
}
