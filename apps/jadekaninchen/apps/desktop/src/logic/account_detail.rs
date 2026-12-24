//! Account detail drafts, dirty comparison, validation and payload builders.

use crate::logic::is_http_url;
use crate::model::{
    AccountItem, AccountPatch, GroupPolicyConfig, PresetItem, ProactiveConfig, ProactivePatch,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DetailAnchor {
    Base,
    Persona,
    Policy,
    Credentials,
}

/// True when replies go through a hosted Direct-LLM endpoint but no key is stored on either the
/// account or its preset. Environment keys are invisible here, so callers must phrase this as
/// a warning; loopback endpoints (Ollama etc.) usually need no key.
pub fn llm_key_missing(account: &AccountItem, presets: &[PresetItem]) -> bool {
    if account.has_llm_api_key {
        return false;
    }
    presets
        .iter()
        .find(|preset| preset.id == account.preset_id)
        .is_some_and(|preset| {
            preset.r#type == "direct-llm"
                && !preset.has_api_key
                && !is_loopback_url(&preset.base_url)
        })
}

fn is_loopback_url(url: &str) -> bool {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    authority.starts_with("[::1]")
        || matches!(
            authority.split(':').next().unwrap_or_default(),
            "localhost" | "127.0.0.1"
        )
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
#[path = "account_detail_tests.rs"]
mod tests;
