//! Headless interaction coverage for the shell, overview, onboarding, logs,
//! command palette and connection drawer.

use crate::forms::*;
use crate::state::*;
use crate::views;
use rune::{Cx, El, Env, Key, KeyEvent, Mods, Runtime, Shell};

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
            "nav-presets",
            "nav-settings",
            "nav-logs",
            "rail-toggle",
            "main",
            "overview",
            "overview-title",
            "overview-chip-preset",
            "overview-chip-mode",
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
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    let mut rt = runtime(state);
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

#[test]
fn onboarding_steps_validation_and_modes() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    state.force_onboarding = true;
    state.onboarding = OnboardingForm::new(
        OnboardingMode::Onboarding,
        "https://api.mondchat.com",
        "",
        "opencode-acp",
    );
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "onboarding",
            "onboarding-card",
            "onboarding-rail",
            "onboarding-step-1",
            "onboarding-step-2",
            "onboarding-step-3",
            "onboarding-label",
            "onboarding-key",
            "onboarding-paste",
            "onboarding-advanced-toggle",
            "onboarding-locale",
            "onboarding-dismiss",
            "onboarding-back",
            "onboarding-primary",
        ],
    );
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 1);
    assert!(rt.state.onboarding.touched);
    assert_has(&rt, &["field-error"]);

    rt.click("onboarding-label");
    type_text(&mut rt, "Test Agent");
    rt.click("onboarding-key");
    type_text(&mut rt, "mc_agent_secret");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.label.text, "Test Agent");
    assert_eq!(rt.state.onboarding.account_key.text, "mc_agent_secret");
    assert!(rt.state.onboarding.edited_key);

    rt.click("onboarding-advanced-toggle");
    rt.frame(0.0);
    assert!(rt.state.onboarding.advanced_open);
    assert_has(&rt, &["onboarding-api-base", "onboarding-advanced"]);

    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 2);
    assert_has(
        &rt,
        &[
            "onboarding-modes",
            "onboarding-mode-acp",
            "onboarding-mode-direct-llm",
            "onboarding-advanced-toggle",
        ],
    );
    rt.click("onboarding-mode-direct-llm");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.work_mode, WorkMode::DirectLlm);
    assert_eq!(rt.state.onboarding.preset_id, "direct-llm");
    assert_has(
        &rt,
        &[
            "onboarding-llm-key",
            "onboarding-workspace",
            "onboarding-workspace-pick",
            "onboarding-preset",
        ],
    );

    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 3);
    assert_has(
        &rt,
        &[
            "onboarding-review",
            "review-label",
            "review-api-base",
            "review-mode",
            "review-preset",
        ],
    );
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.submit_error.is_empty());
    assert_has(&rt, &["onboarding-submit-error"]);

    rt.click("onboarding-back");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 2);
    rt.click("onboarding-back");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 1);
    rt.click("onboarding-dismiss");
    rt.frame(0.0);
    assert!(!rt.state.force_onboarding);
}

#[test]
fn onboarding_advanced_invalid_api_reveals_error() {
    let mut state = State::new();
    state.force_onboarding = true;
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    rt.click("onboarding-label");
    type_text(&mut rt, "A");
    rt.click("onboarding-key");
    type_text(&mut rt, "mc_agent_x");
    rt.click("onboarding-advanced-toggle");
    rt.frame(0.0);
    rt.update(|s, _| {
        s.onboarding.api_base.replace_text("ftp://bad");
        s.onboarding.edited_api_base = true;
    });
    rt.click("onboarding-advanced-toggle");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.advanced_open);
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 1);
    assert_has(&rt, &["onboarding-api-base", "field-error"]);
}

