//! Control API DTOs and shared UI data types.
//! Field names mirror the daemon's JSON (`camelCase`), with tolerant defaults so
//! partial or older responses never crash the shell.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const DEFAULT_HARNESS_ID: &str = "opencode";

pub fn default_api_base() -> &'static str {
    option_env!("MONDCHAT_DEFAULT_API_BASE")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("http://127.0.0.1:8080")
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessRemediation {
    pub summary_key: String,
    pub install_command: Option<String>,
    pub login_command: Option<String>,
    pub docs_url: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HumanError {
    pub category: String,
    pub code: Option<String>,
    pub brand: Option<String>,
    pub title: String,
    pub suggestion: String,
    pub remediation: Option<HarnessRemediation>,
    pub raw: String,
}

pub type HarnessHumanError = HumanError;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessCapabilities {
    pub model_discovery: String,
    pub supports_effort: bool,
    pub effort_levels: Vec<String>,
    pub supports_profile: bool,
    pub supports_custom_cwd: bool,
    pub auth_modes: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessBrandMeta {
    pub brand: String,
    pub display_name: String,
    pub description: String,
    pub transport: String,
    pub default_command: String,
    pub default_args: Vec<String>,
    pub default_pass_env: Vec<String>,
    pub model_placeholder: String,
    pub min_version: Option<String>,
    pub install_command: Option<String>,
    pub login_command: Option<String>,
    pub docs_url: Option<String>,
    pub capabilities: HarnessCapabilities,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessVerification {
    pub status: String,
    pub checked_at: String,
    pub verified_at: Option<String>,
    pub latency_ms: u64,
    pub resolved_command: Option<String>,
    pub version: Option<String>,
    pub resolved_model: Option<String>,
    pub error: Option<HarnessHumanError>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessProbeReport {
    pub brand: String,
    pub profile_id: String,
    pub availability: String,
    pub resolved_command: Option<String>,
    pub command_source: String,
    pub version: Option<String>,
    pub min_version: Option<String>,
    pub auth_status: String,
    pub auth_detail: Option<String>,
    pub remediation: Option<HarnessRemediation>,
    pub verification: Option<HarnessVerification>,
    pub checked_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessEffortOption {
    pub value: String,
    pub label: String,
    pub description: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessModelOption {
    pub id: String,
    pub display_name: String,
    pub provider: Option<String>,
    pub is_default: bool,
    pub efforts: Vec<HarnessEffortOption>,
    pub default_effort: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessModelDiscoveryResponse {
    pub models: Vec<HarnessModelOption>,
    pub source: String,
    pub default_model: Option<String>,
    pub warning: Option<String>,
    pub cached_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub checked_at: Option<String>,
    pub resolved_command: Option<String>,
    pub version: Option<String>,
    pub resolved_model: Option<String>,
    pub error: Option<HarnessHumanError>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessesSnapshot {
    pub brands: Vec<HarnessBrandMeta>,
    pub profiles: Vec<PresetItem>,
    pub probes: BTreeMap<String, HarnessProbeReport>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessProbeResponse {
    pub probes: BTreeMap<String, HarnessProbeReport>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct HarnessResetResponse {
    pub profile: PresetItem,
    pub reloaded_accounts: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountUpdateResponse {
    pub account: Option<AccountItem>,
    pub runtime_reloaded: bool,
    pub reset_sessions: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CoordinatorStats {
    pub inbound_received: u64,
    pub inbound_accepted: u64,
    pub inbound_filtered_echo: u64,
    pub inbound_filtered_backlog: u64,
    pub inbound_filtered_group_gate: u64,
    pub pending_inbound: u64,
    pub turns_in_flight: u64,
    pub turns_executed: u64,
    pub turns_failed: u64,
    pub turns_silent: u64,
    pub outbound_sent: u64,
    pub reply_outbound_sent: u64,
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
    pub ai_chat_enabled: bool,
    pub ai_chat_max_turns: u32,
    pub ai_chat_cooldown_ms: u64,
    pub ai_chat_max_per_day: u32,
}

impl Default for GroupPolicyConfig {
    fn default() -> Self {
        Self {
            require_mention_or_reply: true,
            allowed_room_ids: Vec::new(),
            ignore_sender_ids: Vec::new(),
            max_consecutive_auto_replies: 3,
            cooldown_ms: 300_000,
            ai_chat_enabled: true,
            ai_chat_max_turns: 8,
            ai_chat_cooldown_ms: 600_000,
            ai_chat_max_per_day: 60,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountRuntimeStatus {
    pub id: String,
    pub label: String,
    pub preset_id: String,
    pub harness_brand: Option<String>,
    pub active_model: Option<String>,
    pub active_effort: Option<String>,
    pub running: bool,
    pub sync_state: String,
    pub platform_account_id: Option<String>,
    pub display_name: Option<String>,
    pub last_error: Option<String>,
    pub last_error_at: Option<String>,
    pub last_error_source: Option<String>,
    pub first_reply_at: Option<String>,
    pub first_reply_conversation_key: Option<String>,
    pub first_reply_via_tool: Option<bool>,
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
            harness_brand: None,
            active_model: None,
            active_effort: None,
            running: false,
            sync_state: "DISCONNECTED".into(),
            platform_account_id: None,
            display_name: None,
            last_error: None,
            last_error_at: None,
            last_error_source: None,
            first_reply_at: None,
            first_reply_conversation_key: None,
            first_reply_via_tool: None,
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
    pub harness_brand: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub persona: Option<String>,
    pub group_policy: GroupPolicyConfig,
    pub debounce_ms: Option<u64>,
    pub chunk_pause_ms: Option<u64>,
    pub created_at: String,
    pub updated_at: String,
    pub has_account_key: bool,
    pub runtime: AccountRuntimeStatus,
}

pub type AccountView = AccountItem;

impl Default for AccountItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            api_base: String::new(),
            preset_id: String::new(),
            harness_brand: None,
            enabled: true,
            persona: None,
            group_policy: GroupPolicyConfig::default(),
            debounce_ms: None,
            chunk_pause_ms: None,
            created_at: String::new(),
            updated_at: String::new(),
            has_account_key: false,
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
    pub brand: String,
    pub builtin: bool,
    pub name: String,
    pub r#type: String,
    pub description: Option<String>,
    pub command: String,
    pub args: Vec<String>,
    pub command_override: Option<String>,
    pub args_override: Option<Vec<String>>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub brand_options: BTreeMap<String, serde_json::Value>,
    pub cwd: Option<String>,
    pub env: Option<BTreeMap<String, String>>,
    pub pass_env: Vec<String>,
    pub idle_timeout_ms: Option<u64>,
    pub total_timeout_ms: Option<u64>,
    pub allow_in_band_fallback: bool,
}

pub type PresetView = PresetItem;

impl Default for PresetItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            brand: String::new(),
            builtin: false,
            name: String::new(),
            r#type: "acp".into(),
            description: None,
            command: String::new(),
            args: Vec::new(),
            command_override: None,
            args_override: None,
            model: None,
            effort: None,
            brand_options: BTreeMap::new(),
            cwd: None,
            env: None,
            pass_env: Vec::new(),
            idle_timeout_ms: Some(45_000),
            total_timeout_ms: Some(180_000),
            allow_in_band_fallback: false,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ConversationItem {
    pub conversation_key: String,
    pub conversation_type: String,
    pub conversation_ref: String,
    pub display_name: Option<String>,
    pub unread_count: u32,
    pub pending_count: u32,
    pub latest_seq: String,
    pub last_read_seq: String,
    pub last_activity_at: Option<String>,
    pub is_backlog: bool,
    pub in_flight: bool,
    pub runtime_session_id: Option<String>,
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
    pub cover_rev: Option<String>,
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
    pub default_preset_id: String,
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
            default_api_base: default_api_base().into(),
            default_preset_id: "opencode".into(),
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
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub installer_url: Option<String>,
    pub installer_sha256: Option<String>,
    pub installer_size: Option<u64>,
    pub release_notes_url: Option<String>,
    pub channel: Option<String>,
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
