//! Headless interaction tests for command palette, connection drawer and close dialog.

use super::*;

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