#[test]
fn logs_drawer_filters_expand_and_paging() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "logs");
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "logs-drawer",
            "logs-toolbar",
            "logs-title",
            "logs-level-all",
            "logs-level-error",
            "logs-level-warn",
            "logs-level-info",
            "logs-level-debug",
            "logs-account",
            "logs-keyword",
            "logs-follow",
            "logs-export",
            "logs-refresh",
            "logs-close",
            "logs-list",
        ],
    );
    fn line_keys(rt: &Runtime<State>) -> Vec<String> {
        live_keys(rt)
            .into_iter()
            .filter(|k| k.starts_with("log-line-"))
            .collect()
    }
    assert_eq!(line_keys(&rt).len(), 4);
    rt.click("logs-level-error");
    rt.frame(0.0);
    assert_eq!(rt.state.logs_form.level, LogLevel::Error);
    assert_eq!(line_keys(&rt).len(), 1);
    rt.click("logs-level-all");
    rt.frame(0.0);
    assert_eq!(line_keys(&rt).len(), 4);

    rt.click("logs-account");
    rt.frame(0.0);
    assert!(rt.state.logs_account_select_open);
    assert_has(
        &rt,
        &[
            "logs-account-listbox",
            "logs-account-option-all",
            "logs-account-option-acc-rabbit",
        ],
    );
    rt.click("logs-account-option-acc-rabbit");
    rt.frame(0.0);
    assert_eq!(rt.state.logs_form.account_filter, "acc-rabbit");
    assert!(!rt.state.logs_account_select_open);

    rt.click("logs-keyword");
    type_text(&mut rt, "token");
    rt.frame(0.0);
    assert_eq!(rt.state.logs_form.keyword.text, "token");
    assert_eq!(line_keys(&rt).len(), 1);
    type_text(&mut rt, "zzzz");
    rt.frame(0.0);
    assert!(line_keys(&rt).is_empty());
    assert_has(&rt, &["logs-empty", "logs-clear-filters"]);
    rt.click("logs-clear-filters");
    rt.frame(0.0);
    assert_eq!(rt.state.logs_form.keyword.text, "");
    assert_eq!(rt.state.logs_form.account_filter, "");
    assert_eq!(line_keys(&rt).len(), 4);

    let first_line = line_keys(&rt)[0].clone();
    rt.click(&first_line);
    rt.frame(0.0);
    assert!(!rt.state.logs_form.expanded.is_empty());
    let raw_keys: Vec<String> = live_keys(&rt)
        .into_iter()
        .filter(|k| k.starts_with("log-raw-"))
        .collect();
    assert_eq!(raw_keys.len(), 1);
    let copy_keys: Vec<String> = live_keys(&rt)
        .into_iter()
        .filter(|k| k.starts_with("log-copy-"))
        .collect();
    assert_eq!(copy_keys.len(), 1);
    rt.click(&copy_keys[0]);
    rt.frame(0.0);
    assert!(!rt.state.toasts.is_empty());

    let mut many = Vec::new();
    for index in 0..100 {
        many.push(crate::model::LogEntry {
            ts: "2026-12-19T09:30:01.120Z".into(),
            level: "info".into(),
            account_id: None,
            scope: "test".into(),
            message: format!("line {index}"),
        });
    }
    rt.update(|s, _| {
        s.logs = Some(many);
        s.logs_form.expanded.clear();
    });
    rt.frame(0.0);
    assert_has(&rt, &["logs-load-older"]);
    reveal_in(&mut rt, "logs-list", "logs-load-older");
    rt.click("logs-load-older");
    rt.frame(0.0);
    assert_eq!(rt.state.logs_form.limit, 160);
    assert!(!has(&rt, "logs-load-older"));

    rt.click("logs-close");
    rt.frame(0.0);
    assert!(!rt.state.logs_form.open);
    assert!(!has(&rt, "logs-drawer"));
}

#[test]
fn logs_drawer_loading_empty_and_error_states() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "logs");
    state.logs = None;
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_has(&rt, &["logs-loading"]);
    rt.update(|s, _| s.logs = Some(vec![]));
    rt.frame(0.0);
    assert_has(&rt, &["logs-empty"]);
    rt.update(|s, _| s.logs_error = "boom".into());
    rt.frame(0.0);
    assert_has(&rt, &["logs-error", "logs-retry"]);
}

#[test]
fn command_palette_filters_and_runs() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    state.command_open = true;
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "command-overlay",
            "command-scrim",
            "command-dialog",
            "command-search",
            "command-input",
            "command-list",
            "command-item-account-acc-rabbit",
            "command-item-view-overview",
            "command-item-view-settings",
            "command-item-action-logs",
            "command-item-action-add-account",
            "command-item-action-refresh",
            "command-footer",
        ],
    );
    rt.click("command-input");
    press_key(&mut rt, Key::Down);
    assert_eq!(rt.state.command_active, 1);
    press_key(&mut rt, Key::Up);
    assert_eq!(rt.state.command_active, 0);
    type_text(&mut rt, "logs");
    rt.frame(0.0);
    assert_eq!(rt.state.command_query.text, "logs");
    assert_has(&rt, &["command-item-action-logs"]);
    assert!(!has(&rt, "command-item-view-settings"));
    press_key(&mut rt, Key::Enter);
    assert!(!rt.state.command_open);
    assert!(rt.state.logs_form.open);
    assert!(!has(&rt, "command-dialog"));

    rt.update(|s, _| {
        s.command_open = true;
        s.command_query.replace_text("zzzz-nothing");
    });
    rt.frame(0.0);
    assert_has(&rt, &["command-empty"]);
    press_key(&mut rt, Key::Escape);
    assert!(!rt.state.command_open);

    rt.update(|s, _| {
        s.command_open = true;
        s.command_query.replace_text("settings");
    });
    rt.frame(0.0);
    let key = live_keys(&rt)
        .into_iter()
        .find(|k| k.starts_with("command-item-view-settings"))
        .expect("settings item");
    rt.click(&key);
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Settings);
    assert!(!rt.state.command_open);
}

