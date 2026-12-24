//! Unit tests for account detail drafts, dirty tracking, validation and patches.

use super::*;
use crate::model::AccountRuntimeStatus;

fn proactive_config() -> ProactiveConfig {
    ProactiveConfig {
        enabled: true,
        quiet_hours: "23:00-08:00".into(),
        idle_minutes: 120,
        allow_group_silence: false,
        allow_group_proactive: false,
        max_per_hour_per_conv: 1,
        max_per_day_per_conv: 3,
        account_max_per_hour: 6,
        max_unanswered_streak: 2,
        max_silent_streak: 3,
        utc_offset_hours: 8.0,
    }
}

fn account() -> AccountItem {
    AccountItem {
        id: "acc-1".into(),
        label: "兔子一号".into(),
        api_base: "https://api.mondchat.com".into(),
        preset_id: "opencode-acp".into(),
        enabled: true,
        persona: Some("default".into()),
        group_policy: GroupPolicyConfig {
            require_mention_or_reply: true,
            allowed_room_ids: vec!["1".into(), "3".into()],
            ignore_sender_ids: vec!["100000010".into()],
            max_consecutive_auto_replies: 3,
            cooldown_ms: 300_000,
        },
        created_at: "2026-12-01T00:00:00.000Z".into(),
        updated_at: "2026-12-01T00:00:00.000Z".into(),
        has_account_key: true,
        has_llm_api_key: false,
        runtime: AccountRuntimeStatus {
            id: "acc-1".into(),
            label: "兔子一号".into(),
            preset_id: "opencode-acp".into(),
            running: true,
            sync_state: "LIVE".into(),
            platform_account_id: Some("100000001".into()),
            display_name: Some("兔子一号".into()),
            ..Default::default()
        },
        ..Default::default()
    }
}

#[test]
fn draft_mirrored_from_account_is_clean() {
    let drafts = drafts_from_account(&account(), Some(&proactive_config()));
    let dirty = account_detail_dirty(&drafts, &account(), Some(&proactive_config()));
    assert_eq!(dirty, DetailDirty::default());
    assert!(build_account_patch(&drafts, &account()).is_empty());
    assert!(build_proactive_patch(&drafts, Some(&proactive_config())).is_none());
    assert!(account_detail_errors(&drafts, Some(&proactive_config())).is_empty());
}

#[test]
fn editing_one_section_marks_only_that_section_and_aggregates() {
    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.base.label = "兔子二号".into();
    let dirty = account_detail_dirty(&drafts, &account(), Some(&proactive_config()));
    assert!(dirty.base);
    assert!(!dirty.policy);
    assert!(!dirty.proactive);
    assert!(dirty.any);
    let patch = build_account_patch(&drafts, &account());
    assert_eq!(patch.label.as_deref(), Some("兔子二号"));
    assert_eq!(patch.preset_id.as_deref(), Some("opencode-acp"));
    assert_eq!(patch.api_base.as_deref(), Some("https://api.mondchat.com"));

    drafts.policy.require_mention = false;
    drafts.proactive.idle_minutes = 30;
    let dirty = account_detail_dirty(&drafts, &account(), Some(&proactive_config()));
    assert!(dirty.policy);
    assert!(dirty.proactive);
    assert!(dirty.any);
}

#[test]
fn opening_replace_field_without_value_is_not_dirty_and_never_submits() {
    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.account_key = begin_secret_replace();
    drafts.llm_api_key = begin_secret_replace();
    assert!(!is_secret_replace_dirty(&drafts.account_key));
    assert!(!account_detail_dirty(&drafts, &account(), Some(&proactive_config())).credentials);
    let patch = build_account_patch(&drafts, &account());
    assert!(patch.account_key.is_none());
    assert!(patch.llm_api_key.is_none());
    let json = serde_json::to_value(&patch).unwrap();
    assert!(json.get("accountKey").is_none());

    drafts.account_key = update_secret_value(&drafts.account_key, "  new-key  ");
    assert!(is_secret_replace_dirty(&drafts.account_key));
    assert!(account_detail_dirty(&drafts, &account(), Some(&proactive_config())).credentials);
    let patch = build_account_patch(&drafts, &account());
    assert_eq!(patch.account_key.as_deref(), Some("new-key"));
    assert!(patch.label.is_none());
    assert!(patch.group_policy.is_none());

    drafts.account_key = cancel_secret_replace();
    assert!(build_account_patch(&drafts, &account()).is_empty());
}

