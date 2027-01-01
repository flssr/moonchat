use super::*;
use crate::model::{
    AccountRuntimeStatus, CoordinatorStats, GroupPolicyConfig, HarnessVerification,
};

fn valid_draft() -> OnboardingDraft {
    OnboardingDraft {
        label: "兔子一号".into(),
        account_key: "mc_agent_test".into(),
        api_base: "https://api.example.com".into(),
        ..Default::default()
    }
}

fn state_at(step: usize, draft: OnboardingDraft) -> OnboardingState {
    let mut state = create_onboarding_state(OnboardingMode::Onboarding, draft);
    for _ in 1..step {
        state = reduce_onboarding(&state, OnboardingAction::Next);
    }
    assert_eq!(state.step, step);
    state
}

fn make_account(runtime: AccountRuntimeStatus, has_account_key: bool) -> AccountItem {
    AccountItem {
        id: "acc_1".into(),
        label: "兔子一号".into(),
        api_base: "https://api.example.com".into(),
        preset_id: "opencode".into(),
        enabled: true,
        has_account_key,
        group_policy: GroupPolicyConfig::default(),
        created_at: "2026-12-11T00:00:00.000Z".into(),
        updated_at: "2026-12-11T00:00:00.000Z".into(),
        runtime,
        ..Default::default()
    }
}

fn account_with(runtime: AccountRuntimeStatus) -> AccountItem {
    make_account(runtime, true)
}

#[test]
fn credential_errors_report_first_invalid_field_in_visual_order() {
    let fields = |draft: OnboardingDraft| {
        credential_errors(&draft)
            .into_iter()
            .map(|error| error.field)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        fields(OnboardingDraft::default()),
        vec![CredentialField::Label, CredentialField::AccountKey]
    );
    assert_eq!(
        fields(OnboardingDraft {
            label: "  ".into(),
            ..Default::default()
        }),
        vec![CredentialField::Label, CredentialField::AccountKey]
    );
    assert_eq!(
        fields(OnboardingDraft {
            label: "兔子".into(),
            ..Default::default()
        }),
        vec![CredentialField::AccountKey]
    );
    assert_eq!(
        fields(OnboardingDraft {
            label: "兔子".into(),
            account_key: "mc_agent_x".into(),
            api_base: "ftp://x".into(),
            ..Default::default()
        }),
        vec![CredentialField::ApiBase]
    );
    assert_eq!(
        credential_errors(&OnboardingDraft {
            label: "兔子".into(),
            account_key: "mc_agent_x".into(),
            api_base: String::new(),
            ..Default::default()
        }),
        vec![]
    );
}

#[test]
fn api_base_validation_only_accepts_http_and_treats_blank_as_default() {
    assert!(is_api_base_valid(""));
    assert!(is_api_base_valid("   "));
    assert!(is_api_base_valid("https://api.example.com"));
    assert!(is_api_base_valid("http://127.0.0.1:17890"));
    assert!(!is_api_base_valid("api.example.com"));
    assert!(!is_api_base_valid("ftp://api.example.com"));
    assert!(!is_api_base_valid("https://"));
}

#[test]
fn next_blocks_invalid_step_one_and_stays_there() {
    let state = create_onboarding_state(
        OnboardingMode::Onboarding,
        OnboardingDraft {
            label: String::new(),
            ..Default::default()
        },
    );
    let state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 1);
    assert!(state.touched);
}

#[test]
fn untouched_fields_never_render_errors() {
    let state = create_onboarding_state(OnboardingMode::Onboarding, OnboardingDraft::default());
    assert!(visible_credential_errors(&state).is_empty());
    assert!(visible_credential_errors(&state).is_empty());
}

#[test]
fn only_edited_fields_show_errors_before_continue() {
    let mut state = create_onboarding_state(OnboardingMode::Onboarding, OnboardingDraft::default());
    state = reduce_onboarding(
        &state,
        OnboardingAction::Field {
            field: TextField::Label,
            value: "兔子".into(),
        },
    );
    assert!(visible_credential_errors(&state).is_empty());

    state = reduce_onboarding(
        &state,
        OnboardingAction::Field {
            field: TextField::AccountKey,
            value: "mc".into(),
        },
    );
    state = reduce_onboarding(
        &state,
        OnboardingAction::Field {
            field: TextField::AccountKey,
            value: String::new(),
        },
    );
    assert_eq!(
        visible_credential_errors(&state)
            .into_iter()
            .map(|e| e.field)
            .collect::<Vec<_>>(),
        vec![CredentialField::AccountKey]
    );

    state = reduce_onboarding(
        &state,
        OnboardingAction::Field {
            field: TextField::Label,
            value: "  ".into(),
        },
    );
    assert_eq!(
        visible_credential_errors(&state)
            .into_iter()
            .map(|e| e.field)
            .collect::<Vec<_>>(),
        vec![CredentialField::Label, CredentialField::AccountKey]
    );
}

