//! Headless interaction and a11y coverage for the Harness brand workbench,
//! overview health chip, account hot-swap warning, and remediation diagnostics.

use super::*;
use crate::model::{HarnessRemediation, HumanError};

#[test]
fn harness_workbench_switches_brands_and_guards_unsaved_edits() {
    let mut state = scene_state("presets");
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "presets-view",
            "harness-probe-all",
            "harness-new-custom",
            "harness-sidebar",
            "harness-item-opencode",
            "harness-item-dsh",
            "harness-item-codex",
            "harness-item-claude",
            "harness-item-antigravity",
            "harness-detail-pane",
            "harness-env-card",
            "harness-model-card",
            "harness-effort-control",
            "harness-brand-options-card",
            "opencode-chip-OPENAI_API_KEY",
            "harness-advanced-toggle",
        ],
    );

    // Switch to DSH and verify brand-specific options.
    rt.click("harness-item-dsh");
    rt.frame(0.0);
    assert_eq!(rt.state.selected_harness_id, "dsh");
    assert_has(
        &rt,
        &[
            "harness-dsh-profile",
            "harness-dsh-home",
            "dsh-login-cmd",
            "harness-set-default",
        ],
    );
    assert_a11y(&rt);

    // Switch to Codex and verify native codex app-server note and remediation.
    rt.click("harness-item-codex");
    rt.frame(0.0);
    assert_eq!(rt.state.selected_harness_id, "codex");
    assert_has(
        &rt,
        &[
            "codex-native-note",
            "harness-codex-home",
            "codex-login-cmd",
            "harness-probe-remediation",
        ],
    );

    // Switch to Claude.
    rt.click("harness-item-claude");
    rt.frame(0.0);
    assert_has(&rt, &["claude-login-cmd", "claude-isolation-note"]);
    assert_a11y(&rt);

    // Switch to Antigravity.
    rt.click("harness-item-antigravity");
    rt.frame(0.0);
    assert_has(&rt, &["agy-login-cmd", "agy-autoupdate-note"]);

    // Edit model to trigger dirty state and verify leave-confirm-modal guards switching.
    rt.update(|s, _| s.harness_form.model.replace_text("gemini-2.5-pro"));
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "harness-save-bar",
            "harness-save-btn",
            "harness-discard-btn",
        ],
    );
    rt.click("harness-item-opencode");
    rt.frame(0.0);
    assert_has(&rt, &["leave-confirm-modal"]);
    assert_a11y(&rt);
    rt.click("leave-confirm-discard");
    rt.frame(0.0);
    assert_eq!(rt.state.selected_harness_id, "opencode");
    assert!(!has(&rt, "leave-confirm-modal"));

    // Create custom profile auto-expands advanced parameters.
    rt.click("harness-new-custom");
    rt.frame(0.0);
    assert_eq!(rt.state.harness_form.mode, HarnessFormMode::NewCustom);
    assert!(rt.state.harness_form.advanced_open);
    assert_has(
        &rt,
        &[
            "harness-identity-card",
            "harness-id-input",
            "harness-advanced-body",
            "harness-command-override",
        ],
    );
    assert_a11y(&rt);
}

#[test]
fn overview_harness_chip_and_account_detail_hotswap_warning() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    let mut rt = runtime(state);
    assert_has(&rt, &["overview-chip-harness"]);
    assert!(!has(&rt, "overview-chip-mode"));

    // Clicking the overview harness health chip opens the workbench on that profile.
    rt.click("overview-chip-harness");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Presets);
    assert_eq!(rt.state.selected_harness_id, "opencode");

    // In account detail, switching preset on a running account reveals the hot-swap hint.
    let mut detail_state = overview_state();
    detail_state.locale = crate::i18n::Locale::En;
    detail_state.overview_sub_view = OverviewSubView::Detail;
    let mut rt = runtime(detail_state);
    assert_has(&rt, &["detail-preset-select", "detail-configure-harness"]);
    assert!(!has(&rt, "detail-hotswap-hint"));
    rt.click("detail-preset-select");
    rt.frame(0.0);
    rt.click("detail-preset-select-option-dsh");
    rt.frame(0.0);
    assert_eq!(rt.state.detail.preset_id, "dsh");
    assert_has(&rt, &["detail-hotswap-hint"]);
    assert_a11y(&rt);
}

