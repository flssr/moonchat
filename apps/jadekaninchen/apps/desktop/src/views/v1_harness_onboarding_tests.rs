//! Headless interaction coverage for onboarding handshake/token binding and harness snapshot guards.

use super::*;

fn unverified_opencode_probe() -> crate::model::HarnessProbeReport {
    crate::model::HarnessProbeReport {
        brand: "opencode".into(),
        profile_id: "opencode".into(),
        availability: "unverified".into(),
        resolved_command: Some("opencode".into()),
        command_source: "path".into(),
        version: Some("2.0.21".into()),
        auth_status: "authenticated".into(),
        checked_at: "2026-12-30T10:00:00Z".into(),
        ..Default::default()
    }
}

#[test]
fn onboarding_auto_test_key_is_bounded_and_switching_preset_clears_stale_result() {
    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 2;
    state.onboarding.preset_id = "opencode".into();
    state.onboarding.selected_model = String::new();
    state.onboarding.test_result = None;
    state.onboarding.auto_test_key.clear();
    state
        .harness_probes
        .insert("opencode".into(), unverified_opencode_probe());
    let mut rt = runtime(state);
    assert_has(&rt, &["onboarding-quick-check", "onboarding-remediation"]);
    rt.update(|s, _| {
        crate::actions::maybe_auto_test_onboarding_harness(s);
    });
    assert_eq!(rt.state.onboarding.auto_test_key, "opencode|");
    rt.update(|s, _| {
        crate::actions::maybe_auto_test_onboarding_harness(s);
    });
    assert_eq!(rt.state.onboarding.auto_test_key, "opencode|");

    rt.update(|s, _| {
        s.onboarding.test_result = Some(crate::model::HarnessTestResult {
            ok: true,
            resolved_model: Some("openai/gpt-5".into()),
            ..Default::default()
        });
    });
    rt.frame(0.0);
    assert_has(&rt, &["onboarding-test-ok", "onboarding-test-btn"]);
    rt.click("onboarding-preset-option-antigravity");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "antigravity");
    assert!(rt.state.onboarding.test_result.is_none());
    assert!(rt.state.onboarding.auto_test_key.is_empty());
    assert!(!has(&rt, "onboarding-test-ok"));
    assert_a11y(&rt);
}

#[test]
fn onboarding_review_shows_handshake_row_and_requires_confirm_when_unverified() {
    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 3;
    state.onboarding.preset_id = "opencode".into();
    state.onboarding.label.replace_text("Review Agent");
    state.onboarding.account_key.replace_text("mc_agent_review");
    let original_probe = state.harness_probes.get("opencode").cloned();
    state
        .harness_probes
        .insert("opencode".into(), unverified_opencode_probe());
    let mut rt = runtime(state);
    assert_has(
        &rt,
        &[
            "onboarding-review",
            "review-handshake",
            "onboarding-unready-warning",
        ],
    );
    reveal_in(&mut rt, "onboarding", "onboarding-primary");
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert!(rt.state.onboarding.confirm_unready_harness);
    assert_has(&rt, &["inline-confirm", "inline-confirm-no"]);
    rt.click("inline-confirm-no");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.confirm_unready_harness);
    assert_eq!(rt.state.onboarding.step, 2);

    // Verified probe skips the unready warning and confirmation gate.
    let mut verified_state = without_accounts(overview_state());
    verified_state.locale = crate::i18n::Locale::En;
    verified_state.onboarding.step = 3;
    verified_state.onboarding.preset_id = "opencode".into();
    verified_state.onboarding.label.replace_text("Review Agent");
    verified_state
        .onboarding
        .account_key
        .replace_text("mc_agent_review");
    if let Some(probe) = original_probe {
        verified_state
            .harness_probes
            .insert("opencode".into(), probe);
    }
    let mut rt = runtime(verified_state);
    assert_has(&rt, &["review-handshake"]);
    assert!(!has(&rt, "onboarding-unready-warning"));
    reveal_in(&mut rt, "onboarding", "onboarding-primary");
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.confirm_unready_harness);
    assert_a11y(&rt);
}

#[test]
fn quick_add_step_two_warns_and_confirms_for_unverified_engine() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    state.quick_add_open = true;
    state.onboarding = OnboardingForm::new(
        OnboardingMode::QuickAdd,
        crate::model::default_api_base(),
        "",
        "opencode",
    );
    state.onboarding.step = 2;
    state
        .harness_probes
        .insert("opencode".into(), unverified_opencode_probe());
    state.onboarding.label.replace_text("Quick Agent");
    state.onboarding.account_key.replace_text("mc_agent_quick");
    let mut rt = runtime(state);
    assert_has(&rt, &["quick-add", "onboarding-quick-check"]);
    rt.update(|s, _| crate::actions::onboarding_submit(s));
    rt.frame(0.0);
    assert!(rt.state.onboarding.confirm_unready_harness);
    assert_has(&rt, &["inline-confirm", "inline-confirm-yes"]);
    rt.click("inline-confirm-no");
    rt.frame(0.0);
    assert!(!rt.state.onboarding.confirm_unready_harness);
    assert!(rt.state.quick_add_open);
    assert_has(&rt, &["onboarding-quick-check"]);
    assert_a11y(&rt);
}