#[test]
fn invalid_group_numbers_are_rejected_not_silently_accepted() {
    let parsed = parse_group_numbers_strict("G1, abc, 3");
    assert_eq!(parsed.numbers, vec!["1", "3"]);
    assert_eq!(parsed.invalid, vec!["abc"]);

    let senders = parse_sender_ids("100000010, bot-x");
    assert_eq!(senders.numbers, vec!["100000010"]);
    assert_eq!(senders.invalid, vec!["bot-x"]);

    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.policy.whitelist_text = "G1, abc".into();
    let errors = account_detail_errors(&drafts, Some(&proactive_config()));
    assert!(errors
        .iter()
        .any(|entry| entry.field == DetailField::Whitelist));
    assert!(is_policy_dirty(&drafts.policy, &account()));
    let patch = build_account_patch(&drafts, &account());
    assert_eq!(
        patch.group_policy.unwrap().allowed_room_ids,
        vec!["1".to_string()]
    );
}

#[test]
fn group_order_and_g_prefix_do_not_count_as_edits() {
    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.policy.whitelist_text = "3, G1".into();
    drafts.policy.ignore_senders_text = "100000010".into();
    assert!(!is_policy_dirty(&drafts.policy, &account()));
}

#[test]
fn proactive_is_not_compared_before_config_loads() {
    let mut drafts = drafts_from_account(&account(), None);
    assert!(!account_detail_dirty(&drafts, &account(), None).proactive);
    assert!(build_proactive_patch(&drafts, None).is_none());
    assert!(is_default_proactive_draft(&drafts.proactive));
    drafts.proactive.idle_minutes = 30;
    assert!(!is_default_proactive_draft(&drafts.proactive));
}

#[test]
fn invalid_base_fields_and_quiet_hours_reported_in_visual_order() {
    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.base.label = "   ".into();
    drafts.base.api_base = "ftp://nope".into();
    drafts.policy.ignore_senders_text = "x".into();
    drafts.policy.cooldown_min = 0;
    drafts.proactive.quiet_hours = "23:00~08:00".into();
    let fields: Vec<DetailField> = account_detail_errors(&drafts, Some(&proactive_config()))
        .into_iter()
        .map(|entry| entry.field)
        .collect();
    assert_eq!(
        fields,
        vec![
            DetailField::Label,
            DetailField::ApiBase,
            DetailField::IgnoreSenders,
            DetailField::Numbers,
            DetailField::QuietHours,
        ]
    );
}

#[test]
fn quiet_hours_format_matches_daemon_grammar_and_clock_ranges() {
    assert!(valid_quiet_hours_format("23:00-08:00"));
    assert!(valid_quiet_hours_format("9:05-8:00"));
    assert!(!valid_quiet_hours_format("9:00 - 8:00"));
    assert!(!valid_quiet_hours_format("23:00~08:00"));
    assert!(!valid_quiet_hours_format("123:00-08:00"));
    assert!(!valid_quiet_hours_format("23:0-08:00"));
    assert!(!valid_quiet_hours_format("24:00-08:00"));
    assert!(!valid_quiet_hours_format("23:60-08:00"));
    assert!(!valid_quiet_hours_format(""));
}

#[test]
fn proactive_patch_clamps_numbers_and_trims_quiet_hours() {
    let mut drafts = drafts_from_account(&account(), Some(&proactive_config()));
    drafts.proactive.quiet_hours = " 22:00-07:00 ".into();
    drafts.proactive.idle_minutes = 0;
    drafts.proactive.max_per_hour_per_conv = -3;
    drafts.proactive.max_per_day_per_conv = 5;
    drafts.proactive.account_max_per_hour = 9;
    drafts.proactive.allow_group_proactive = true;
    let patch = build_proactive_patch(&drafts, Some(&proactive_config())).unwrap();
    assert_eq!(patch.quiet_hours, "22:00-07:00");
    assert_eq!(patch.idle_minutes, 1);
    assert_eq!(patch.max_per_hour_per_conv, 1);
    assert_eq!(patch.max_per_day_per_conv, 5);
    assert_eq!(patch.account_max_per_hour, 9);
    assert!(patch.allow_group_proactive);
}

#[test]
fn llm_key_warning_only_for_hosted_direct_llm_without_any_key() {
    let mut acc = account();
    let mut preset = PresetItem {
        id: "llm".into(),
        r#type: "direct-llm".into(),
        base_url: "https://api.deepseek.com/v1".into(),
        ..PresetItem::default()
    };
    assert!(!llm_key_missing(&acc, &[preset.clone()]), "acp account");
    acc.preset_id = "llm".into();
    assert!(llm_key_missing(&acc, &[preset.clone()]));
    for local in [
        "http://localhost:11434/v1",
        "http://127.0.0.1/v1",
        "http://[::1]:1/v1",
    ] {
        preset.base_url = local.into();
        assert!(!llm_key_missing(&acc, &[preset.clone()]), "{local}");
    }
    preset.base_url = "https://localhost.example.com/v1".into();
    assert!(llm_key_missing(&acc, &[preset.clone()]));
    preset.has_api_key = true;
    assert!(!llm_key_missing(&acc, &[preset.clone()]), "preset key");
    preset.has_api_key = false;
    acc.has_llm_api_key = true;
    assert!(!llm_key_missing(&acc, &[preset]), "account key");
}