#[test]
fn continue_reveals_errors_and_advancing_resets_edit_marks() {
    let mut state = create_onboarding_state(
        OnboardingMode::Onboarding,
        OnboardingDraft {
            account_key: "mc_agent_test".into(),
            ..Default::default()
        },
    );
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 1);
    assert!(state.touched);
    assert_eq!(
        visible_credential_errors(&state)
            .into_iter()
            .map(|e| e.field)
            .collect::<Vec<_>>(),
        vec![CredentialField::Label]
    );

    state = reduce_onboarding(
        &state,
        OnboardingAction::Field {
            field: TextField::Label,
            value: "兔子一号".into(),
        },
    );
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 2);
    assert!(state.edited.is_empty());

    state = reduce_onboarding(&state, OnboardingAction::Back);
    assert!(visible_credential_errors(&state).is_empty());
}

#[test]
fn next_and_back_walk_steps_and_stop_at_bounds() {
    let mut state = create_onboarding_state(OnboardingMode::Onboarding, valid_draft());
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 2);
    assert!(!state.touched);
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 3);
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 3);

    state = state_at(3, valid_draft());
    state = reduce_onboarding(&state, OnboardingAction::Back);
    assert_eq!(state.step, 2);
    state = reduce_onboarding(&state, OnboardingAction::Back);
    assert_eq!(state.step, 1);
    state = reduce_onboarding(&state, OnboardingAction::Back);
    assert_eq!(state.step, 1);
}

#[test]
fn back_clears_previous_submit_error() {
    let mut state = reduce_onboarding(&state_at(3, valid_draft()), OnboardingAction::Submit);
    state = reduce_onboarding(
        &state,
        OnboardingAction::SubmitFailed {
            message: "HTTP 500".into(),
        },
    );
    assert_eq!(state.submit_error, "HTTP 500");
    state = reduce_onboarding(&state, OnboardingAction::Back);
    assert_eq!(state.submit_error, "");
}

#[test]
fn submit_is_rejected_before_last_step() {
    let state = reduce_onboarding(
        &create_onboarding_state(OnboardingMode::Onboarding, valid_draft()),
        OnboardingAction::Submit,
    );
    assert!(!state.submitting);
    assert_eq!(state.step, 1);
    assert!(state.touched);
}

#[test]
fn failed_submit_returns_to_review_step_and_allows_retry() {
    let mut state = reduce_onboarding(&state_at(3, valid_draft()), OnboardingAction::Submit);
    assert!(state.submitting);
    state = reduce_onboarding(
        &state,
        OnboardingAction::SubmitFailed {
            message: "账号名称不能为空".into(),
        },
    );
    assert_eq!(state.step, 3);
    assert!(!state.submitting);
    assert_eq!(state.submit_error, "账号名称不能为空");
    state = reduce_onboarding(&state, OnboardingAction::Submit);
    assert!(state.submitting);
    assert_eq!(state.submit_error, "");
}

#[test]
fn quick_add_uses_two_steps_and_submits_from_step_two() {
    assert_eq!(onboarding_step_count(OnboardingMode::QuickAdd), 2);
    assert_eq!(onboarding_step_count(OnboardingMode::Onboarding), 3);
    let mut state = create_onboarding_state(OnboardingMode::QuickAdd, valid_draft());
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 2);
    state = reduce_onboarding(&state, OnboardingAction::Next);
    assert_eq!(state.step, 2);
    state = reduce_onboarding(&state, OnboardingAction::Submit);
    assert!(state.submitting);
}

#[test]
fn preset_action_updates_draft() {
    let state = create_onboarding_state(OnboardingMode::Onboarding, valid_draft());
    let state = reduce_onboarding(
        &state,
        OnboardingAction::Preset {
            preset_id: "antigravity".into(),
        },
    );
    assert_eq!(state.draft.preset_id, "antigravity");
    let state = reduce_onboarding(
        &state,
        OnboardingAction::Preset {
            preset_id: "opencode".into(),
        },
    );
    assert_eq!(state.draft.preset_id, "opencode");
    let state = reduce_onboarding(&state, OnboardingAction::Touch);
    assert!(state.touched);
}

