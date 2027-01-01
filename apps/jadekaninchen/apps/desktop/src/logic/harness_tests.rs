use super::*;
use crate::model::{HarnessCapabilities, HarnessProbeReport};

fn profile(id: &str, brand: &str, builtin: bool, name: &str) -> PresetItem {
    PresetItem {
        id: id.into(),
        brand: brand.into(),
        builtin,
        name: name.into(),
        command: if brand == "custom" {
            "my-cli".into()
        } else {
            brand.into()
        },
        args: vec![],
        ..PresetItem::default()
    }
}

fn probe(id: &str, brand: &str, availability: &str) -> HarnessProbeReport {
    HarnessProbeReport {
        brand: brand.into(),
        profile_id: id.into(),
        availability: availability.into(),
        ..HarnessProbeReport::default()
    }
}

#[test]
fn partition_onboarding_groups_ready_first_and_picks_smart_default() {
    let profiles = vec![
        profile("opencode", "opencode", true, "OpenCode"),
        profile("dsh", "dsh", true, "DeepSeek Harness"),
        profile("codex", "codex", true, "Codex"),
        profile("antigravity", "antigravity", true, "Antigravity"),
    ];
    let mut probes = BTreeMap::new();
    probes.insert(
        "opencode".into(),
        probe("opencode", "opencode", "not_installed"),
    );
    probes.insert("dsh".into(), probe("dsh", "dsh", "ready"));
    probes.insert("codex".into(), probe("codex", "codex", "needs_auth"));
    probes.insert(
        "antigravity".into(),
        probe("antigravity", "antigravity", "ready"),
    );

    let (ready, setup) = partition_onboarding_profiles(&profiles, &probes);
    let ready_ids: Vec<&str> = ready.iter().map(|p| p.id.as_str()).collect();
    let setup_ids: Vec<&str> = setup.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ready_ids, vec!["dsh", "antigravity"]);
    assert_eq!(setup_ids, vec!["codex", "opencode"]);
    assert_eq!(
        smart_default_onboarding_profile(&profiles, &probes, "opencode").as_deref(),
        Some("dsh")
    );

    // When nothing is ready, prefer installed (needs_auth/outdated) over not_installed.
    probes.insert("dsh".into(), probe("dsh", "dsh", "not_installed"));
    probes.insert(
        "antigravity".into(),
        probe("antigravity", "antigravity", "not_installed"),
    );
    assert_eq!(
        smart_default_onboarding_profile(&profiles, &probes, "opencode").as_deref(),
        Some("codex")
    );

    // When nothing is installed, fall back to opencode.
    probes.insert("codex".into(), probe("codex", "codex", "not_installed"));
    assert_eq!(
        smart_default_onboarding_profile(&profiles, &probes, "codex").as_deref(),
        Some("opencode")
    );
}

#[test]
fn partition_workspace_keeps_canonical_builtin_order_and_sorts_custom() {
    let profiles = vec![
        profile("zeta", "custom", false, "Zeta CLI"),
        profile("antigravity", "antigravity", true, "Antigravity"),
        profile("alpha", "opencode", false, "Alpha OpenCode"),
        profile("opencode", "opencode", true, "OpenCode"),
        profile("claude", "claude", true, "Claude Agent"),
        profile("codex", "codex", true, "Codex"),
        profile("dsh", "dsh", true, "DeepSeek Harness"),
    ];
    let (builtins, customs) = partition_workspace_profiles(&profiles);
    let b_ids: Vec<&str> = builtins.iter().map(|p| p.id.as_str()).collect();
    let c_ids: Vec<&str> = customs.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(
        b_ids,
        vec!["opencode", "dsh", "codex", "claude", "antigravity"]
    );
    assert_eq!(c_ids, vec!["alpha", "zeta"]);
}

#[test]
fn brand_placeholders_icons_and_remediation_commands_match_contract() {
    assert_eq!(brand_model_placeholder("opencode"), "openai/gpt-5");
    assert_eq!(
        brand_model_placeholder("dsh"),
        "deepseek-official/deepseek-chat"
    );
    assert_eq!(brand_model_placeholder("codex"), "gpt-5.3-codex");
    assert_eq!(brand_model_placeholder("claude"), "sonnet");
    assert_eq!(brand_model_placeholder("antigravity"), "gemini-2.5-pro");
    assert_eq!(brand_icon_name("opencode"), "brand-opencode");
    assert_eq!(brand_icon_name("dsh"), "brand-dsh");
    assert_eq!(brand_icon_name("codex"), "brand-codex");
    assert_eq!(brand_icon_name("claude"), "brand-claude");
    assert_eq!(brand_icon_name("antigravity"), "brand-antigravity");
    assert_eq!(brand_icon_name("custom"), "brand-custom");

    assert_eq!(
        remediation_command(None, None, "needs_auth", "claude").as_deref(),
        Some("claude auth login --console")
    );
    assert_eq!(
        remediation_command(None, None, "needs_auth", "codex").as_deref(),
        Some("codex login")
    );
    assert_eq!(
        remediation_command(None, None, "needs_auth", "antigravity").as_deref(),
        Some("agy login")
    );
    assert_eq!(
        remediation_command(None, None, "needs_auth", "dsh").as_deref(),
        Some("dsh web")
    );
    assert_eq!(
        remediation_command(None, None, "not_installed", "codex").as_deref(),
        Some("npm install -g @openai/codex")
    );
}

