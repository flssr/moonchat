//! Account detail drafts, dirty comparison, validation and payload builders.

use crate::logic::is_http_url;
use crate::model::{AccountItem, AccountPatch, GroupPolicyConfig, ProactiveConfig, ProactivePatch};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DetailAnchor {
    Base,
    Persona,
    Policy,
    Credentials,
}

pub const DETAIL_ANCHORS: [DetailAnchor; 4] = [
    DetailAnchor::Base,
    DetailAnchor::Persona,
    DetailAnchor::Policy,
    DetailAnchor::Credentials,
];

impl DetailAnchor {
    pub const fn id(self) -> &'static str {
        match self {
            DetailAnchor::Base => "sec-base",
            DetailAnchor::Persona => "sec-persona",
            DetailAnchor::Policy => "sec-policy",
            DetailAnchor::Credentials => "sec-credentials",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BaseDraft {
    pub label: String,
    pub preset_id: String,
    pub api_base: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PolicyDraft {
    pub require_mention: bool,
    pub whitelist_text: String,
    pub ignore_senders_text: String,
    pub max_replies: i64,
    pub cooldown_min: i64,
}

impl Default for PolicyDraft {
    fn default() -> Self {
        Self {
            require_mention: true,
            whitelist_text: String::new(),
            ignore_senders_text: String::new(),
            max_replies: 3,
            cooldown_min: 5,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProactiveDraft {
    pub enabled: bool,
    pub quiet_hours: String,
    pub idle_minutes: i64,
    pub max_per_hour_per_conv: i64,
    pub max_per_day_per_conv: i64,
    pub account_max_per_hour: i64,
    pub allow_group_silence: bool,
    pub allow_group_proactive: bool,
}

impl Default for ProactiveDraft {
    fn default() -> Self {
        Self {
            enabled: true,
            quiet_hours: "23:00-08:00".into(),
            idle_minutes: 120,
            max_per_hour_per_conv: 1,
            max_per_day_per_conv: 3,
            account_max_per_hour: 6,
            allow_group_silence: false,
            allow_group_proactive: false,
        }
    }
}

pub fn default_proactive_draft() -> ProactiveDraft {
    ProactiveDraft::default()
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct SecretDraft {
    pub replacing: bool,
    pub value: String,
}

impl std::fmt::Debug for SecretDraft {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecretDraft")
            .field("replacing", &self.replacing)
            .field(
                "value",
                &if self.value.is_empty() {
                    ""
                } else {
                    "<redacted>"
                },
            )
            .finish()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AccountDetailDrafts {
    pub base: BaseDraft,
    pub policy: PolicyDraft,
    pub proactive: ProactiveDraft,
    pub account_key: SecretDraft,
    pub llm_api_key: SecretDraft,
}

impl Default for AccountDetailDrafts {
    fn default() -> Self {
        Self {
            base: BaseDraft::default(),
            policy: PolicyDraft::default(),
            proactive: ProactiveDraft::default(),
            account_key: empty_secret(),
            llm_api_key: empty_secret(),
        }
    }
}

pub fn base_draft_from(account: &AccountItem) -> BaseDraft {
    BaseDraft {
        label: account.label.clone(),
        preset_id: account.preset_id.clone(),
        api_base: account.api_base.clone(),
    }
}

pub fn policy_draft_from(account: &AccountItem) -> PolicyDraft {
    let policy = &account.group_policy;
    PolicyDraft {
        require_mention: policy.require_mention_or_reply,
        whitelist_text: policy.allowed_room_ids.join(", "),
        ignore_senders_text: policy.ignore_sender_ids.join(", "),
        max_replies: policy.max_consecutive_auto_replies as i64,
        cooldown_min: ((policy.cooldown_ms as f64) / 60_000.0).round() as i64,
    }
}

pub fn proactive_draft_from(config: Option<&ProactiveConfig>) -> ProactiveDraft {
    let Some(config) = config else {
        return ProactiveDraft::default();
    };
    ProactiveDraft {
        enabled: config.enabled,
        quiet_hours: config.quiet_hours.clone(),
        idle_minutes: config.idle_minutes as i64,
        max_per_hour_per_conv: config.max_per_hour_per_conv as i64,
        max_per_day_per_conv: config.max_per_day_per_conv as i64,
        account_max_per_hour: config.account_max_per_hour as i64,
        allow_group_silence: config.allow_group_silence,
        allow_group_proactive: config.allow_group_proactive,
    }
}

pub fn is_default_proactive_draft(draft: &ProactiveDraft) -> bool {
    *draft == ProactiveDraft::default()
}

pub fn empty_secret() -> SecretDraft {
    SecretDraft {
        replacing: false,
        value: String::new(),
    }
}

pub fn begin_secret_replace() -> SecretDraft {
    SecretDraft {
        replacing: true,
        value: String::new(),
    }
}

pub fn cancel_secret_replace() -> SecretDraft {
    SecretDraft {
        replacing: false,
        value: String::new(),
    }
}

pub fn update_secret_value(secret: &SecretDraft, value: impl Into<String>) -> SecretDraft {
    SecretDraft {
        replacing: secret.replacing,
        value: value.into(),
    }
}

pub fn is_secret_replace_dirty(secret: &SecretDraft) -> bool {
    secret.replacing && !secret.value.trim().is_empty()
}

pub fn drafts_from_account(
    account: &AccountItem,
    proactive_config: Option<&ProactiveConfig>,
) -> AccountDetailDrafts {
    AccountDetailDrafts {
        base: base_draft_from(account),
        policy: policy_draft_from(account),
        proactive: proactive_draft_from(proactive_config),
        account_key: empty_secret(),
        llm_api_key: empty_secret(),
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedNumbers {
    pub numbers: Vec<String>,
    pub invalid: Vec<String>,
}

fn split_tokens(value: &str) -> Vec<&str> {
    value
        .split(|ch: char| ch == ',' || ch == '，' || ch.is_whitespace())
        .map(str::trim)
        .filter(|token| !token.is_empty())
        .collect()
}

fn all_ascii_digits(token: &str) -> bool {
    !token.is_empty() && token.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn parse_group_numbers_strict(value: &str) -> ParsedNumbers {
    let mut numbers = Vec::new();
    let mut invalid = Vec::new();
    for token in split_tokens(value) {
        let clean = token
            .strip_prefix('G')
            .or_else(|| token.strip_prefix('g'))
            .unwrap_or(token);
        if all_ascii_digits(clean) {
            if !numbers.iter().any(|existing| existing == clean) {
                numbers.push(clean.to_string());
            }
        } else {
            invalid.push(token.to_string());
        }
    }
    ParsedNumbers { numbers, invalid }
}

pub fn parse_sender_ids(value: &str) -> ParsedNumbers {
    let mut numbers = Vec::new();
    let mut invalid = Vec::new();
    for token in split_tokens(value) {
        if all_ascii_digits(token) {
            if !numbers.iter().any(|existing| existing == token) {
                numbers.push(token.to_string());
            }
        } else {
            invalid.push(token.to_string());
        }
    }
    ParsedNumbers { numbers, invalid }
}

fn text(value: &str) -> String {
    value.trim().to_string()
}

fn same_number_set(left: &[String], right: &[String]) -> bool {
    let mut a = left.to_vec();
    let mut b = right.to_vec();
    a.sort();
    b.sort();
    a == b
}

pub fn is_base_dirty(draft: &BaseDraft, account: &AccountItem) -> bool {
    text(&draft.label) != text(&account.label)
        || text(&draft.preset_id) != text(&account.preset_id)
        || text(&draft.api_base) != text(&account.api_base)
}

pub fn is_policy_dirty(draft: &PolicyDraft, account: &AccountItem) -> bool {
    let base = policy_draft_from(account);
    draft.require_mention != base.require_mention
        || !same_number_set(
            &parse_group_numbers_strict(&draft.whitelist_text).numbers,
            &parse_group_numbers_strict(&base.whitelist_text).numbers,
        )
        || !same_number_set(
            &parse_sender_ids(&draft.ignore_senders_text).numbers,
            &parse_sender_ids(&base.ignore_senders_text).numbers,
        )
        || draft.max_replies != base.max_replies
        || draft.cooldown_min != base.cooldown_min
}

pub fn is_proactive_dirty(draft: &ProactiveDraft, config: Option<&ProactiveConfig>) -> bool {
    let Some(config) = config else {
        return false;
    };
    let base = proactive_draft_from(Some(config));
    draft.enabled != base.enabled
        || text(&draft.quiet_hours) != text(&base.quiet_hours)
        || draft.idle_minutes != base.idle_minutes
        || draft.max_per_hour_per_conv != base.max_per_hour_per_conv
        || draft.max_per_day_per_conv != base.max_per_day_per_conv
        || draft.account_max_per_hour != base.account_max_per_hour
        || draft.allow_group_silence != base.allow_group_silence
        || draft.allow_group_proactive != base.allow_group_proactive
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DetailDirty {
    pub base: bool,
    pub policy: bool,
    pub proactive: bool,
    pub credentials: bool,
    pub any: bool,
}

pub fn account_detail_dirty(
    drafts: &AccountDetailDrafts,
    account: &AccountItem,
    proactive_config: Option<&ProactiveConfig>,
) -> DetailDirty {
    let base = is_base_dirty(&drafts.base, account);
    let policy = is_policy_dirty(&drafts.policy, account);
    let proactive = is_proactive_dirty(&drafts.proactive, proactive_config);
    let credentials = is_secret_replace_dirty(&drafts.account_key)
        || is_secret_replace_dirty(&drafts.llm_api_key);
    DetailDirty {
        base,
        policy,
        proactive,
        credentials,
        any: base || policy || proactive || credentials,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DetailField {
    Label,
    ApiBase,
    Whitelist,
    IgnoreSenders,
    Numbers,
    QuietHours,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DetailFieldError {
    pub field: DetailField,
    pub message_key: &'static str,
}

fn is_positive_integer(value: i64) -> bool {
    value >= 1
}

fn valid_clock_part(part: &str) -> bool {
    let Some((hour, minute)) = part.split_once(':') else {
        return false;
    };
    if hour.is_empty()
        || hour.len() > 2
        || minute.len() != 2
        || !hour.bytes().all(|byte| byte.is_ascii_digit())
        || !minute.bytes().all(|byte| byte.is_ascii_digit())
    {
        return false;
    }
    let Ok(hour) = hour.parse::<u32>() else {
        return false;
    };
    let Ok(minute) = minute.parse::<u32>() else {
        return false;
    };
    hour < 24 && minute < 60
}

fn valid_quiet_hours_format(value: &str) -> bool {
    let Some((start, end)) = value.split_once('-') else {
        return false;
    };
    valid_clock_part(start) && valid_clock_part(end)
}

pub fn account_detail_errors(
    drafts: &AccountDetailDrafts,
    proactive_config: Option<&ProactiveConfig>,
) -> Vec<DetailFieldError> {
    let mut errors = Vec::new();
    if text(&drafts.base.label).is_empty() {
        errors.push(DetailFieldError {
            field: DetailField::Label,
            message_key: "accountErrLabel",
        });
    }
    if !is_http_url(&drafts.base.api_base) {
        errors.push(DetailFieldError {
            field: DetailField::ApiBase,
            message_key: "accountErrApiBase",
        });
    }
    if !parse_group_numbers_strict(&drafts.policy.whitelist_text)
        .invalid
        .is_empty()
    {
        errors.push(DetailFieldError {
            field: DetailField::Whitelist,
            message_key: "accountErrWhitelist",
        });
    }
    if !parse_sender_ids(&drafts.policy.ignore_senders_text)
        .invalid
        .is_empty()
    {
        errors.push(DetailFieldError {
            field: DetailField::IgnoreSenders,
            message_key: "accountErrIgnoreSenders",
        });
    }
    if !is_positive_integer(drafts.policy.max_replies)
        || !is_positive_integer(drafts.policy.cooldown_min)
    {
        errors.push(DetailFieldError {
            field: DetailField::Numbers,
            message_key: "accountErrNumber",
        });
    }
    let _ = proactive_config;
    if !is_positive_integer(drafts.proactive.idle_minutes)
        || !is_positive_integer(drafts.proactive.max_per_hour_per_conv)
        || !is_positive_integer(drafts.proactive.max_per_day_per_conv)
        || !is_positive_integer(drafts.proactive.account_max_per_hour)
    {
        errors.push(DetailFieldError {
            field: DetailField::Numbers,
            message_key: "accountErrNumber",
        });
    }
    let quiet = text(&drafts.proactive.quiet_hours);
    if !quiet.is_empty() && !valid_quiet_hours_format(&quiet) {
        errors.push(DetailFieldError {
            field: DetailField::QuietHours,
            message_key: "accountErrQuietHours",
        });
    }
    errors
}

fn clamp_positive(value: i64) -> u32 {
    value.clamp(1, u32::MAX as i64) as u32
}

pub fn group_policy_from_draft(draft: &PolicyDraft) -> GroupPolicyConfig {
    GroupPolicyConfig {
        require_mention_or_reply: draft.require_mention,
        allowed_room_ids: parse_group_numbers_strict(&draft.whitelist_text).numbers,
        ignore_sender_ids: parse_sender_ids(&draft.ignore_senders_text).numbers,
        max_consecutive_auto_replies: clamp_positive(draft.max_replies),
        cooldown_ms: clamp_positive(draft.cooldown_min) as u64 * 60_000,
    }
}

pub fn build_account_patch(drafts: &AccountDetailDrafts, account: &AccountItem) -> AccountPatch {
    let mut patch = AccountPatch::default();
    if is_base_dirty(&drafts.base, account) {
        patch.label = Some(text(&drafts.base.label));
        patch.preset_id = Some(text(&drafts.base.preset_id));
        patch.api_base = Some(text(&drafts.base.api_base));
    }
    if is_policy_dirty(&drafts.policy, account) {
        patch.group_policy = Some(group_policy_from_draft(&drafts.policy));
    }
    if is_secret_replace_dirty(&drafts.account_key) {
        patch.account_key = Some(text(&drafts.account_key.value));
    }
    if is_secret_replace_dirty(&drafts.llm_api_key) {
        patch.llm_api_key = Some(text(&drafts.llm_api_key.value));
    }
    patch
}

pub fn build_proactive_patch(
    drafts: &AccountDetailDrafts,
    config: Option<&ProactiveConfig>,
) -> Option<ProactivePatch> {
    if !is_proactive_dirty(&drafts.proactive, config) {
        return None;
    }
    let draft = &drafts.proactive;
    Some(ProactivePatch {
        enabled: draft.enabled,
        quiet_hours: text(&draft.quiet_hours),
        idle_minutes: clamp_positive(draft.idle_minutes),
        max_per_hour_per_conv: clamp_positive(draft.max_per_hour_per_conv),
        max_per_day_per_conv: clamp_positive(draft.max_per_day_per_conv),
        account_max_per_hour: clamp_positive(draft.account_max_per_hour),
        allow_group_silence: draft.allow_group_silence,
        allow_group_proactive: draft.allow_group_proactive,
    })
}

#[cfg(test)]
mod tests {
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
}
