//! Control API DTOs and shared UI data types.
//! Field names mirror the daemon's JSON (`camelCase`), with tolerant defaults so
//! partial or older responses never crash the shell.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HumanError {
    pub category: String,
    pub code: Option<String>,
    pub title: String,
    pub suggestion: String,
    pub raw: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CoordinatorStats {
    pub inbound_received: u64,
    pub inbound_filtered_echo: u64,
    pub inbound_filtered_backlog: u64,
    pub inbound_filtered_group_gate: u64,
    pub turns_executed: u64,
    pub turns_failed: u64,
    pub turns_silent: u64,
    pub outbound_sent: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GroupPolicyConfig {
    #[serde(default = "default_true")]
    pub require_mention_or_reply: bool,
    pub allowed_room_ids: Vec<String>,
    pub ignore_sender_ids: Vec<String>,
    pub max_consecutive_auto_replies: u32,
    pub cooldown_ms: u64,
}

impl Default for GroupPolicyConfig {
    fn default() -> Self {
        Self {
            require_mention_or_reply: true,
            allowed_room_ids: Vec::new(),
            ignore_sender_ids: Vec::new(),
            max_consecutive_auto_replies: 3,
            cooldown_ms: 300_000,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountRuntimeStatus {
    pub id: String,
    pub label: String,
    pub preset_id: String,
    pub running: bool,
    pub sync_state: String,
    pub platform_account_id: Option<String>,
    pub display_name: Option<String>,
    pub last_error: Option<String>,
    pub last_error_at: Option<String>,
    pub started_at: Option<String>,
    pub stats: Option<CoordinatorStats>,
    pub human_error: Option<HumanError>,
}

impl Default for AccountRuntimeStatus {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            preset_id: String::new(),
            running: false,
            sync_state: "DISCONNECTED".into(),
            platform_account_id: None,
            display_name: None,
            last_error: None,
            last_error_at: None,
            started_at: None,
            stats: None,
            human_error: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountItem {
    pub id: String,
    pub label: String,
    pub api_base: String,
    pub preset_id: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub persona: Option<String>,
    pub group_policy: GroupPolicyConfig,
    pub debounce_ms: Option<u64>,
    pub chunk_pause_ms: Option<u64>,
    pub created_at: String,
    pub updated_at: String,
    pub has_account_key: bool,
    pub has_llm_api_key: bool,
    pub runtime: AccountRuntimeStatus,
}

impl Default for AccountItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            api_base: String::new(),
            preset_id: String::new(),
            enabled: true,
            persona: None,
            group_policy: GroupPolicyConfig::default(),
            debounce_ms: None,
            chunk_pause_ms: None,
            created_at: String::new(),
            updated_at: String::new(),
            has_account_key: false,
            has_llm_api_key: false,
            runtime: AccountRuntimeStatus::default(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct StatusResponse {
    pub ok: bool,
    pub pid: u32,
    pub version: String,
    pub home_dir: String,
    pub uptime_sec: f64,
    pub accounts: Vec<AccountItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HealthResponse {
    pub ok: bool,
    pub pid: u32,
    pub version: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PresetItem {
    pub id: String,
    pub name: String,
    pub r#type: String,
    pub description: Option<String>,
    // ACP fields
    pub command: String,
    pub args: Vec<String>,
    pub model: Option<String>,
    pub cwd: Option<String>,
    pub env: Option<BTreeMap<String, String>>,
    pub pass_env: Vec<String>,
    pub idle_timeout_ms: Option<u64>,
    pub total_timeout_ms: Option<u64>,
    pub allow_in_band_fallback: bool,
    // Direct-LLM fields
    pub base_url: String,
    pub has_api_key: bool,
    pub api_key_env: Option<String>,
    pub timeout_ms: Option<u64>,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
}

impl Default for PresetItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            r#type: "acp".into(),
            description: None,
            command: String::new(),
            args: Vec::new(),
            model: None,
            cwd: None,
            env: None,
            pass_env: Vec::new(),
            idle_timeout_ms: Some(45_000),
            total_timeout_ms: Some(180_000),
            allow_in_band_fallback: false,
            base_url: String::new(),
            has_api_key: false,
            api_key_env: None,
            timeout_ms: Some(45_000),
            temperature: None,
            max_tokens: None,
        }
    }
}

impl PresetItem {
    pub fn is_acp(&self) -> bool {
        self.r#type != "direct-llm"
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ConversationItem {
    pub conversation_key: String,
    pub conversation_type: String,
    pub conversation_ref: String,
    pub unread_count: u32,
    pub pending_count: u32,
    pub latest_seq: String,
    pub last_read_seq: String,
    pub last_activity_at: Option<String>,
    pub is_backlog: bool,
    pub in_flight: bool,
    pub acp_session_id: Option<String>,
    pub raw_count: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MoodSnapshot {
    pub value: i32,
    pub level: String,
    pub tone_tag: Option<String>,
    pub reason: Option<String>,
    pub updated_at: String,
}

impl Default for MoodSnapshot {
    fn default() -> Self {
        Self {
            value: 60,
            level: "normal".into(),
            tone_tag: None,
            reason: None,
            updated_at: String::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MoodHistoryEntry {
    pub at: f64,
    pub delta: i32,
    pub value: i32,
    pub reason: Option<String>,
    pub source: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MoodResponse {
    pub mood: MoodSnapshot,
    pub history: Vec<MoodHistoryEntry>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryFilesResponse {
    pub conversation_key: String,
    pub summary_md: String,
    pub memory_md: String,
    pub archive_md: String,
    pub topics: BTreeMap<String, String>,
    pub raw_count: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemorySnippet {
    pub source: String,
    pub text: String,
    pub score: Option<f64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersonaItem {
    pub id: String,
    pub name: String,
    pub content: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersonasResponse {
    pub current: String,
    pub personas: Vec<PersonaItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProactiveConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub quiet_hours: String,
    pub idle_minutes: u32,
    pub allow_group_silence: bool,
    pub allow_group_proactive: bool,
    pub max_per_hour_per_conv: u32,
    pub max_per_day_per_conv: u32,
    pub account_max_per_hour: u32,
    pub max_unanswered_streak: u32,
    pub max_silent_streak: u32,
    pub utc_offset_hours: f64,
}

impl Default for ProactiveConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            quiet_hours: "23:00-08:00".into(),
            idle_minutes: 120,
            allow_group_silence: false,
            allow_group_proactive: false,
            max_per_hour_per_conv: 1,
            max_per_day_per_conv: 3,
            account_max_per_hour: 6,
            max_unanswered_streak: 3,
            max_silent_streak: 3,
            utc_offset_hours: 8.0,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProactiveReminder {
    pub id: String,
    pub text: String,
    pub due_at: String,
    pub fired_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProactiveConvState {
    pub daily_count: u32,
    pub unanswered_streak: u32,
    pub silent_streak: u32,
    pub last_activity_at: f64,
    pub last_proactive_at: f64,
    pub reminders: Vec<ProactiveReminder>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProactiveState {
    pub account_hourly_log: Vec<f64>,
    pub conversations: BTreeMap<String, ProactiveConvState>,
}

impl ProactiveState {
    pub fn tracked_count(&self) -> usize {
        self.conversations.len()
    }

    pub fn pending_reminders(&self) -> usize {
        self.conversations
            .values()
            .map(|c| c.reminders.iter().filter(|r| r.fired_at.is_none()).count())
            .sum()
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProactiveResponse {
    pub proactive: ProactiveState,
    pub config: ProactiveConfig,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CostSummary {
    pub date: String,
    pub calls: u32,
    pub daily_call_cap: u32,
    pub spent_usd: f64,
    pub daily_budget_usd: f64,
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GlobalConfig {
    pub control_host: String,
    pub control_port: u16,
    pub timezone: String,
    pub language: String,
    pub default_api_base: String,
    pub workspace_root: Option<String>,
    pub backlog_threshold_ms: u64,
    pub debounce_ms: u64,
    pub chunk_pause_ms: u64,
}

impl Default for GlobalConfig {
    fn default() -> Self {
        Self {
            control_host: "127.0.0.1".into(),
            control_port: 17890,
            timezone: "Asia/Shanghai".into(),
            language: "en".into(),
            default_api_base: "https://api.mondchat.com".into(),
            workspace_root: None,
            backlog_threshold_ms: 30 * 60 * 1000,
            debounce_ms: 3000,
            chunk_pause_ms: 400,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LogEntry {
    pub ts: String,
    pub level: String,
    pub account_id: Option<String>,
    pub scope: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountCreatedResponse {
    pub account: CreatedAccountId,
    pub start_error: Option<HumanError>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CreatedAccountId {
    pub id: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct SamplesResponse {
    pub samples: BTreeMap<String, PersonaItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountsResponse {
    pub accounts: Vec<AccountItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PresetsResponse {
    pub presets: Vec<PresetItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ConfigResponse {
    pub config: GlobalConfig,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ConversationsResponse {
    pub conversations: Vec<ConversationItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryListResponse {
    pub conversations: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct RecallResponse {
    pub snippets: Vec<MemorySnippet>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CostResponse {
    pub cost: CostSummary,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct LogsResponse {
    pub logs: Vec<LogEntry>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersonaResponse {
    pub persona: PersonaItem,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct PersonasSaveResponse {
    pub persona: PersonaItem,
    pub personas: Vec<PersonaItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: String,
    pub latest_version: String,
    pub download_url: Option<String>,
    pub message: Option<String>,
    pub checked_at: String,
}

/// Builds an account-detail PUT patch from the draft state; only dirty segments
/// are included so untouched secrets never leave the shell.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_base: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_policy: Option<GroupPolicyConfig>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llm_api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
}

impl std::fmt::Debug for AccountPatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AccountPatch")
            .field("label", &self.label)
            .field("preset_id", &self.preset_id)
            .field("api_base", &self.api_base)
            .field("group_policy", &self.group_policy)
            .field(
                "account_key",
                &self.account_key.as_ref().map(|_| "<redacted>"),
            )
            .field(
                "llm_api_key",
                &self.llm_api_key.as_ref().map(|_| "<redacted>"),
            )
            .field("persona", &self.persona)
            .finish()
    }
}

impl AccountPatch {
    pub fn is_empty(&self) -> bool {
        self.label.is_none()
            && self.preset_id.is_none()
            && self.api_base.is_none()
            && self.group_policy.is_none()
            && self.account_key.is_none()
            && self.llm_api_key.is_none()
            && self.persona.is_none()
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProactivePatch {
    pub enabled: bool,
    pub quiet_hours: String,
    pub idle_minutes: u32,
    pub max_per_hour_per_conv: u32,
    pub max_per_day_per_conv: u32,
    pub account_max_per_hour: u32,
    pub allow_group_silence: bool,
    pub allow_group_proactive: bool,
}
