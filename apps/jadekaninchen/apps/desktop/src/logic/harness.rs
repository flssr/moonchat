//! Pure harness brand grouping, default selection, draft validation, payload
//! construction, and remediation/effort derivations.

use crate::logic::preset::{parse_args, parse_env_lines, parse_pass_env};
use crate::model::{
    HarnessBrandMeta, HarnessEffortOption, HarnessModelOption, HarnessProbeReport,
    HarnessRemediation, PresetItem,
};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub use crate::model::DEFAULT_HARNESS_ID;
pub const BUILTIN_BRAND_ORDER: [&str; 5] = ["opencode", "dsh", "codex", "claude", "antigravity"];
pub const OPENCODE_PASS_ENV_CHIPS: [&str; 6] = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "DEEPSEEK_API_KEY",
    "GEMINI_API_KEY",
    "OPENROUTER_API_KEY",
    "OLLAMA_HOST",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AvailabilityTone {
    Success,
    Warn,
    Danger,
    Neutral,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HarnessField {
    Id,
    Name,
    Command,
    Timeout,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HarnessFieldError {
    pub field: HarnessField,
    pub message_key: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HarnessDraft {
    pub id: String,
    pub brand: String,
    pub builtin: bool,
    pub name: String,
    pub description: String,
    pub model: String,
    pub effort: String,
    pub dsh_profile: String,
    pub dsh_home: String,
    pub codex_home: String,
    pub command_override: String,
    pub args_override: String,
    pub cwd: String,
    pub pass_env: String,
    pub extra_env: String,
    pub idle_timeout_ms: i64,
    pub total_timeout_ms: i64,
    pub allow_in_band_fallback: bool,
}

impl Default for HarnessDraft {
    fn default() -> Self {
        Self {
            id: String::new(),
            brand: "custom".into(),
            builtin: false,
            name: String::new(),
            description: String::new(),
            model: String::new(),
            effort: String::new(),
            dsh_profile: "acp".into(),
            dsh_home: String::new(),
            codex_home: String::new(),
            command_override: String::new(),
            args_override: String::new(),
            cwd: String::new(),
            pass_env: String::new(),
            extra_env: String::new(),
            idle_timeout_ms: 45_000,
            total_timeout_ms: 180_000,
            allow_in_band_fallback: false,
        }
    }
}

pub fn is_builtin_brand(brand: &str) -> bool {
    BUILTIN_BRAND_ORDER.contains(&brand.trim())
}

pub fn normalize_brand(profile: &PresetItem) -> String {
    let explicit = profile.brand.trim().to_ascii_lowercase();
    if is_builtin_brand(&explicit) || explicit == "custom" {
        return explicit;
    }
    let id = profile.id.trim().to_ascii_lowercase();
    if is_builtin_brand(&id) {
        return id;
    }
    let cmd = profile.command.trim().to_ascii_lowercase();
    if cmd.contains("opencode") {
        "opencode".into()
    } else if cmd == "dsh" || cmd.ends_with("/dsh") || cmd.ends_with("\\dsh.cmd") {
        "dsh".into()
    } else if cmd.contains("codex") {
        "codex".into()
    } else if cmd == "claude" {
        "claude".into()
    } else if cmd == "agy" || cmd.contains("antigravity") {
        "antigravity".into()
    } else {
        "custom".into()
    }
}

pub fn is_builtin_profile(profile: &PresetItem) -> bool {
    profile.builtin || is_builtin_brand(&profile.id)
}

pub fn brand_icon_name(brand: &str) -> &'static str {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => "brand-opencode",
        "dsh" => "brand-dsh",
        "codex" => "brand-codex",
        "claude" => "brand-claude",
        "antigravity" => "brand-antigravity",
        _ => "brand-custom",
    }
}

pub fn brand_display_name(brand: &str) -> &'static str {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => "OpenCode",
        "dsh" => "DeepSeek Harness",
        "codex" => "Codex",
        "claude" => "Claude Agent",
        "antigravity" => "Antigravity",
        _ => "Custom ACP",
    }
}

pub fn brand_model_placeholder(brand: &str) -> &'static str {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => "openai/gpt-5",
        "dsh" => "deepseek-official/deepseek-chat",
        "codex" => "gpt-5.3-codex",
        "claude" => "sonnet",
        "antigravity" => "gemini-2.5-pro",
        _ => "model-id",
    }
}

pub fn default_login_command(brand: &str) -> Option<&'static str> {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => Some("opencode auth login"),
        "dsh" => Some("dsh web"),
        "codex" => Some("codex login"),
        "claude" => Some("claude auth login --console"),
        "antigravity" => Some("agy login"),
        _ => None,
    }
}