#[test]
fn harness_human_error_surfaces_remediation_in_connection_and_checklist() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    state.connection_open = true;
    if let Some(status) = &mut state.status {
        status.accounts[0].preset_id = "codex".into();
        status.accounts[0].runtime.sync_state = "DISCONNECTED".into();
        status.accounts[0].runtime.human_error = Some(HumanError {
            category: "harness".into(),
            code: Some("harness_auth_required".into()),
            brand: Some("codex".into()),
            title: "Codex is not signed in".into(),
            suggestion: "Run codex login".into(),
            remediation: Some(HarnessRemediation {
                summary_key: "harness.codex.needs_auth".into(),
                install_command: Some("npm install -g @openai/codex".into()),
                login_command: Some("codex login".into()),
                docs_url: None,
            }),
            raw: "Not signed in".into(),
        });
    }
    let mut rt = runtime(state);
    assert_has(
        &rt,
        &[
            "connection-error-box",
            "connection-error-remediation",
            "connection-error-copy-cmd",
            "connection-error-open-harness",
            "checklist-error-remediation",
        ],
    );
    assert_a11y(&rt);

    rt.click("connection-error-open-harness");
    rt.frame(0.0);
    assert!(!rt.state.connection_open);
    assert_eq!(rt.state.view, ViewKey::Presets);
    assert_eq!(rt.state.selected_harness_id, "codex");
}

#[test]
fn onboarding_probe_skeleton_renders_while_scanning() {
    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 2;
    state.harness_probes.clear();
    state.harness_probing = true;
    let rt = runtime(state);
    assert_has(
        &rt,
        &["onboarding-probe-skeleton", "onboarding-harness-rescan"],
    );
    assert_a11y(&rt);
}

#[test]
fn onboarding_manual_brand_click_is_not_overwritten_by_late_probe_snapshot() {
    use crate::model::{HarnessProbeReport, HarnessesSnapshot};
    use std::collections::BTreeMap;

    let mut state = without_accounts(overview_state());
    state.locale = crate::i18n::Locale::En;
    state.onboarding.step = 2;
    state.onboarding.preset_id = "opencode".into();
    state.onboarding.user_selected_preset = false;
    let profiles = state.presets.clone();
    let brands = state.harness_brands.clone();

    let mut rt = runtime(state);
    rt.click("onboarding-preset-option-codex");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "codex");
    assert!(rt.state.onboarding.user_selected_preset);

    // Simulate an async probe snapshot arriving after the user clicked Codex, where DSH is ready.
    let mut probes = BTreeMap::new();
    probes.insert(
        "dsh".into(),
        HarnessProbeReport {
            brand: "dsh".into(),
            profile_id: "dsh".into(),
            availability: "ready".into(),
            ..HarnessProbeReport::default()
        },
    );
    probes.insert(
        "codex".into(),
        HarnessProbeReport {
            brand: "codex".into(),
            profile_id: "codex".into(),
            availability: "needs_auth".into(),
            ..HarnessProbeReport::default()
        },
    );
    let snapshot = HarnessesSnapshot {
        brands,
        profiles,
        probes,
    };
    rt.update(move |s, _| {
        crate::actions::apply_harnesses_snapshot(s, snapshot.clone());
    });
    rt.frame(0.0);

    assert_eq!(
        rt.state.onboarding.preset_id, "codex",
        "late probe snapshot must not override user's manual brand selection"
    );
    assert_a11y(&rt);
}