#[test]
fn effective_preset_prefers_current_then_default_then_first() {
    let presets = vec![
        crate::model::PresetItem {
            id: "opencode".into(),
            ..Default::default()
        },
        crate::model::PresetItem {
            id: "antigravity".into(),
            ..Default::default()
        },
    ];
    assert_eq!(
        effective_preset_id(&presets, "antigravity", "opencode").as_deref(),
        Some("antigravity")
    );
    assert_eq!(
        effective_preset_id(&presets, "", "antigravity").as_deref(),
        Some("antigravity")
    );
    assert_eq!(
        effective_preset_id(&presets, "missing", "also-missing").as_deref(),
        Some("opencode")
    );
}

fn ready_probe() -> HarnessProbeReport {
    HarnessProbeReport {
        brand: "opencode".into(),
        profile_id: "opencode".into(),
        availability: "ready".into(),
        verification: Some(HarnessVerification {
            status: "passed".into(),
            checked_at: "2027-01-02T00:00:00Z".into(),
            verified_at: Some("2027-01-02T00:00:00Z".into()),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[test]
fn checklist_marks_missing_key_as_failed() {
    let account = make_account(AccountRuntimeStatus::default(), false);
    let items = derive_activation_checklist(&account, 0, None, None);
    assert_eq!(items[0].id, ActivationItemId::Key);
    assert_eq!(items[0].state, ActivationState::Failed);
}

#[test]
fn checklist_harness_follows_probe_and_harness_error() {
    let account = account_with(AccountRuntimeStatus::default());
    assert_eq!(
        derive_activation_checklist(&account, 0, None, None)[1].state,
        ActivationState::Pending
    );
    assert_eq!(
        derive_activation_checklist(&account, 0, None, Some(&ready_probe()))[1].state,
        ActivationState::Done
    );
    let unready = HarnessProbeReport {
        brand: "dsh".into(),
        profile_id: "dsh".into(),
        availability: "not_installed".into(),
        ..Default::default()
    };
    let items = derive_activation_checklist(&account, 0, None, Some(&unready));
    assert_eq!(items[1].id, ActivationItemId::Harness);
    assert_eq!(items[1].state, ActivationState::Failed);
    assert_eq!(
        items[1].harness_availability.as_deref(),
        Some("not_installed")
    );
    for availability in ["unverified", "needs_auth", "outdated", "failed"] {
        let report = HarnessProbeReport {
            brand: "opencode".into(),
            profile_id: "opencode".into(),
            availability: availability.into(),
            ..Default::default()
        };
        assert_eq!(
            derive_activation_checklist(&account, 0, None, Some(&report))[1].state,
            ActivationState::Failed,
            "availability {availability} must not mark the harness done"
        );
    }
    // Legacy daemon reporting static ready without verification stays non-green.
    let legacy_ready = HarnessProbeReport {
        brand: "opencode".into(),
        profile_id: "opencode".into(),
        availability: "ready".into(),
        ..Default::default()
    };
    assert_eq!(
        derive_activation_checklist(&account, 0, None, Some(&legacy_ready))[1].state,
        ActivationState::Failed
    );
    // Historical replies or outbound counters never turn an unverified or failed
    // probe into a verified harness row.
    let replied = account_with(AccountRuntimeStatus {
        first_reply_at: Some("2027-01-02T00:00:00Z".into()),
        stats: Some(CoordinatorStats {
            outbound_sent: 1,
            reply_outbound_sent: 1,
            ..Default::default()
        }),
        ..Default::default()
    });
    for availability in [
        "unverified",
        "needs_auth",
        "not_installed",
        "outdated",
        "failed",
        "error",
    ] {
        let probe = HarnessProbeReport {
            brand: "opencode".into(),
            profile_id: "opencode".into(),
            availability: availability.into(),
            ..Default::default()
        };
        assert_eq!(
            derive_activation_checklist(&replied, 1, None, Some(&probe))[1].state,
            ActivationState::Failed,
            "historical reply must not mark {availability} verified"
        );
    }
    assert_eq!(
        derive_activation_checklist(&replied, 1, None, None)[1].state,
        ActivationState::Pending,
        "missing probe falls back to pending even with historical replies"
    );
}

#[test]
fn checklist_connection_follows_sync_state_and_errors() {
    for sync_state in ["READY", "SYNCING", "LIVE"] {
        let account = account_with(AccountRuntimeStatus {
            sync_state: sync_state.into(),
            ..Default::default()
        });
        let items = derive_activation_checklist(&account, 0, None, Some(&ready_probe()));
        assert_eq!(items[2].id, ActivationItemId::Connection);
        assert_eq!(items[2].state, ActivationState::Done);
    }

    let connecting = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            sync_state: "CONNECTING".into(),
            running: true,
            ..Default::default()
        }),
        0,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(connecting[2].state, ActivationState::Pending);

    let failed = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            sync_state: "DISCONNECTED".into(),
            last_error: Some("HTTP 401 invalid account_key".into()),
            human_error: Some(HumanError {
                category: "auth".into(),
                title: "鉴权失败".into(),
                suggestion: "重新粘贴 account_key".into(),
                raw: "HTTP 401 invalid account_key".into(),
                ..Default::default()
            }),
            ..Default::default()
        }),
        0,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(failed[2].state, ActivationState::Failed);
    assert_eq!(failed[2].error_title.as_deref(), Some("鉴权失败"));
    assert_eq!(
        failed[2].error_raw.as_deref(),
        Some("HTTP 401 invalid account_key")
    );

    let legacy = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            last_error: Some("connect ECONNREFUSED\nstack line".into()),
            ..Default::default()
        }),
        0,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(legacy[2].state, ActivationState::Failed);
    assert_eq!(
        legacy[2].error_title.as_deref(),
        Some("connect ECONNREFUSED")
    );
}