pub fn default_install_command(brand: &str) -> Option<&'static str> {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => Some("npm install -g opencode-ai"),
        "codex" => Some("npm install -g @openai/codex"),
        "claude" => Some("npm install -g @anthropic-ai/claude-code"),
        _ => None,
    }
}

pub fn default_docs_url(brand: &str) -> Option<&'static str> {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => Some("https://opencode.ai/docs"),
        "dsh" => Some("https://platform.deepseek.com"),
        "codex" => Some("https://developers.openai.com/codex"),
        "claude" => Some("https://code.claude.com/docs/en/authentication"),
        "antigravity" => Some("https://antigravity.google"),
        _ => None,
    }
}

pub fn brand_description_key(brand: &str) -> &'static str {
    match brand.trim().to_ascii_lowercase().as_str() {
        "opencode" => "harnessBrandDescOpencode",
        "dsh" => "harnessBrandDescDsh",
        "codex" => "harnessBrandDescCodex",
        "claude" => "harnessBrandDescClaude",
        "antigravity" => "harnessBrandDescAntigravity",
        _ => "harnessBrandDescCustom",
    }
}

pub fn remediation_docs_url<'a>(
    remediation: Option<&'a HarnessRemediation>,
    brand_meta: Option<&'a HarnessBrandMeta>,
    brand: &str,
) -> Option<&'a str> {
    remediation
        .and_then(|r| r.docs_url.as_deref())
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .or_else(|| {
            brand_meta
                .and_then(|m| m.docs_url.as_deref())
                .map(str::trim)
                .filter(|u| !u.is_empty())
        })
        .or_else(|| default_docs_url(brand))
}

pub fn availability_rank(availability: &str) -> u8 {
    match availability.trim() {
        "ready" => 0,
        "unverified" => 1,
        "needs_auth" => 2,
        "outdated" => 3,
        "failed" => 4,
        "not_installed" => 5,
        "error" => 6,
        _ => 7,
    }
}

pub fn availability_label_key(availability: &str) -> &'static str {
    match availability.trim() {
        "ready" => "harnessStatusReady",
        "unverified" => "harnessStatusUnverified",
        "failed" => "harnessStatusFailed",
        "needs_auth" => "harnessStatusNeedsAuth",
        "not_installed" => "harnessStatusNotInstalled",
        "outdated" => "harnessStatusOutdated",
        "error" => "harnessStatusError",
        _ => "harnessStatusUnknown",
    }
}

pub fn availability_tone(availability: &str) -> AvailabilityTone {
    match availability.trim() {
        "ready" => AvailabilityTone::Success,
        "unverified" | "needs_auth" | "outdated" => AvailabilityTone::Warn,
        "failed" | "error" => AvailabilityTone::Danger,
        _ => AvailabilityTone::Neutral,
    }
}

fn brand_order_index(brand: &str) -> usize {
    BUILTIN_BRAND_ORDER
        .iter()
        .position(|item| *item == brand)
        .unwrap_or(BUILTIN_BRAND_ORDER.len())
}

pub fn partition_workspace_profiles(
    profiles: &[PresetItem],
) -> (Vec<&PresetItem>, Vec<&PresetItem>) {
    let mut builtins: Vec<&PresetItem> = Vec::new();
    let mut customs: Vec<&PresetItem> = Vec::new();
    for profile in profiles {
        if is_builtin_profile(profile) {
            builtins.push(profile);
        } else {
            customs.push(profile);
        }
    }
    builtins.sort_by(|a, b| {
        brand_order_index(&normalize_brand(a))
            .cmp(&brand_order_index(&normalize_brand(b)))
            .then_with(|| a.id.cmp(&b.id))
    });
    customs.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    (builtins, customs)
}

pub fn partition_onboarding_profiles<'a>(
    profiles: &'a [PresetItem],
    probes: &BTreeMap<String, HarnessProbeReport>,
) -> (Vec<&'a PresetItem>, Vec<&'a PresetItem>) {
    let mut ready = Vec::new();
    let mut setup = Vec::new();
    for profile in profiles {
        let is_ready = crate::logic::engine_status::harness_probe_verified(probes.get(&profile.id));
        if is_ready {
            ready.push(profile);
        } else {
            setup.push(profile);
        }
    }
    let sort_key = |profile: &PresetItem| {
        let avail = probes
            .get(&profile.id)
            .map(|r| availability_rank(crate::logic::engine_status::probe_availability(r)))
            .unwrap_or(7);
        let builtin_rank = if is_builtin_profile(profile) {
            0u8
        } else {
            1u8
        };
        (
            avail,
            builtin_rank,
            brand_order_index(&normalize_brand(profile)),
            profile.id.clone(),
        )
    };
    ready.sort_by_key(|p| sort_key(p));
    setup.sort_by_key(|p| sort_key(p));
    (ready, setup)
}

