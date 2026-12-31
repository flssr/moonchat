//! Preset list/drawer drafts, parsing, validation and JSON payloads.

use crate::model::{AccountItem, PresetItem};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq)]
pub struct PresetDraft {
    pub id: String,
    pub name: String,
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
}

pub fn empty_preset_draft() -> PresetDraft {
    PresetDraft {
        id: String::new(),
        name: String::new(),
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
    }
}

impl Default for PresetDraft {
    fn default() -> Self {
        empty_preset_draft()
    }
}

pub fn preset_to_draft(preset: &PresetItem) -> PresetDraft {
    let mut draft = empty_preset_draft();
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
    draft
}

pub fn copy_preset_draft<S: AsRef<str>>(preset: &PresetItem, existing_ids: &[S]) -> PresetDraft {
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
    draft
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
    text.split_whitespace().map(str::to_string).collect()
}

pub fn preset_command_line(preset: &PresetItem) -> String {
    let mut parts = Vec::with_capacity(1 + preset.args.len());
    parts.push(preset.command.as_str());
    parts.extend(preset.args.iter().map(String::as_str));
    parts.join(" ").trim().to_string()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PresetField {
    Id,
    Name,
    Command,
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
    out.insert("type".into(), json!("acp"));
    let description = draft.description.trim();
    if !description.is_empty() {
        out.insert("description".into(), json!(description));
    }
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
    draft.id.trim() != baseline.id.trim()
        || draft.name.trim() != baseline.name.trim()
        || draft.description.trim() != baseline.description.trim()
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
        || draft.allow_in_band_fallback != baseline.allow_in_band_fallback
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AccountRuntimeStatus, GroupPolicyConfig};
    use std::collections::BTreeMap;

    fn acp() -> PresetItem {
        let mut env = BTreeMap::new();
        env.insert("OLLAMA_HOST".into(), "http://127.0.0.1:11434".into());
        PresetItem {
            id: "opencode".into(),
            brand: "opencode".into(),
            builtin: true,
            name: "OpenCode".into(),
            r#type: "acp".into(),
            description: Some("OpenCode harness".into()),
            command: "opencode".into(),
            args: vec!["acp".into()],
            model: Some("mock/allowed".into()),
            cwd: Some("/tmp/work".into()),
            env: Some(env),
            pass_env: vec!["OPENAI_API_KEY".into(), "GEMINI_API_KEY".into()],
            idle_timeout_ms: Some(45_000),
            total_timeout_ms: Some(180_000),
            allow_in_band_fallback: false,
            ..PresetItem::default()
        }
    }

    fn account(id: &str, preset_id: &str) -> AccountItem {
        AccountItem {
            id: id.into(),
            label: id.into(),
            api_base: "https://api.example.com".into(),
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
    fn preset_usage_counts_group_by_preset_id() {
        let accounts = vec![
            account("a", "opencode-acp"),
            account("b", "opencode-acp"),
            account("c", "antigravity-acp"),
        ];
        let usage = count_preset_usage(&accounts);
        assert_eq!(usage.get("opencode-acp"), Some(&2));
        assert_eq!(usage.get("antigravity-acp"), Some(&1));
        assert_eq!(preset_usage_count(&accounts, "opencode-acp"), 2);
        assert_eq!(preset_usage_count(&accounts, "missing"), 0);
    }

    #[test]
    fn env_lines_pass_env_and_args_parse() {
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
    }

    #[test]
    fn draft_round_trips_acp() {
        let draft = preset_to_draft(&acp());
        assert_eq!(draft.command, "opencode");
        assert_eq!(draft.args, "acp");
        assert_eq!(draft.acp_model, "mock/allowed");
        assert_eq!(draft.pass_env, "OPENAI_API_KEY, GEMINI_API_KEY");
        assert_eq!(draft.extra_env, "OLLAMA_HOST=http://127.0.0.1:11434");
        assert!(!preset_draft_dirty(&draft, &preset_to_draft(&acp())));

        let mut blank = acp();
        blank.model = None;
        let blank_model = preset_to_draft(&blank);
        assert_eq!(blank_model.acp_model, "");
        assert!(build_preset_payload(&blank_model).get("model").is_none());
    }

    #[test]
    fn empty_fields_are_rejected() {
        let empty = empty_preset_draft();
        assert_eq!(
            preset_errors(&empty)
                .into_iter()
                .map(|entry| entry.field)
                .collect::<Vec<_>>(),
            vec![PresetField::Id, PresetField::Name, PresetField::Command]
        );
        let bad_timeout = PresetDraft {
            id: "ok".into(),
            name: "Ok".into(),
            command: "opencode".into(),
            idle_timeout_ms: 0,
            ..empty_preset_draft()
        };
        assert_eq!(
            preset_errors(&bad_timeout)
                .into_iter()
                .map(|entry| entry.field)
                .collect::<Vec<_>>(),
            vec![PresetField::Timeout]
        );
    }

    #[test]
    fn payload_serializes_acp_fields() {
        let acp_payload = build_preset_payload(&preset_to_draft(&acp()));
        assert_eq!(acp_payload["type"], "acp");
        assert_eq!(acp_payload["args"], json!(["acp"]));
        assert_eq!(acp_payload["model"], "mock/allowed");
        assert_eq!(
            acp_payload["passEnv"],
            json!(["OPENAI_API_KEY", "GEMINI_API_KEY"])
        );
        assert_eq!(acp_payload["env"]["OLLAMA_HOST"], "http://127.0.0.1:11434");
    }

    #[test]
    fn dirty_comparison_ignores_formatting_but_catches_edits() {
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
        assert_eq!(build_preset_payload(&model_changed)["model"], "other/model");
    }

    #[test]
    fn duplicating_preset_creates_free_id() {
        let copy = copy_preset_draft(&acp(), &["opencode"]);
        assert_eq!(copy.id, "opencode-copy");
        assert_eq!(copy.name, "OpenCode (copy)");
        assert_eq!(copy.command, acp().command);

        let second = copy_preset_draft(&acp(), &["opencode", "opencode-copy"]);
        assert_eq!(second.id, "opencode-copy-2");
    }
}