#[test]
fn pass_env_chips_toggle_cleanly_without_duplicates() {
    let initial = "OPENAI_API_KEY, DEEPSEEK_API_KEY";
    assert!(has_pass_env_var(initial, "OPENAI_API_KEY"));
    assert!(!has_pass_env_var(initial, "ANTHROPIC_API_KEY"));
    let added = toggle_pass_env_var(initial, "ANTHROPIC_API_KEY");
    assert_eq!(added, "OPENAI_API_KEY, DEEPSEEK_API_KEY, ANTHROPIC_API_KEY");
    let removed = toggle_pass_env_var(&added, "OPENAI_API_KEY");
    assert_eq!(removed, "DEEPSEEK_API_KEY, ANTHROPIC_API_KEY");
}

#[test]
fn effective_effort_prefers_model_specific_efforts_then_brand_capabilities() {
    let models = vec![
        HarnessModelOption {
            id: "gpt-5.3-codex".into(),
            display_name: "GPT-5.3 Codex".into(),
            provider: Some("openai".into()),
            is_default: true,
            efforts: vec![
                HarnessEffortOption {
                    value: "low".into(),
                    label: "Low".into(),
                    description: None,
                },
                HarnessEffortOption {
                    value: "xhigh".into(),
                    label: "Extra high".into(),
                    description: None,
                },
            ],
            default_effort: Some("low".into()),
        },
        HarnessModelOption {
            id: "no-effort-model".into(),
            display_name: "Plain".into(),
            provider: None,
            is_default: false,
            efforts: vec![],
            default_effort: None,
        },
    ];
    let meta = HarnessBrandMeta {
        brand: "codex".into(),
        capabilities: HarnessCapabilities {
            supports_effort: true,
            effort_levels: vec!["low".into(), "medium".into(), "high".into()],
            ..Default::default()
        },
        ..Default::default()
    };

    let from_model = effective_effort_options("gpt-5.3-codex", &models, Some(&meta));
    assert_eq!(
        from_model
            .iter()
            .map(|e| e.value.as_str())
            .collect::<Vec<_>>(),
        vec!["low", "xhigh"]
    );

    let from_brand = effective_effort_options("no-effort-model", &models, Some(&meta));
    assert_eq!(
        from_brand
            .iter()
            .map(|e| e.value.as_str())
            .collect::<Vec<_>>(),
        vec!["low", "medium", "high"]
    );

    let no_support = HarnessBrandMeta {
        brand: "custom".into(),
        capabilities: HarnessCapabilities {
            supports_effort: false,
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(effective_effort_options("other", &[], Some(&no_support)).is_empty());
}

#[test]
fn draft_payload_and_dirty_check_handle_brand_options_and_overrides() {
    let mut dsh = profile("dsh", "dsh", true, "DeepSeek Harness");
    dsh.command = "dsh".into();
    dsh.args = vec!["--profile".into(), "acp".into()];
    dsh.brand_options.insert("profile".into(), json!("acp"));
    let baseline = draft_from_profile(&dsh);
    assert!(!harness_draft_dirty(&baseline, &baseline));

    let mut edited = baseline.clone();
    edited.model = "deepseek-official/deepseek-chat".into();
    edited.effort = "high".into();
    edited.dsh_home = "C:\\Users\\demo\\.dsh".into();
    assert!(harness_draft_dirty(&edited, &baseline));

    let meta = HarnessBrandMeta {
        brand: "dsh".into(),
        default_command: "dsh".into(),
        default_args: vec!["--profile".into(), "acp".into()],
        ..Default::default()
    };
    let payload = build_harness_profile_payload(&edited, Some(&meta));
    assert_eq!(payload["brand"], "dsh");
    assert_eq!(payload["model"], "deepseek-official/deepseek-chat");
    assert_eq!(payload["effort"], "high");
    assert_eq!(payload["brandOptions"]["profile"], "acp");
    assert_eq!(payload["brandOptions"]["dshHome"], "C:\\Users\\demo\\.dsh");
    assert!(payload["commandOverride"].is_null());

    // Custom draft requires command.
    let custom = new_custom_draft(&["custom-acp"]);
    assert_eq!(custom.id, "custom-acp-2");
    assert!(validate_harness_draft(&custom)
        .iter()
        .any(|e| e.field == HarnessField::Command));
}