/// Picks the smartest default harness during onboarding: first ready profile
/// (canonical builtin order), then first installed profile, then `opencode`,
/// then config default or first profile.
pub fn smart_default_onboarding_profile(
    profiles: &[PresetItem],
    probes: &BTreeMap<String, HarnessProbeReport>,
    config_default: &str,
) -> Option<String> {
    if profiles.is_empty() {
        return None;
    }
    let (ready, setup) = partition_onboarding_profiles(profiles, probes);
    if let Some(first_ready) = ready.first() {
        return Some(first_ready.id.clone());
    }
    if let Some(unverified) = setup.iter().find(|p| {
        probes
            .get(&p.id)
            .is_some_and(|r| crate::logic::engine_status::probe_availability(r) == "unverified")
    }) {
        return Some(unverified.id.clone());
    }
    if let Some(installed) = setup.iter().find(|p| {
        probes.get(&p.id).is_some_and(|r| {
            matches!(
                crate::logic::engine_status::probe_availability(r),
                "needs_auth" | "outdated"
            )
        })
    }) {
        return Some(installed.id.clone());
    }
    if profiles.iter().any(|p| p.id == DEFAULT_HARNESS_ID) {
        return Some(DEFAULT_HARNESS_ID.to_string());
    }
    if profiles.iter().any(|p| p.id == config_default) {
        return Some(config_default.to_string());
    }
    profiles.first().map(|p| p.id.clone())
}

pub fn remediation_command(
    remediation: Option<&HarnessRemediation>,
    brand_meta: Option<&HarnessBrandMeta>,
    availability: &str,
    brand: &str,
) -> Option<String> {
    if let Some(rem) = remediation {
        match availability {
            "needs_auth" => {
                if let Some(cmd) = rem
                    .login_command
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                {
                    return Some(cmd.trim().to_string());
                }
            }
            "not_installed" | "outdated" => {
                if let Some(cmd) = rem
                    .install_command
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                {
                    return Some(cmd.trim().to_string());
                }
            }
            _ => {}
        }
        if let Some(cmd) = rem
            .login_command
            .as_deref()
            .or(rem.install_command.as_deref())
            .filter(|s| !s.trim().is_empty())
        {
            return Some(cmd.trim().to_string());
        }
    }
    match availability {
        "needs_auth" => brand_meta
            .and_then(|m| m.login_command.as_deref())
            .or_else(|| default_login_command(brand))
            .map(str::to_string),
        "not_installed" | "outdated" => brand_meta
            .and_then(|m| m.install_command.as_deref())
            .or_else(|| default_install_command(brand))
            .map(str::to_string),
        _ => None,
    }
}

pub fn effective_effort_options(
    selected_model: &str,
    models: &[HarnessModelOption],
    brand_meta: Option<&HarnessBrandMeta>,
) -> Vec<HarnessEffortOption> {
    let trimmed = selected_model.trim();
    if !trimmed.is_empty() {
        if let Some(found) = models.iter().find(|m| m.id == trimmed) {
            if !found.efforts.is_empty() {
                return found.efforts.clone();
            }
        }
    } else if let Some(default_model) = models.iter().find(|m| m.is_default) {
        if !default_model.efforts.is_empty() {
            return default_model.efforts.clone();
        }
    }
    let Some(meta) = brand_meta else {
        return Vec::new();
    };
    if !meta.capabilities.supports_effort || meta.capabilities.effort_levels.is_empty() {
        return Vec::new();
    }
    meta.capabilities
        .effort_levels
        .iter()
        .filter(|level| level.as_str() != "default")
        .map(|level| HarnessEffortOption {
            value: level.clone(),
            label: effort_display_label(level),
            description: None,
        })
        .collect()
}

pub fn effort_display_label(level: &str) -> String {
    match level.trim().to_ascii_lowercase().as_str() {
        "none" => "None".into(),
        "minimal" => "Minimal".into(),
        "low" => "Low".into(),
        "medium" => "Medium".into(),
        "high" => "High".into(),
        "xhigh" => "XHigh".into(),
        "max" => "Max".into(),
        other => other.to_string(),
    }
}

