//! Headless interaction tests for onboarding and the logs drawer.

use super::*;

#[test]
fn onboarding_steps_validation_and_modes() {
    let mut state = State::new();
    crate::demo::apply_scene(&mut state, "overview");
    let mut state = without_accounts(state);
    state.onboarding = OnboardingForm::new(
        OnboardingMode::Onboarding,
        crate::model::default_api_base(),
        "",
        "opencode",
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
            "onboarding-presets",
            "onboarding-preset-option-opencode",
            "onboarding-preset-option-antigravity",
            "onboarding-advanced-toggle",
            "onboarding-quick-check",
        ],
    );
    rt.click("onboarding-preset-option-antigravity");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "antigravity");
    // Step 1's advanced_open is independent of Step 2's workspace_advanced_open.
    assert!(!rt.state.onboarding.workspace_advanced_open);
    assert_has(
        &rt,
        &["onboarding-remediation", "onboarding-remediation-docs"],
    );
    assert!(!has(&rt, "onboarding-workspace"));
    reveal_in(&mut rt, "onboarding", "onboarding-advanced-toggle");
    rt.click("onboarding-advanced-toggle");
    rt.frame(0.0);
    assert!(rt.state.onboarding.workspace_advanced_open);
    assert_has(&rt, &["onboarding-workspace", "onboarding-workspace-pick"]);

    reveal_in(&mut rt, "onboarding", "onboarding-primary");
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 3);
    assert_has(
        &rt,
        &[
            "onboarding-review",
            "review-label",
            "review-api-base",
            "review-preset",
            "onboarding-unready-warning",
        ],
    );
    let review_tree = rt.a11y_json();
    assert!(review_tree.contains("Default AI harness"));
    assert!(!review_tree.contains("Default ACP preset"));
    // Unready harness requires explicit secondary confirmation before submitting.
    reveal_in(&mut rt, "onboarding", "onboarding-primary");
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert!(rt.state.onboarding.confirm_unready_harness);
    assert_has(&rt, &["inline-confirm", "inline-confirm-yes"]);
    reveal_in(&mut rt, "onboarding", "inline-confirm-yes");
    rt.click("inline-confirm-yes");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.submit_error.is_empty());
    assert_has(&rt, &["onboarding-submit-error"]);

    reveal_in(&mut rt, "onboarding", "onboarding-back");
    rt.click("onboarding-back");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 2);
    reveal_in(&mut rt, "onboarding", "onboarding-back");
    rt.click("onboarding-back");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 1);
}

#[test]
fn onboarding_advanced_invalid_api_reveals_error() {
    let mut state = without_accounts(overview_state());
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
fn review_step_uses_mode_specific_preset_label() {
    // QuickAdd ends on step 2 in the wizard, so render review_step directly to guard the branch.
    let render_a11y = |mode: OnboardingMode| {
        let mut state = without_accounts(overview_state());
        state.locale = crate::i18n::Locale::En;
        state.onboarding =
            OnboardingForm::new(mode, crate::model::default_api_base(), "", "opencode");
        let mut rt = Runtime::new(
            state,
            |s, _cx| {
                let p = crate::theme::palette(false);
                crate::views::onboarding_steps::review_step(s, &p)
            },
            (760.0, 520.0),
            Env::new(false, 1.0),
        );
        rt.frame(0.0);
        rt.a11y_json()
    };

    let onboarding = render_a11y(OnboardingMode::Onboarding);
    assert!(onboarding.contains("Default AI harness"));
    assert!(!onboarding.contains("Default ACP preset"));

    let quick_add = render_a11y(OnboardingMode::QuickAdd);
    assert!(quick_add.contains("AI harness"));
    assert!(!quick_add.contains("Default AI harness"));
}
