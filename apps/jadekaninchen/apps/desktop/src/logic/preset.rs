//! Preset list/drawer drafts, grouping, parsing, validation and JSON payloads.

use crate::logic::account_detail::{
    cancel_secret_replace, empty_secret, is_secret_replace_dirty, SecretDraft,
};
use crate::model::{AccountItem, PresetItem};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PresetType {
    Acp,
    DirectLlm,
}

impl PresetType {
    pub const fn as_str(self) -> &'static str {
        match self {
            PresetType::Acp => "acp",
            PresetType::DirectLlm => "direct-llm",
        }
    }

    pub fn from_code(code: &str) -> PresetType {
        if code == "direct-llm" {
            PresetType::DirectLlm
        } else {
            PresetType::Acp
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PresetDraft {
    pub id: String,
    pub name: String,
    pub r#type: PresetType,
    pub description: String,
    pub command: String,
    pub args: String,
    pub acp_model: String,
    pub cwd: String,
    pub pass_env: String,
    pub extra_env: String,
    pub idle_timeout_ms: i64,
    pub total_timeout_ms: i64,
    pub allow_in_band_fallback: bool,
    pub base_url: String,
    pub model: String,
    pub api_key_env: String,
    pub api_key: SecretDraft,
    pub timeout_ms: i64,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
}

pub fn empty_preset_draft(preset_type: PresetType) -> PresetDraft {
    PresetDraft {
        id: String::new(),
        name: String::new(),
        r#type: preset_type,
        description: String::new(),
        command: String::new(),
        args: String::new(),
        acp_model: String::new(),
        cwd: String::new(),
        pass_env: String::new(),
        extra_env: String::new(),
        idle_timeout_ms: 45_000,
        total_timeout_ms: 180_000,
        allow_in_band_fallback: false,
        base_url: "https://api.deepseek.com/v1".into(),
        model: "deepseek-chat".into(),
        api_key_env: "JADEKANINCHEN_LLM_API_KEY".into(),
        api_key: empty_secret(),
        timeout_ms: 45_000,
        temperature: None,
        max_tokens: None,
    }
}

impl Default for PresetDraft {
    fn default() -> Self {
        empty_preset_draft(PresetType::Acp)
    }
}

pub fn preset_to_draft(preset: &PresetItem) -> PresetDraft {
    if preset.is_acp() {
        let mut draft = empty_preset_draft(PresetType::Acp);
        draft.id = preset.id.clone();
        draft.name = preset.name.clone();
        draft.description = preset.description.clone().unwrap_or_default();
        draft.command = preset.command.clone();
        draft.args = preset.args.join(" ");
        draft.acp_model = preset.model.clone().unwrap_or_default();
        draft.cwd = preset.cwd.clone().unwrap_or_default();
        draft.pass_env = preset.pass_env.join(", ");
        draft.extra_env = preset
            .env
            .as_ref()
            .map(|env| {
                env.iter()
                    .map(|(key, value)| format!("{key}={value}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        draft.idle_timeout_ms = preset.idle_timeout_ms.unwrap_or(45_000) as i64;
        draft.total_timeout_ms = preset.total_timeout_ms.unwrap_or(180_000) as i64;
        draft.allow_in_band_fallback = preset.allow_in_band_fallback;
        return draft;
    }
    let mut draft = empty_preset_draft(PresetType::DirectLlm);
    draft.id = preset.id.clone();
    draft.name = preset.name.clone();
    draft.description = preset.description.clone().unwrap_or_default();
    draft.base_url = preset.base_url.clone();
    draft.model = preset.model.clone().unwrap_or_default();
    draft.api_key_env = preset
        .api_key_env
        .clone()
        .unwrap_or_else(|| "JADEKANINCHEN_LLM_API_KEY".into());
    draft.timeout_ms = preset.timeout_ms.unwrap_or(45_000) as i64;
    draft.temperature = preset.temperature;
    draft.max_tokens = preset.max_tokens;
    draft
}

pub fn copy_preset_draft<S: AsRef<str>>(
    preset: &PresetItem,
    existing_ids: &[S],
) -> PresetDraft {
    let base_id = format!("{}-copy", preset.id);
    let mut id = base_id.clone();
    let mut counter = 2;
    while existing_ids.iter().any(|existing| existing.as_ref() == id) {
        id = format!("{base_id}-{counter}");
        counter += 1;
    }
    let mut draft = preset_to_draft(preset);
    draft.id = id;
    draft.name = format!("{} (copy)", preset.name);
    draft.api_key = cancel_secret_replace();
    draft
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PresetGroup {
    pub r#type: PresetType,
    pub title_key: &'static str,
    pub desc_key: &'static str,
}

pub const PRESET_GROUPS: [PresetGroup; 2] = [
    PresetGroup {
        r#type: PresetType::Acp,
        title_key: "presetGroupAcp",
        desc_key: "presetGroupAcpDesc",
    },
    PresetGroup {
        r#type: PresetType::DirectLlm,
        title_key: "presetGroupDirectLlm",
        desc_key: "presetGroupDirectLlmDesc",
    },
];

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PresetGroups {
    pub acp: Vec<PresetItem>,
    pub direct_llm: Vec<PresetItem>,
}

pub fn group_presets(presets: &[PresetItem]) -> PresetGroups {
    let mut groups = PresetGroups::default();
    for preset in presets {
        if preset.is_acp() {
            groups.acp.push(preset.clone());
        } else {
            groups.direct_llm.push(preset.clone());
        }
    }
    groups
}

pub fn count_preset_usage(accounts: &[AccountItem]) -> BTreeMap<String, usize> {
    let mut usage = BTreeMap::new();
    for account in accounts {
        let id = account.preset_id.trim();
        if id.is_empty() {
            continue;
        }
        *usage.entry(id.to_string()).or_insert(0) += 1;
    }
    usage
}

pub fn preset_usage_count(accounts: &[AccountItem], preset_id: &str) -> usize {
    accounts
        .iter()
        .filter(|account| account.preset_id == preset_id)
        .count()
}

pub fn parse_env_lines(text: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(eq) = line.find('=') else {
            continue;
        };
        if eq == 0 {
            continue;
        }
        let key = line[..eq].trim();
        let value = line[eq + 1..].trim();
        if !key.is_empty() {
            out.insert(key.to_string(), value.to_string());
        }
    }
    out
}

pub fn parse_pass_env(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for token in text
        .split(|ch: char| ch == ',' || ch == '，' || ch.is_whitespace())
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        if !out.iter().any(|existing| existing == token) {
            out.push(token.to_string());
        }
    }
    out
}

pub fn parse_args(text: &str) -> Vec<String> {
    text.trim()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

pub fn preset_command_line(preset: &PresetItem) -> String {
    if preset.is_acp() {
        let mut parts = Vec::with_capacity(1 + preset.args.len());
        parts.push(preset.command.as_str());
        parts.extend(preset.args.iter().map(String::as_str));
        return parts.join(" ").trim().to_string();
    }
    format!(
        "{} · {}",
        preset.base_url,
        preset.model.as_deref().unwrap_or("")
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PresetField {
    Id,
    Name,
    Command,
    BaseUrl,
    Model,
    Timeout,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PresetFieldError {
    pub field: PresetField,
    pub message_key: &'static str,
}

pub fn preset_errors(draft: &PresetDraft) -> Vec<PresetFieldError> {
    let mut errors = Vec::new();
    if draft.id.trim().is_empty() {
        errors.push(PresetFieldError {
            field: PresetField::Id,
            message_key: "presetErrId",
        });
    }
    if draft.name.trim().is_empty() {
        errors.push(PresetFieldError {
            field: PresetField::Name,
            message_key: "presetErrName",
        });
    }
    match draft.r#type {
        PresetType::Acp => {
            if draft.command.trim().is_empty() {
                errors.push(PresetFieldError {
                    field: PresetField::Command,
                    message_key: "presetErrCommand",
                });
            }
            if draft.idle_timeout_ms <= 0 || draft.total_timeout_ms <= 0 {
                errors.push(PresetFieldError {
                    field: PresetField::Timeout,
                    message_key: "presetErrTimeout",
                });
            }
        }
        PresetType::DirectLlm => {
            if draft.base_url.trim().is_empty() {
                errors.push(PresetFieldError {
                    field: PresetField::BaseUrl,
                    message_key: "presetErrBaseUrl",
                });
            }
            if draft.model.trim().is_empty() {
                errors.push(PresetFieldError {
                    field: PresetField::Model,
                    message_key: "presetErrModel",
                });
            }
            if draft.timeout_ms <= 0 {
                errors.push(PresetFieldError {
                    field: PresetField::Timeout,
                    message_key: "presetErrTimeout",
                });
            }
        }
    }
    errors
}

fn timeout_or_default(value: i64, default: i64) -> i64 {
    if value == 0 {
        default
    } else {
        value
    }
}

pub fn build_preset_payload(draft: &PresetDraft) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(draft.id.trim()));
    out.insert("name".into(), json!(draft.name.trim()));
    out.insert("type".into(), json!(draft.r#type.as_str()));
    let description = draft.description.trim();
    if !description.is_empty() {
        out.insert("description".into(), json!(description));
    }
    match draft.r#type {
        PresetType::Acp => {
            out.insert("command".into(), json!(draft.command.trim()));
            out.insert("args".into(), json!(parse_args(&draft.args)));
            let model = draft.acp_model.trim();
            if !model.is_empty() {
                out.insert("model".into(), json!(model));
            }
            let cwd = draft.cwd.trim();
            if !cwd.is_empty() {
                out.insert("cwd".into(), json!(cwd));
            }
            out.insert("passEnv".into(), json!(parse_pass_env(&draft.pass_env)));
            out.insert("env".into(), json!(parse_env_lines(&draft.extra_env)));
            out.insert(
                "idleTimeoutMs".into(),
                json!(timeout_or_default(draft.idle_timeout_ms, 45_000)),
            );
            out.insert(
                "totalTimeoutMs".into(),
                json!(timeout_or_default(draft.total_timeout_ms, 180_000)),
            );
            out.insert(
                "allowInBandFallback".into(),
                json!(draft.allow_in_band_fallback),
            );
        }
        PresetType::DirectLlm => {
            out.insert("baseUrl".into(), json!(draft.base_url.trim()));
            out.insert("model".into(), json!(draft.model.trim()));
            let api_key_env = draft.api_key_env.trim();
            out.insert(
                "apiKeyEnv".into(),
                json!(if api_key_env.is_empty() {
                    "JADEKANINCHEN_LLM_API_KEY"
                } else {
                    api_key_env
                }),
            );
            if draft.api_key.replacing {
                let api_key = draft.api_key.value.trim();
                if !api_key.is_empty() {
                    out.insert("apiKey".into(), json!(api_key));
                }
            }
            out.insert(
                "timeoutMs".into(),
                json!(timeout_or_default(draft.timeout_ms, 45_000)),
            );
            if let Some(temperature) = draft.temperature {
                out.insert("temperature".into(), json!(temperature));
            }
            if let Some(max_tokens) = draft.max_tokens {
                out.insert("maxTokens".into(), json!(max_tokens));
            }
        }
    }
    Value::Object(out)
}

fn same_string_set(left: &[String], right: &[String]) -> bool {
    let mut a = left.to_vec();
    let mut b = right.to_vec();
    a.sort();
    b.sort();
    a == b
}

pub fn preset_draft_dirty(draft: &PresetDraft, baseline: &PresetDraft) -> bool {
    let mut dirty = draft.id.trim() != baseline.id.trim()
        || draft.name.trim() != baseline.name.trim()
        || draft.r#type != baseline.r#type
        || draft.description.trim() != baseline.description.trim();
    if draft.r#type == PresetType::Acp {
        dirty = dirty
            || draft.command.trim() != baseline.command.trim()
            || !same_string_set(&parse_args(&draft.args), &parse_args(&baseline.args))
            || draft.acp_model.trim() != baseline.acp_model.trim()
            || draft.cwd.trim() != baseline.cwd.trim()
            || !same_string_set(
                &parse_pass_env(&draft.pass_env),
                &parse_pass_env(&baseline.pass_env),
            )
            || parse_env_lines(&draft.extra_env) != parse_env_lines(&baseline.extra_env)
            || draft.idle_timeout_ms != baseline.idle_timeout_ms
            || draft.total_timeout_ms != baseline.total_timeout_ms
            || draft.allow_in_band_fallback != baseline.allow_in_band_fallback;
    }
    if draft.r#type == PresetType::DirectLlm {
        dirty = dirty
            || draft.base_url.trim() != baseline.base_url.trim()
            || draft.model.trim() != baseline.model.trim()
            || draft.api_key_env.trim() != baseline.api_key_env.trim()
            || draft.timeout_ms != baseline.timeout_ms
            || draft.temperature != baseline.temperature
            || draft.max_tokens != baseline.max_tokens;
    }
    dirty || is_secret_replace_dirty(&draft.api_key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logic::account_detail::{begin_secret_replace, update_secret_value};
    use crate::model::{AccountRuntimeStatus, GroupPolicyConfig};
    use std::collections::BTreeMap;

    fn acp() -> PresetItem {
        let mut env = BTreeMap::new();
        env.insert(
            "OLLAMA_HOST".into(),
            "http://127.0.0.1:11434".into(),
        );
        PresetItem {
            id: "opencode-acp".into(),
            name: "OpenCode (ACP)".into(),
            r#type: "acp".into(),
            description: Some("ACP preset".into()),
            command: "opencode".into(),
            args: vec!["acp".into()],
            model: Some("mock/allowed".into()),
            cwd: Some("/tmp/work".into()),
            env: Some(env),
            pass_env: vec!["OPENAI_API_KEY".into(), "GEMINI_API_KEY".into()],
            idle_timeout_ms: Some(45_000),
            total_timeout_ms: Some(180_000),
            allow_in_band_fallback: false,
            ..Default::default()
        }
    }

    fn llm() -> PresetItem {
        PresetItem {
            id: "direct-llm".into(),
            name: "Direct LLM".into(),
            r#type: "direct-llm".into(),
            description: Some("HTTP preset".into()),
            base_url: "https://api.deepseek.com/v1".into(),
            model: Some("deepseek-chat".into()),
            api_key_env: Some("JADEKANINCHEN_LLM_API_KEY".into()),
            has_api_key: true,
            timeout_ms: Some(30_000),
            ..Default::default()
        }
    }

    fn account(id: &str, preset_id: &str) -> AccountItem {
        AccountItem {
            id: id.into(),
            label: id.into(),
            api_base: "https://api.mondchat.com".into(),
            preset_id: preset_id.into(),
            enabled: true,
            group_policy: GroupPolicyConfig::default(),
            created_at: "2026-12-01T00:00:00.000Z".into(),
            updated_at: "2026-12-01T00:00:00.000Z".into(),
            has_account_key: true,
            runtime: AccountRuntimeStatus {
                id: id.into(),
                label: id.into(),
                preset_id: preset_id.into(),
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn presets_split_into_groups_with_usage_counts() {
        let groups = group_presets(&[acp(), llm()]);
        assert_eq!(
            groups.acp.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["opencode-acp"]
        );
        assert_eq!(
            groups
                .direct_llm
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            vec!["direct-llm"]
        );
        let accounts = vec![
            account("a", "opencode-acp"),
            account("b", "opencode-acp"),
            account("c", "direct-llm"),
        ];
        let usage = count_preset_usage(&accounts);
        assert_eq!(usage.get("opencode-acp"), Some(&2));
        assert_eq!(usage.get("direct-llm"), Some(&1));
        assert_eq!(preset_usage_count(&accounts, "opencode-acp"), 2);
        assert_eq!(preset_usage_count(&accounts, "missing"), 0);
    }

    #[test]
    fn env_lines_pass_env_and_args_parse_without_dropping_wrong_type() {
        let env = parse_env_lines("A=1\n\n# comment\nB = two words\nbad line\n=empty");
        assert_eq!(env.get("A").map(String::as_str), Some("1"));
        assert_eq!(env.get("B").map(String::as_str), Some("two words"));
        assert_eq!(env.len(), 2);
        assert_eq!(
            parse_pass_env("OPENAI_API_KEY, GEMINI_API_KEY\nDEEPSEEK_API_KEY, OPENAI_API_KEY"),
            vec!["OPENAI_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY"]
        );
        assert_eq!(
            parse_args("  acp   --experimental  "),
            vec!["acp", "--experimental"]
        );
        assert_eq!(preset_command_line(&acp()), "opencode acp");
        assert_eq!(
            preset_command_line(&llm()),
            "https://api.deepseek.com/v1 · deepseek-chat"
        );
    }

    #[test]
    fn draft_round_trips_acp_without_readable_secret() {
        let draft = preset_to_draft(&acp());
        assert_eq!(draft.r#type, PresetType::Acp);
        assert_eq!(draft.command, "opencode");
        assert_eq!(draft.args, "acp");
        assert_eq!(draft.acp_model, "mock/allowed");
        assert_eq!(draft.pass_env, "OPENAI_API_KEY, GEMINI_API_KEY");
        assert_eq!(draft.extra_env, "OLLAMA_HOST=http://127.0.0.1:11434");
        assert_eq!(draft.api_key, SecretDraft::default());
        assert!(!preset_draft_dirty(&draft, &preset_to_draft(&acp())));

        let mut blank = acp();
        blank.model = None;
        let blank_model = preset_to_draft(&blank);
        assert_eq!(blank_model.acp_model, "");
        assert!(build_preset_payload(&blank_model).get("model").is_none());

        let llm_draft = preset_to_draft(&llm());
        assert_eq!(llm_draft.r#type, PresetType::DirectLlm);
        assert_eq!(llm_draft.model, "deepseek-chat");
        assert_eq!(llm_draft.acp_model, "");
        assert_eq!(llm_draft.api_key, SecretDraft::default());
        assert!(!preset_draft_dirty(&llm_draft, &preset_to_draft(&llm())));
    }

    #[test]
    fn empty_command_and_type_field_mismatch_are_rejected() {
        let empty = empty_preset_draft(PresetType::Acp);
        assert_eq!(
            preset_errors(&empty)
                .into_iter()
                .map(|entry| entry.field)
                .collect::<Vec<_>>(),
            vec![PresetField::Id, PresetField::Name, PresetField::Command]
        );
        let acp_only_url = PresetDraft {
            id: "wrong".into(),
            name: "Wrong".into(),
            base_url: "https://api.example.com/v1".into(),
            model: "some-model".into(),
            ..empty_preset_draft(PresetType::Acp)
        };
        assert_eq!(
            preset_errors(&acp_only_url)
                .into_iter()
                .map(|entry| entry.field)
                .collect::<Vec<_>>(),
            vec![PresetField::Command]
        );
        let llm_only_command = PresetDraft {
            id: "wrong".into(),
            name: "Wrong".into(),
            command: "opencode".into(),
            base_url: String::new(),
            model: String::new(),
            ..empty_preset_draft(PresetType::DirectLlm)
        };
        assert_eq!(
            preset_errors(&llm_only_command)
                .into_iter()
                .map(|entry| entry.field)
                .collect::<Vec<_>>(),
            vec![PresetField::BaseUrl, PresetField::Model]
        );
        let mut llm_draft = preset_to_draft(&llm());
        llm_draft.api_key = begin_secret_replace();
        assert!(preset_errors(&llm_draft).is_empty());
    }

    #[test]
    fn payload_keeps_api_key_write_only_and_never_mixes_fields() {
        let acp_payload = build_preset_payload(&preset_to_draft(&acp()));
        assert_eq!(acp_payload["type"], "acp");
        assert!(acp_payload.get("baseUrl").is_none());
        assert_eq!(acp_payload["args"], json!(["acp"]));
        assert_eq!(acp_payload["model"], "mock/allowed");
        assert_eq!(
            acp_payload["passEnv"],
            json!(["OPENAI_API_KEY", "GEMINI_API_KEY"])
        );
        assert_eq!(acp_payload["env"]["OLLAMA_HOST"], "http://127.0.0.1:11434");

        let mut llm_draft = preset_to_draft(&llm());
        let untouched = build_preset_payload(&llm_draft);
        assert!(untouched.get("apiKey").is_none());
        assert!(untouched.get("command").is_none());
        assert!(untouched.get("acpModel").is_none());
        assert_eq!(untouched["model"], "deepseek-chat");

        llm_draft.api_key = update_secret_value(&begin_secret_replace(), "  sk-new  ");
        let replaced = build_preset_payload(&llm_draft);
        assert_eq!(replaced["apiKey"], "sk-new");
    }

    #[test]
    fn dirty_comparison_ignores_formatting_but_catches_edits_and_secret() {
        let baseline = preset_to_draft(&acp());
        let mut draft = preset_to_draft(&acp());
        draft.args = "  acp ".into();
        draft.pass_env = "GEMINI_API_KEY, OPENAI_API_KEY".into();
        draft.extra_env = "OLLAMA_HOST=http://127.0.0.1:11434\n".into();
        assert!(!preset_draft_dirty(&draft, &baseline));

        draft.name = "Renamed".into();
        assert!(preset_draft_dirty(&draft, &baseline));

        let mut model_changed = preset_to_draft(&acp());
        model_changed.acp_model = "other/model".into();
        assert!(preset_draft_dirty(&model_changed, &baseline));
        assert_eq!(
            build_preset_payload(&model_changed)["model"],
            "other/model"
        );

        let mut llm_draft = preset_to_draft(&llm());
        llm_draft.api_key = begin_secret_replace();
        assert!(!preset_draft_dirty(&llm_draft, &preset_to_draft(&llm())));
        llm_draft.api_key = update_secret_value(&llm_draft.api_key, "sk-new");
        assert!(preset_draft_dirty(&llm_draft, &preset_to_draft(&llm())));
    }

    #[test]
    fn duplicating_preset_creates_free_id_and_never_copies_key() {
        let copy = copy_preset_draft(&llm(), &["direct-llm"]);
        assert_eq!(copy.id, "direct-llm-copy");
        assert_eq!(copy.name, "Direct LLM (copy)");
        assert_eq!(copy.r#type, PresetType::DirectLlm);
        assert_eq!(copy.api_key, SecretDraft::default());
        assert_eq!(copy.base_url, llm().base_url);

        let second = copy_preset_draft(&llm(), &["direct-llm", "direct-llm-copy"]);
        assert_eq!(second.id, "direct-llm-copy-2");
    }
}