#[test]
fn verified_preset_switching_model_triggers_auto_handshake_and_not_green() {
    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 2;
    state.onboarding.preset_id = "opencode".into();
    state.onboarding.selected_model = "other-model".into();
    state.onboarding.test_result = None;
    state.onboarding.tested_key.clear();
    state.onboarding.auto_test_key.clear();
    state.onboarding.testing = false;
    assert!(!crate::actions::selected_onboarding_probe_verified(&state));
    let mut rt = runtime(state);
    rt.update(|s, _| {
        crate::actions::maybe_auto_test_onboarding_harness(s);
    });
    assert_eq!(rt.state.onboarding.auto_test_key, "opencode|other-model");
    assert!(!crate::actions::selected_onboarding_harness_verified(
        &rt.state
    ));
    assert!(!has(&rt, "onboarding-test-ok"));
    let tree = rt.a11y_json();
    assert!(tree.contains("Test connection (verify handshake)"));
    assert_a11y(&rt);
}

#[test]
fn stale_test_result_is_bound_to_preset_and_model_and_smart_select_clears_it() {
    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 2;
    state.onboarding.preset_id = "opencode".into();
    state.onboarding.user_selected_preset = false;
    state.onboarding.selected_model = "model-b".into();
    state.onboarding.test_result = Some(crate::model::HarnessTestResult {
        ok: true,
        ..Default::default()
    });
    state.onboarding.tested_key = "opencode|model-b".into();
    // Keep opencode unverified and make dsh an unverified fallback so smart-select changes preset.
    state.harness_probes.insert(
        "opencode".into(),
        crate::model::HarnessProbeReport {
            brand: "opencode".into(),
            profile_id: "opencode".into(),
            availability: "needs_auth".into(),
            ..Default::default()
        },
    );
    state.harness_probes.insert(
        "dsh".into(),
        crate::model::HarnessProbeReport {
            brand: "dsh".into(),
            profile_id: "dsh".into(),
            availability: "unverified".into(),
            ..Default::default()
        },
    );
    state.harness_probes.remove("claude");
    assert!(crate::actions::selected_onboarding_harness_verified(&state));
    // Manually switching away from the tested key invalidates the old ok result.
    state.onboarding.preset_id = "dsh".into();
    assert!(!crate::actions::selected_onboarding_harness_verified(
        &state
    ));
    state.onboarding.preset_id = "opencode".into();
    // Smart-select changing preset clears model/test state instead of reusing the stale result.
    let mut rt = runtime(state);
    rt.update(|s, _| {
        crate::actions::maybe_smart_select_onboarding(s);
    });
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "dsh");
    assert!(rt.state.onboarding.selected_model.is_empty());
    assert!(rt.state.onboarding.test_result.is_none());
    assert!(rt.state.onboarding.tested_key.is_empty());
    assert_eq!(rt.state.onboarding.auto_test_key, "dsh|");
    assert!(!rt.state.onboarding.confirm_unready_harness);
    assert!(!crate::actions::selected_onboarding_harness_verified(
        &rt.state
    ));
}

#[test]
fn harness_snapshot_generation_and_checked_at_guards_reject_stale_results() {
    let mut state = overview_state();
    let first = crate::actions::next_harness_snapshot_gen(&mut state);
    assert!(crate::actions::harness_snapshot_is_latest(&state, first));
    let second = crate::actions::next_harness_snapshot_gen(&mut state);
    assert!(!crate::actions::harness_snapshot_is_latest(&state, first));
    assert!(crate::actions::harness_snapshot_is_latest(&state, second));

    let newer = crate::model::HarnessTestResult {
        ok: true,
        checked_at: Some("2027-01-02T02:00:00Z".into()),
        ..Default::default()
    };
    let older = crate::model::HarnessTestResult {
        ok: false,
        checked_at: Some("2027-01-02T01:00:00Z".into()),
        ..Default::default()
    };
    let undated = crate::model::HarnessTestResult {
        ok: false,
        ..Default::default()
    };
    assert!(crate::actions::should_store_harness_test_result(
        &state, "opencode", &newer
    ));
    state
        .harness_test_results
        .insert("opencode".into(), newer.clone());
    assert!(!crate::actions::should_store_harness_test_result(
        &state, "opencode", &older
    ));
    assert!(!crate::actions::should_store_harness_test_result(
        &state, "opencode", &undated
    ));
    assert!(crate::actions::should_store_harness_test_result(
        &state,
        "opencode",
        &crate::model::HarnessTestResult {
            checked_at: Some("2027-01-02T03:00:00Z".into()),
            ..Default::default()
        }
    ));
}