#[test]
fn create_time_start_error_fails_until_connected() {
    let account = account_with(AccountRuntimeStatus::default());
    let fallback = HumanError {
        title: "无法连接 MondChat".into(),
        raw: "fetch failed".into(),
        ..Default::default()
    };
    let with_error =
        derive_activation_checklist(&account, 0, Some(&fallback), Some(&ready_probe()));
    assert_eq!(with_error[2].state, ActivationState::Failed);
    assert_eq!(
        with_error[2].error_title.as_deref(),
        Some("无法连接 MondChat")
    );

    let connected = account_with(AccountRuntimeStatus {
        sync_state: "READY".into(),
        ..Default::default()
    });
    let stale = HumanError {
        title: "stale".into(),
        ..Default::default()
    };
    assert_eq!(
        derive_activation_checklist(&connected, 0, Some(&stale), Some(&ready_probe()))[2].state,
        ActivationState::Done
    );
}

#[test]
fn checklist_message_row_requires_outbound_reply_to_complete() {
    let account = account_with(AccountRuntimeStatus::default());
    assert_eq!(
        derive_activation_checklist(&account, 0, None, Some(&ready_probe()))[3].state,
        ActivationState::Pending
    );
    // Conversations or inbound-only messages do not mark first-chat activation done.
    assert_eq!(
        derive_activation_checklist(&account, 2, None, Some(&ready_probe()))[3].state,
        ActivationState::Pending
    );

    let inbound_only = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_received: 1,
                turns_executed: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(inbound_only[3].state, ActivationState::Pending);
    assert_eq!(inbound_only[3].inbound_count, Some(1));
    assert_eq!(inbound_only[3].outbound_count, Some(0));

    let inbound_failed = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_received: 1,
                turns_failed: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(inbound_failed[3].state, ActivationState::Failed);

    let replied = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_received: 1,
                outbound_sent: 1,
                reply_outbound_sent: 1,
                turns_executed: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(replied[3].state, ActivationState::Done);
    assert_eq!(replied[3].message_count, Some(2));

    // Proactive outbound sends do not count as a first real reply.
    let proactive_only = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                outbound_sent: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(proactive_only[3].state, ActivationState::Pending);
}

#[test]
fn activation_complete_requires_every_row_done() {
    let replied = account_with(AccountRuntimeStatus {
        sync_state: "LIVE".into(),
        stats: Some(CoordinatorStats {
            inbound_received: 1,
            reply_outbound_sent: 1,
            ..Default::default()
        }),
        ..Default::default()
    });
    assert!(activation_complete(&derive_activation_checklist(
        &replied,
        1,
        None,
        Some(&ready_probe())
    )));
    let no_reply = account_with(AccountRuntimeStatus {
        sync_state: "LIVE".into(),
        stats: Some(CoordinatorStats {
            inbound_received: 1,
            outbound_sent: 0,
            ..Default::default()
        }),
        ..Default::default()
    });
    assert!(!activation_complete(&derive_activation_checklist(
        &no_reply,
        1,
        None,
        Some(&ready_probe())
    )));
    assert!(!activation_complete(&[]));
}

#[test]
fn checklist_dismissal_is_stored_per_account() {
    assert_eq!(
        checklist_storage_key("acc_1"),
        "jadekaninchen.checklistDismissed.acc_1"
    );
    assert_ne!(
        checklist_storage_key("acc_1"),
        checklist_storage_key("acc_2")
    );
}