#[test]
fn connection_drawer_and_unavailable_state() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "connection");
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "connection-drawer",
            "connection-drawer-close",
            "connection-state-badge",
            "connection-status",
            "connection-no-error",
            "state-machine",
            "sm-connecting",
            "sm-ready",
            "sm-syncing",
            "sm-live",
            "connection-kv-api-base",
            "connection-kv-platform",
            "connection-kv-started",
            "connection-kv-last-error",
            "connection-start",
            "connection-stop",
            "connection-restart",
            "connection-view-logs",
        ],
    );
    rt.click("connection-drawer-close");
    rt.frame(0.0);
    assert!(!rt.state.connection_open);
    assert!(!has(&rt, "connection-drawer"));

    let mut state = State::new();
    state.api_error = Some("connection refused".into());
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "error-banner",
            "error-banner-title",
            "error-banner-details",
            "error-banner-logs",
            "error-banner-retry",
            "overview-unavailable",
            "overview-retry",
        ],
    );
    rt.click("error-banner-details");
    rt.frame(0.0);
    assert!(rt.state.connection_open);
    assert_has(
        &rt,
        &[
            "connection-drawer",
            "connection-daemon-error",
            "connection-retry",
            "connection-view-logs",
        ],
    );
    assert_a11y(&rt);
}

#[test]
fn connection_drawer_shows_account_data_error() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "connection");
    state.locale = crate::i18n::Locale::En;
    state.account_data_error = Some("HTTP 500 get_mood".into());
    let mut rt = runtime(state);
    assert_a11y(&rt);
    // The platform connection stays healthy while the data channel degrades.
    assert_has(
        &rt,
        &[
            "connection-drawer",
            "connection-no-error",
            "connection-account-data-error",
        ],
    );
    rt.update(|s, _| s.account_data_error = None);
    rt.frame(0.0);
    assert!(!has(&rt, "connection-account-data-error"));
}

// The minimize choice writes the consent marker into the daemon home, so the
// close dialog tests point the daemon at a temp dir, never the real profile.
fn close_confirm_state(home: &std::path::Path) -> State {
    let mut state = State::new();
    state.locale = crate::i18n::Locale::En;
    state.daemon = Some(crate::shell::DaemonHandle::new(
        crate::shell::DaemonLauncherOptions {
            home_dir: Some(home.to_path_buf()),
            ..Default::default()
        },
    ));
    state.close_confirm = true;
    state
}

#[test]
fn close_confirm_dialog_minimize_writes_background_marker() {
    let home = crate::shell::test_support::temp_dir("dialog-minimize");
    let mut rt = runtime(close_confirm_state(&home));
    assert_has(
        &rt,
        &[
            "close-confirm-modal",
            "close-confirm-quit",
            "close-confirm-minimize",
        ],
    );
    rt.click("close-confirm-minimize");
    rt.frame(0.0);
    assert!(!rt.state.close_confirm);
    assert!(!has(&rt, "close-confirm-modal"));
    let content = std::fs::read_to_string(home.join("background-close-confirmed"))
        .expect("minimize choice writes the consent marker");
    let stamp = content
        .strip_suffix('\n')
        .expect("marker ends with newline");
    let ms = crate::format::parse_ts_ms(stamp).expect("marker timestamp parses");
    assert_eq!(crate::format::format_iso_utc(ms), stamp);
    crate::shell::test_support::cleanup(&home);
}

#[test]
fn close_confirm_dialog_quit_requests_app_quit() {
    let home = crate::shell::test_support::temp_dir("dialog-quit");
    let mut rt = runtime(close_confirm_state(&home));
    rt.click("close-confirm-quit");
    rt.frame(0.0);
    assert!(rt.state.quitting);
    assert!(!rt.state.close_confirm);
    assert_eq!(rt.shell_request, Some(Shell::Quit));
    assert!(
        !home.join("background-close-confirmed").exists(),
        "quit must not store background-close consent"
    );
    crate::shell::test_support::cleanup(&home);
}