#[test]
fn cold_start_shows_neutral_spinner_and_banner_routes_harness_errors() {
    // Cold start with DaemonPhase::Starting and no api_error must not flash red unavailable view.
    let mut starting = State::new();
    starting.locale = crate::i18n::Locale::Zh;
    starting.daemon_phase = DaemonPhase::Starting;
    starting.status = None;
    starting.api_error = None;
    let rt = runtime(starting);
    assert_has(&rt, &["overview-starting", "starting-spinner"]);
    assert!(!has(&rt, "overview-unavailable"));
    assert_a11y(&rt);

    // Top error banner replaces retry CTA with engine workbench CTA on harness errors.
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::Zh;
    if let Some(status) = &mut state.status {
        status.accounts[0].preset_id = "dsh".into();
        status.accounts[0].runtime.human_error = Some(HumanError {
            category: "harness".into(),
            code: Some("harness_not_installed".into()),
            brand: Some("dsh".into()),
            title: "DSH CLI not found".into(),
            suggestion: "Install DSH".into(),
            remediation: None,
            raw: "ENOENT".into(),
        });
    }
    state.harness_probes.insert(
        "dsh".into(),
        crate::model::HarnessProbeReport {
            brand: "dsh".into(),
            profile_id: "dsh".into(),
            availability: "not_installed".into(),
            ..Default::default()
        },
    );
    let mut rt = runtime(state);
    assert_has(&rt, &["error-banner", "error-banner-harness"]);
    assert!(!has(&rt, "error-banner-retry"));
    rt.click("error-banner-harness");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Presets);
    assert_eq!(rt.state.selected_harness_id, "dsh");
    // Uninstalled brand without installCommand still renders remediation with docs + recheck.
    assert_has(
        &rt,
        &[
            "harness-probe-remediation",
            "harness-probe-docs",
            "harness-probe-recheck",
        ],
    );
    assert_a11y(&rt);
}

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
fn live_unverified_engine_shows_warnings_everywhere_and_never_all_green() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    state
        .harness_probes
        .insert("opencode".into(), unverified_opencode_probe());
    if let Some(status) = &mut state.status {
        let runtime = &mut status.accounts[0].runtime;
        runtime.first_reply_at = None;
        runtime.stats = Some(crate::model::CoordinatorStats {
            inbound_received: 3,
            inbound_accepted: 1,
            turns_executed: 1,
            ..Default::default()
        });
    }
    let mut rt = runtime(state);
    assert_a11y(&rt);
    assert_has(
        &rt,
        &[
            "topbar-engine-warning",
            "overview-engine-warning",
            "overview-engine-test",
            "overview-engine-open-harness",
            "overview-connection-engine-badge",
            "overview-connection-engine-warning",
            "checklist-row-harness",
            "checklist-harness-test",
            "checklist-open-harness",
        ],
    );
    assert!(!has(&rt, "checklist-dismiss"));
    let tree = rt.a11y_json();
    assert!(tree.contains("handshake not verified") || tree.contains("Handshake not verified"));

    rt.update(|s, _| s.connection_open = true);
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "connection-engine-warning",
            "connection-engine-test",
            "connection-engine-open-harness",
            "connection-engine-badge",
        ],
    );
    assert_a11y(&rt);
}

#[test]
fn failed_probe_surfaces_persisted_remediation_on_overview_and_workbench() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    state.harness_probes.insert(
        "opencode".into(),
        crate::model::HarnessProbeReport {
            brand: "opencode".into(),
            profile_id: "opencode".into(),
            availability: "failed".into(),
            resolved_command: Some("opencode".into()),
            command_source: "path".into(),
            version: Some("2.0.21".into()),
            auth_status: "authenticated".into(),
            verification: Some(crate::model::HarnessVerification {
                status: "failed".into(),
                checked_at: "2026-12-30T10:00:00Z".into(),
                error: Some(HumanError {
                    category: "harness".into(),
                    code: Some("harness_auth_required".into()),
                    brand: Some("opencode".into()),
                    title: "Auth failed".into(),
                    suggestion: "Sign in".into(),
                    remediation: Some(HarnessRemediation {
                        summary_key: "harness.opencode.needs_auth".into(),
                        install_command: None,
                        login_command: Some("opencode auth login".into()),
                        docs_url: Some("https://opencode.ai/docs".into()),
                    }),
                    raw: "401".into(),
                }),
                ..Default::default()
            }),
            checked_at: "2026-12-30T10:00:00Z".into(),
            ..Default::default()
        },
    );
    if let Some(status) = &mut state.status {
        status.accounts[0].runtime.first_reply_at = None;
        status.accounts[0].runtime.stats = None;
    }
    let mut rt = runtime(state);
    assert_has(
        &rt,
        &[
            "overview-engine-warning",
            "overview-engine-remediation",
            "overview-engine-copy-cmd",
            "overview-engine-open-harness",
            "checklist-error-remediation",
            "checklist-harness-test",
        ],
    );
    assert_a11y(&rt);

    // Simulate reopening the workbench after restart: in-memory test result is gone,
    // persisted verification failure must still render with remediation.
    rt.update(|s, _| {
        s.harness_test_results.clear();
        s.view = ViewKey::Presets;
        s.selected_harness_id = "opencode".into();
        if let Some(first) = s.presets.first().cloned() {
            s.harness_form.load_profile(&first);
        }
    });
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "harness-verification-failed",
            "harness-verification-remediation",
            "harness-verification-copy-cmd",
            "harness-test-btn",
        ],
    );
    assert_a11y(&rt);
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
    let mut state = without_accounts(overview_state());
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
    assert_a11y(&rt);
}