pub fn read_brand_option_str(profile: &PresetItem, key: &str) -> String {
    profile
        .brand_options
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

pub fn draft_from_profile(profile: &PresetItem) -> HarnessDraft {
    let brand = normalize_brand(profile);
    let builtin = is_builtin_profile(profile);
    let dsh_profile = {
        let raw = read_brand_option_str(profile, "profile");
        if raw.is_empty() {
            "acp".to_string()
        } else {
            raw
        }
    };
    let command_override = if builtin {
        profile.command_override.clone().unwrap_or_default()
    } else {
        profile
            .command_override
            .clone()
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| profile.command.clone())
    };
    let args_override = if builtin {
        profile
            .args_override
            .as_ref()
            .map(|items| items.join(" "))
            .unwrap_or_default()
    } else {
        profile
            .args_override
            .as_ref()
            .map(|items| items.join(" "))
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| profile.args.join(" "))
    };
    HarnessDraft {
        id: profile.id.clone(),
        brand,
        builtin,
        name: profile.name.clone(),
        description: profile.description.clone().unwrap_or_default(),
        model: profile.model.clone().unwrap_or_default(),
        effort: profile.effort.clone().unwrap_or_default(),
        dsh_profile,
        dsh_home: read_brand_option_str(profile, "dshHome"),
        codex_home: read_brand_option_str(profile, "codexHome"),
        command_override,
        args_override,
        cwd: profile.cwd.clone().unwrap_or_default(),
        pass_env: profile.pass_env.join(", "),
        extra_env: profile
            .env
            .as_ref()
            .map(|env| {
                env.iter()
                    .map(|(k, v)| format!("{k}={v}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default(),
        idle_timeout_ms: profile.idle_timeout_ms.unwrap_or(45_000) as i64,
        total_timeout_ms: profile.total_timeout_ms.unwrap_or(180_000) as i64,
        allow_in_band_fallback: profile.allow_in_band_fallback,
    }
}

pub fn next_free_id<S: AsRef<str>>(base: &str, existing_ids: &[S]) -> String {
    let mut candidate = base.to_string();
    let mut n = 2usize;
    while existing_ids
        .iter()
        .any(|existing| existing.as_ref() == candidate)
    {
        candidate = format!("{base}-{n}");
        n += 1;
    }
    candidate
}

pub fn new_custom_draft<S: AsRef<str>>(existing_ids: &[S]) -> HarnessDraft {
    let id = next_free_id("custom-acp", existing_ids);
    HarnessDraft {
        id,
        brand: "custom".into(),
        builtin: false,
        name: "Custom ACP".into(),
        ..HarnessDraft::default()
    }
}

pub fn duplicate_profile_draft<S: AsRef<str>>(
    profile: &PresetItem,
    existing_ids: &[S],
) -> HarnessDraft {
    let mut draft = draft_from_profile(profile);
    draft.id = next_free_id(&format!("{}-copy", profile.id), existing_ids);
    draft.builtin = false;
    draft.name = format!("{} (Copy)", profile.name);
    if draft.command_override.trim().is_empty() && !profile.command.trim().is_empty() {
        draft.command_override = profile.command.clone();
    }
    if draft.args_override.trim().is_empty() && !profile.args.is_empty() {
        draft.args_override = profile.args.join(" ");
    }
    draft
}

pub fn validate_harness_draft(draft: &HarnessDraft) -> Vec<HarnessFieldError> {
    let mut errors = Vec::new();
    if draft.id.trim().is_empty() {
        errors.push(HarnessFieldError {
            field: HarnessField::Id,
            message_key: "presetErrId",
        });
    }
    if draft.name.trim().is_empty() {
        errors.push(HarnessFieldError {
            field: HarnessField::Name,
            message_key: "presetErrName",
        });
    }
    if !draft.builtin && draft.brand == "custom" && draft.command_override.trim().is_empty() {
        errors.push(HarnessFieldError {
            field: HarnessField::Command,
            message_key: "presetErrCommand",
        });
    }
    if draft.idle_timeout_ms <= 0 || draft.total_timeout_ms <= 0 {
        errors.push(HarnessFieldError {
            field: HarnessField::Timeout,
            message_key: "presetErrTimeout",
        });
    }
    errors
}

fn same_string_set(left: &[String], right: &[String]) -> bool {
    let mut a = left.to_vec();
    let mut b = right.to_vec();
    a.sort();
    b.sort();
    a == b
}

pub fn harness_draft_dirty(draft: &HarnessDraft, baseline: &HarnessDraft) -> bool {
    draft.id.trim() != baseline.id.trim()
        || draft.brand.trim() != baseline.brand.trim()
        || draft.name.trim() != baseline.name.trim()
        || draft.description.trim() != baseline.description.trim()
        || draft.model.trim() != baseline.model.trim()
        || draft.effort.trim() != baseline.effort.trim()
        || draft.dsh_profile.trim() != baseline.dsh_profile.trim()
        || draft.dsh_home.trim() != baseline.dsh_home.trim()
        || draft.codex_home.trim() != baseline.codex_home.trim()
        || draft.command_override.trim() != baseline.command_override.trim()
        || parse_args(&draft.args_override) != parse_args(&baseline.args_override)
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

pub fn build_harness_profile_payload(
    draft: &HarnessDraft,
    brand_meta: Option<&HarnessBrandMeta>,
) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(draft.id.trim()));
    out.insert("brand".into(), json!(draft.brand.trim()));
    out.insert("name".into(), json!(draft.name.trim()));
    let desc = draft.description.trim();
    if !desc.is_empty() {
        out.insert("description".into(), json!(desc));
    }
    let default_cmd = brand_meta.map(|m| m.default_command.as_str()).unwrap_or("");
    let default_args: Vec<String> = brand_meta
        .map(|m| m.default_args.clone())
        .unwrap_or_default();
    let cmd_override = draft.command_override.trim();
    let args_override = parse_args(&draft.args_override);

    if draft.builtin {
        out.insert("command".into(), json!(default_cmd));
        out.insert("args".into(), json!(default_args));
        if cmd_override.is_empty() {
            out.insert("commandOverride".into(), Value::Null);
        } else {
            out.insert("commandOverride".into(), json!(cmd_override));
        }
        if args_override.is_empty() {
            out.insert("argsOverride".into(), Value::Null);
        } else {
            out.insert("argsOverride".into(), json!(args_override));
        }
    } else {
        let effective_cmd = if cmd_override.is_empty() {
            default_cmd
        } else {
            cmd_override
        };
        let effective_args = if args_override.is_empty() && !default_args.is_empty() {
            default_args
        } else {
            args_override
        };
        out.insert("command".into(), json!(effective_cmd));
        out.insert("args".into(), json!(effective_args));
        out.insert("commandOverride".into(), Value::Null);
        out.insert("argsOverride".into(), Value::Null);
    }

    let model = draft.model.trim();
    if model.is_empty() {
        out.insert("model".into(), Value::Null);
    } else {
        out.insert("model".into(), json!(model));
    }
    let effort = draft.effort.trim();
    if effort.is_empty() {
        out.insert("effort".into(), Value::Null);
    } else {
        out.insert("effort".into(), json!(effort));
    }

    let mut brand_options = Map::new();
    if draft.brand == "dsh" {
        let profile = draft.dsh_profile.trim();
        brand_options.insert(
            "profile".into(),
            json!(if profile.is_empty() { "acp" } else { profile }),
        );
        let dsh_home = draft.dsh_home.trim();
        if !dsh_home.is_empty() {
            brand_options.insert("dshHome".into(), json!(dsh_home));
        }
    } else if draft.brand == "codex" {
        let codex_home = draft.codex_home.trim();
        if !codex_home.is_empty() {
            brand_options.insert("codexHome".into(), json!(codex_home));
        }
    }
    out.insert("brandOptions".into(), Value::Object(brand_options));

    let cwd = draft.cwd.trim();
    if cwd.is_empty() {
        out.insert("cwd".into(), Value::Null);
    } else {
        out.insert("cwd".into(), json!(cwd));
    }
    out.insert("passEnv".into(), json!(parse_pass_env(&draft.pass_env)));
    out.insert("env".into(), json!(parse_env_lines(&draft.extra_env)));
    let idle = if draft.idle_timeout_ms <= 0 {
        45_000
    } else {
        draft.idle_timeout_ms
    };
    let total = if draft.total_timeout_ms <= 0 {
        180_000
    } else {
        draft.total_timeout_ms
    };
    out.insert("idleTimeoutMs".into(), json!(idle));
    out.insert("totalTimeoutMs".into(), json!(total));
    out.insert(
        "allowInBandFallback".into(),
        json!(draft.allow_in_band_fallback),
    );
    Value::Object(out)
}

pub fn has_pass_env_var(pass_env_text: &str, var_name: &str) -> bool {
    parse_pass_env(pass_env_text)
        .iter()
        .any(|item| item == var_name)
}

pub fn toggle_pass_env_var(pass_env_text: &str, var_name: &str) -> String {
    let mut vars = parse_pass_env(pass_env_text);
    if let Some(pos) = vars.iter().position(|item| item == var_name) {
        vars.remove(pos);
    } else {
        vars.push(var_name.to_string());
    }
    vars.join(", ")
}

#[cfg(test)]
#[path = "harness_tests.rs"]
mod tests;
