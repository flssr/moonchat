use super::*;
use crate::model::{
    AccountRuntimeStatus, CoordinatorStats, GroupPolicyConfig, HarnessVerification, HumanError,
};

fn account_with(runtime: AccountRuntimeStatus) -> AccountItem {
    AccountItem {
        id: "acc_1".into(),
        label: "兔子一号".into(),
        api_base: "https://api.example.com".into(),
        preset_id: "opencode".into(),
        enabled: true,
        has_account_key: true,
        group_policy: GroupPolicyConfig::default(),
        created_at: "2026-12-11T00:00:00.000Z".into(),
        updated_at: "2026-12-11T00:00:00.000Z".into(),
        runtime,
        ..Default::default()
    }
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
fn account_key_format_requires_mc_agent_prefix_without_whitespace() {
    assert!(is_account_key_format_valid("mc_agent_test"));
    assert!(is_account_key_format_valid("  mc_agent_x  "));
    assert!(!is_account_key_format_valid("mc_agent_"));
    assert!(!is_account_key_format_valid("abc"));
    assert!(!is_account_key_format_valid("mc_agent_ has space"));
    let errors = credential_errors(&OnboardingDraft {
        label: "兔子".into(),
        account_key: "abc".into(),
        api_base: String::new(),
        ..Default::default()
    });
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].field, CredentialField::AccountKey);
    assert_eq!(errors[0].message_key, "onboardingErrKeyFormat");
}

#[test]
fn first_reply_stage_tracks_accepted_inbound_processing_silence_and_persistence() {
    fn stage_for(runtime: AccountRuntimeStatus) -> FirstReplyStage {
        let account = account_with(runtime);
        derive_first_reply_stage(&account, None, Some(&ready_probe()))
    }

    // Messages filtered before the reply queue must not look like processing.
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_received: 5,
                inbound_accepted: 0,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Waiting
    );
    // Existing inbound-only rows remain pending (received, not replied).
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                turns_executed: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Received
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                pending_inbound: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Received
    );
    // Active in-flight/pending work takes precedence over an earlier silent turn.
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 2,
                turns_executed: 1,
                turns_silent: 1,
                turns_in_flight: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Processing
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 2,
                turns_executed: 1,
                turns_silent: 1,
                pending_inbound: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Received
    );
    // Proactive outbound sends never look like a first reply.
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                outbound_sent: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Waiting
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                reply_outbound_sent: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Replied
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                turns_in_flight: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Processing
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                turns_failed: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Failed
    );
    assert_eq!(
        stage_for(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                turns_executed: 1,
                turns_silent: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        FirstReplyStage::Silent
    );
    let silent_account = account_with(AccountRuntimeStatus {
        stats: Some(CoordinatorStats {
            inbound_accepted: 1,
            turns_executed: 1,
            turns_silent: 1,
            ..Default::default()
        }),
        ..Default::default()
    });
    let silent_items = derive_activation_checklist(&silent_account, 1, None, Some(&ready_probe()));
    assert_eq!(silent_items[3].state, ActivationState::Failed);

    let processing_items = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_accepted: 1,
                turns_in_flight: 1,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(processing_items[3].state, ActivationState::Pending);

    let filtered_items = derive_activation_checklist(
        &account_with(AccountRuntimeStatus {
            stats: Some(CoordinatorStats {
                inbound_received: 5,
                inbound_accepted: 0,
                ..Default::default()
            }),
            ..Default::default()
        }),
        1,
        None,
        Some(&ready_probe()),
    );
    assert_eq!(filtered_items[3].state, ActivationState::Pending);
    assert_eq!(
        derive_first_reply_stage(
            &account_with(AccountRuntimeStatus {
                stats: Some(CoordinatorStats {
                    inbound_received: 5,
                    inbound_accepted: 0,
                    ..Default::default()
                }),
                ..Default::default()
            }),
            None,
            Some(&ready_probe())
        ),
        FirstReplyStage::Waiting
    );

    // Persisted first reply keeps the row done after a restart resets live stats.
    let restarted = account_with(AccountRuntimeStatus {
        sync_state: "DISCONNECTED".into(),
        first_reply_at: Some("2027-01-02T01:00:00Z".into()),
        ..Default::default()
    });
    assert_eq!(
        derive_first_reply_stage(&restarted, None, Some(&ready_probe())),
        FirstReplyStage::Replied
    );
    let restarted_items = derive_activation_checklist(&restarted, 0, None, Some(&ready_probe()));
    assert_eq!(restarted_items[3].state, ActivationState::Done);

    // Failed handshake probe with no inbound yet stays waiting instead of blaming a first reply.
    let failed_probe = HarnessProbeReport {
        brand: "opencode".into(),
        profile_id: "opencode".into(),
        availability: "failed".into(),
        verification: Some(HarnessVerification {
            status: "failed".into(),
            checked_at: "2027-01-02T00:00:00Z".into(),
            error: Some(HumanError {
                category: "harness".into(),
                code: Some("harness_auth_required".into()),
                brand: Some("opencode".into()),
                title: "Auth failed".into(),
                suggestion: "Log in".into(),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    };
    let zero_inbound = account_with(AccountRuntimeStatus::default());
    assert_eq!(
        derive_first_reply_stage(&zero_inbound, None, Some(&failed_probe)),
        FirstReplyStage::Waiting
    );
    let failed_items = derive_activation_checklist(&zero_inbound, 0, None, Some(&failed_probe));
    assert_eq!(failed_items[1].state, ActivationState::Failed);
    assert_eq!(failed_items[3].state, ActivationState::Pending);
    let after_inbound = account_with(AccountRuntimeStatus {
        stats: Some(CoordinatorStats {
            inbound_accepted: 1,
            ..Default::default()
        }),
        ..Default::default()
    });
    assert_eq!(
        derive_first_reply_stage(&after_inbound, None, Some(&failed_probe)),
        FirstReplyStage::Failed
    );
}