#[test]
fn checklist_message_shows_first_reply_stages_and_failure_actions() {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    if let Some(status) = &mut state.status {
        let runtime = &mut status.accounts[0].runtime;
        runtime.first_reply_at = None;
        runtime.stats = Some(crate::model::CoordinatorStats {
            inbound_received: 1,
            inbound_accepted: 1,
            turns_in_flight: 1,
            ..Default::default()
        });
    }
    let mut rt = runtime(state);
    let processing_tree = rt.a11y_json();
    assert!(processing_tree.contains("processing"));
    rt.click("checklist-row-message");
    rt.frame(0.0);
    assert_has(&rt, &["checklist-detail-message"]);

    rt.update(|s, _| {
        if let Some(status) = &mut s.status {
            status.accounts[0].runtime.stats = Some(crate::model::CoordinatorStats {
                inbound_received: 1,
                inbound_accepted: 1,
                turns_executed: 1,
                turns_silent: 1,
                ..Default::default()
            });
        }
    });
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "checklist-detail-message",
            "checklist-message-actions",
            "checklist-message-test",
            "checklist-message-open-harness",
            "checklist-message-logs",
        ],
    );
    let silent_tree = rt.a11y_json();
    assert!(silent_tree.contains("silence marker"));

    rt.update(|s, _| {
        if let Some(status) = &mut s.status {
            let runtime = &mut status.accounts[0].runtime;
            runtime.stats = Some(crate::model::CoordinatorStats {
                inbound_received: 1,
                inbound_accepted: 1,
                turns_executed: 1,
                turns_failed: 1,
                ..Default::default()
            });
            runtime.last_error_source = Some("turn".into());
            runtime.human_error = Some(HumanError {
                category: "harness".into(),
                code: Some("harness_auth_required".into()),
                brand: Some("opencode".into()),
                title: "Engine auth failed".into(),
                suggestion: "Sign in again".into(),
                remediation: Some(HarnessRemediation {
                    summary_key: "harness.opencode.needs_auth".into(),
                    install_command: None,
                    login_command: Some("opencode auth login".into()),
                    docs_url: None,
                }),
                raw: "401 unauthorized".into(),
            });
        }
    });
    rt.frame(0.0);
    assert_has(
        &rt,
        &[
            "checklist-message-error",
            "checklist-message-remediation",
            "checklist-message-copy-cmd",
            "checklist-message-test",
        ],
    );
    assert_a11y(&rt);
}

#[test]
fn persona_detail_activate_and_template_confirm_and_settings_discard_autolaunch() {
    // Persona detail shows set-current button for non-active persona and confirms template overwrite.
    let mut state = scene_state("persona");
    state.locale = crate::i18n::Locale::Zh;
    if let Some(resp) = &mut state.personas {
        resp.current = "default".into();
        resp.personas.push(crate::model::PersonaItem {
            id: "alt".into(),
            name: "Alt".into(),
            content: "name: Alt\nExisting custom body".into(),
            cover_rev: None,
        });
    }
    crate::actions::open_persona_card(&mut state, "alt");
    let mut rt = runtime(state);
    assert_has(&rt, &["persona-detail-activate", "persona-template"]);
    reveal_in(&mut rt, "persona", "persona-template");
    rt.click("persona-template");
    rt.frame(0.0);
    assert!(rt.state.persona_form.confirming_template);
    assert_has(&rt, &["inline-confirm", "inline-confirm-yes"]);
    assert_a11y(&rt);

    // Discarding unsaved general settings into Desktop tab refreshes auto_launch_supported.
    let mut s = overview_state();
    s.view = ViewKey::Settings;
    s.settings.tab = SettingsTab::General;
    s.settings.auto_launch_supported = false;
    s.settings.timezone.replace_text("Asia/Tokyo");
    crate::actions::request_settings_tab(&mut s, SettingsTab::Desktop);
    assert!(matches!(
        s.pending_nav,
        Some(PendingNav::SettingsTab(SettingsTab::Desktop))
    ));
    crate::actions::resolve_pending(&mut s, true);
    assert_eq!(s.settings.tab, SettingsTab::Desktop);
    assert_eq!(
        s.settings.auto_launch_supported,
        crate::shell::is_auto_launch_supported()
    );
}
