//! Deterministic demo data for every headless scene so visual and interaction
//! checks never depend on a running daemon.

use crate::forms::*;
use crate::model::*;
use crate::state::*;
use serde_json::json;
use std::collections::BTreeMap;

fn sample_account() -> AccountItem {
    AccountItem {
        id: "acc-rabbit".into(),
        label: "玉兔一号".into(),
        api_base: default_api_base().into(),
        preset_id: "opencode".into(),
        harness_brand: Some("opencode".into()),
        enabled: true,
        persona: Some("default".into()),
        group_policy: GroupPolicyConfig {
            require_mention_or_reply: true,
            allowed_room_ids: vec!["10001".into(), "10002".into()],
            ignore_sender_ids: vec!["900001".into()],
            max_consecutive_auto_replies: 3,
            cooldown_ms: 300_000,
            ..GroupPolicyConfig::default()
        },
        created_at: "2026-12-01T00:00:00Z".into(),
        updated_at: "2026-12-19T00:00:00Z".into(),
        has_account_key: true,
        runtime: AccountRuntimeStatus {
            id: "acc-rabbit".into(),
            label: "玉兔一号".into(),
            preset_id: "opencode".into(),
            harness_brand: Some("opencode".into()),
            active_model: Some("openai/gpt-5".into()),
            active_effort: Some("high".into()),
            running: true,
            sync_state: "LIVE".into(),
            platform_account_id: Some("10240001".into()),
            display_name: Some("玉兔一号".into()),
            first_reply_at: Some("2026-12-19T09:30:05Z".into()),
            started_at: Some("2026-12-19T08:00:00Z".into()),
            stats: Some(CoordinatorStats {
                inbound_received: 42,
                outbound_sent: 17,
                ..CoordinatorStats::default()
            }),
            ..AccountRuntimeStatus::default()
        },
        ..AccountItem::default()
    }
}

fn sample_harness_brands() -> Vec<HarnessBrandMeta> {
    vec![
        HarnessBrandMeta {
            brand: "opencode".into(),
            display_name: "OpenCode".into(),
            description:
                "Open-source multi-provider harness (DeepSeek, OpenAI, Anthropic, Gemini, Ollama)."
                    .into(),
            transport: "acp".into(),
            default_command: "opencode".into(),
            default_args: vec!["acp".into()],
            default_pass_env: vec![
                "OPENAI_API_KEY".into(),
                "ANTHROPIC_API_KEY".into(),
                "DEEPSEEK_API_KEY".into(),
                "GEMINI_API_KEY".into(),
                "OPENROUTER_API_KEY".into(),
                "OLLAMA_HOST".into(),
            ],
            model_placeholder: "openai/gpt-5".into(),
            min_version: Some("1.18.31".into()),
            install_command: Some("npm install -g opencode-ai".into()),
            login_command: Some("opencode auth login".into()),
            docs_url: Some("https://opencode.ai/docs".into()),
            capabilities: HarnessCapabilities {
                model_discovery: "hybrid".into(),
                supports_effort: true,
                effort_levels: vec![
                    "default".into(),
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                ],
                supports_profile: false,
                supports_custom_cwd: true,
                auth_modes: vec!["api_key".into(), "cli_login".into()],
            },
        },
        HarnessBrandMeta {
            brand: "dsh".into(),
            display_name: "DeepSeek Harness".into(),
            description: "Official DeepSeek Agent Harness with built-in ACP profile.".into(),
            transport: "acp".into(),
            default_command: "dsh".into(),
            default_args: vec!["--profile".into(), "acp".into()],
            default_pass_env: vec!["DEEPSEEK_API_KEY".into(), "DSH_HOME".into()],
            model_placeholder: "deepseek-official/deepseek-chat".into(),
            min_version: Some("0.2.0".into()),
            install_command: None,
            login_command: Some("dsh web".into()),
            docs_url: Some("https://platform.deepseek.com".into()),
            capabilities: HarnessCapabilities {
                model_discovery: "session".into(),
                supports_effort: true,
                effort_levels: vec![
                    "default".into(),
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                ],
                supports_profile: true,
                supports_custom_cwd: true,
                auth_modes: vec!["cli_login".into(), "api_key".into(), "local_config".into()],
            },
        },
        HarnessBrandMeta {
            brand: "codex".into(),
            display_name: "Codex".into(),
            description: "OpenAI Codex via native codex app-server JSON-RPC.".into(),
            transport: "codex-app-server".into(),
            default_command: "codex".into(),
            default_args: vec!["app-server".into()],
            default_pass_env: vec![
                "OPENAI_API_KEY".into(),
                "CODEX_API_KEY".into(),
                "CODEX_HOME".into(),
            ],
            model_placeholder: "gpt-5.3-codex".into(),
            min_version: None,
            install_command: Some("npm install -g @openai/codex".into()),
            login_command: Some("codex login".into()),
            docs_url: Some("https://developers.openai.com/codex/cli".into()),
            capabilities: HarnessCapabilities {
                model_discovery: "session".into(),
                supports_effort: true,
                effort_levels: vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()],
                supports_profile: false,
                supports_custom_cwd: true,
                auth_modes: vec!["cli_login".into(), "api_key".into()],
            },
        },
        HarnessBrandMeta {
            brand: "claude".into(),
            display_name: "Claude Agent".into(),
            description: "Runs the locally installed Claude Code CLI.".into(),
            transport: "claude-stream-json".into(),
            default_command: "claude".into(),
            default_args: vec!["-p".into()],
            default_pass_env: vec!["ANTHROPIC_API_KEY".into()],
            model_placeholder: "sonnet".into(),
            min_version: Some("2.1.200".into()),
            install_command: Some("npm install -g @anthropic-ai/claude-code".into()),
            login_command: Some("claude auth login --console".into()),
            docs_url: Some("https://code.claude.com/docs/en/authentication".into()),
            capabilities: HarnessCapabilities {
                model_discovery: "session".into(),
                supports_effort: true,
                effort_levels: ["low", "medium", "high", "xhigh", "max"]
                    .map(String::from)
                    .to_vec(),
                supports_profile: false,
                supports_custom_cwd: true,
                auth_modes: vec!["api_key".into(), "cli_login".into()],
            },
        },
        HarnessBrandMeta {
            brand: "antigravity".into(),
            display_name: "Antigravity".into(),
            description: "Google Antigravity agent via agy acp.".into(),
            transport: "acp".into(),
            default_command: "agy".into(),
            default_args: vec!["acp".into()],
            default_pass_env: vec![],
            model_placeholder: "gemini-2.5-pro".into(),
            min_version: Some("1.5.15".into()),
            install_command: None,
            login_command: Some("agy login".into()),
            docs_url: Some("https://antigravity.google".into()),
            capabilities: HarnessCapabilities {
                model_discovery: "session".into(),
                supports_effort: true,
                effort_levels: vec![
                    "none".into(),
                    "minimal".into(),
                    "low".into(),
                    "medium".into(),
                    "high".into(),
                    "max".into(),
                ],
                supports_profile: false,
                supports_custom_cwd: true,
                auth_modes: vec!["cli_login".into()],
            },
        },
    ]
}

fn sample_presets() -> Vec<PresetItem> {
    let mut dsh_opts = BTreeMap::new();
    dsh_opts.insert("profile".into(), json!("acp"));
    vec![
        PresetItem {
            id: "opencode".into(),
            brand: "opencode".into(),
            builtin: true,
            name: "OpenCode".into(),
            r#type: "acp".into(),
            description: Some("Open-source multi-provider harness".into()),
            command: "opencode".into(),
            args: vec!["acp".into()],
            model: Some("openai/gpt-5".into()),
            effort: Some("high".into()),
            pass_env: vec!["OPENAI_API_KEY".into(), "DEEPSEEK_API_KEY".into()],
            ..PresetItem::default()
        },
        PresetItem {
            id: "dsh".into(),
            brand: "dsh".into(),
            builtin: true,
            name: "DeepSeek Harness".into(),
            r#type: "acp".into(),
            description: Some("Official DeepSeek Agent Harness".into()),
            command: "dsh".into(),
            args: vec!["--profile".into(), "acp".into()],
            model: Some("deepseek-official/deepseek-chat".into()),
            brand_options: dsh_opts,
            pass_env: vec!["DEEPSEEK_API_KEY".into(), "DSH_HOME".into()],
            ..PresetItem::default()
        },
        PresetItem {
            id: "codex".into(),
            brand: "codex".into(),
            builtin: true,
            name: "Codex".into(),
            r#type: "codex-app-server".into(),
            description: Some("OpenAI Codex via native codex app-server".into()),
            command: "codex".into(),
            args: vec!["app-server".into()],
            pass_env: vec![
                "OPENAI_API_KEY".into(),
                "CODEX_API_KEY".into(),
                "CODEX_HOME".into(),
            ],
            ..PresetItem::default()
        },
        PresetItem {
            id: "claude".into(),
            brand: "claude".into(),
            builtin: true,
            name: "Claude Agent".into(),
            r#type: "claude-stream-json".into(),
            command: "claude".into(),
            args: vec!["-p".into()],
            pass_env: vec!["ANTHROPIC_API_KEY".into()],
            ..PresetItem::default()
        },
        PresetItem {
            id: "antigravity".into(),
            brand: "antigravity".into(),
            builtin: true,
            name: "Antigravity".into(),
            r#type: "acp".into(),
            description: Some("Google Antigravity agent via agy acp".into()),
            command: "agy".into(),
            args: vec!["acp".into()],
            ..PresetItem::default()
        },
    ]
}

fn sample_harness_probes() -> BTreeMap<String, HarnessProbeReport> {
    let mut probes = BTreeMap::from([
        (
            "opencode".into(),
            HarnessProbeReport {
                brand: "opencode".into(),
                profile_id: "opencode".into(),
                availability: "ready".into(),
                resolved_command: Some(
                    "C:\\Users\\demo\\AppData\\Local\\Programs\\opencode\\opencode-cli.exe".into(),
                ),
                command_source: "probe".into(),
                version: Some("2.0.21".into()),
                min_version: Some("1.18.31".into()),
                auth_status: "authenticated".into(),
                auth_detail: Some("Detected OPENAI_API_KEY".into()),
                checked_at: "2026-12-30T10:00:00Z".into(),
                ..HarnessProbeReport::default()
            },
        ),
        (
            "dsh".into(),
            HarnessProbeReport {
                brand: "dsh".into(),
                profile_id: "dsh".into(),
                availability: "ready".into(),
                resolved_command: Some(
                    "C:\\Users\\demo\\AppData\\Local\\Programs\\DeepSeek Harness\\dsh.cmd".into(),
                ),
                command_source: "probe".into(),
                version: Some("0.2.4".into()),
                min_version: Some("0.2.0".into()),
                auth_status: "authenticated".into(),
                auth_detail: Some("Detected ~/.dsh/.credentials.yaml".into()),
                checked_at: "2026-12-30T10:00:00Z".into(),
                ..HarnessProbeReport::default()
            },
        ),
        (
            "codex".into(),
            HarnessProbeReport {
                brand: "codex".into(),
                profile_id: "codex".into(),
                availability: "needs_auth".into(),
                resolved_command: Some("C:\\Users\\demo\\AppData\\Roaming\\npm\\codex.cmd".into()),
                command_source: "path".into(),
                version: Some("0.167.0".into()),
                auth_status: "unauthenticated".into(),
                auth_detail: Some("No credentials in ~/.codex/auth.json".into()),
                remediation: Some(HarnessRemediation {
                    summary_key: "harness.codex.needs_auth".into(),
                    install_command: Some("npm install -g @openai/codex".into()),
                    login_command: Some("codex login".into()),
                    docs_url: Some("https://developers.openai.com/codex/cli".into()),
                }),
                checked_at: "2026-12-30T10:00:00Z".into(),
                ..HarnessProbeReport::default()
            },
        ),
        (
            "claude".into(),
            HarnessProbeReport {
                brand: "claude".into(),
                profile_id: "claude".into(),
                availability: "ready".into(),
                resolved_command: Some("C:\\Users\\demo\\.local\\bin\\claude.exe".into()),
                command_source: "path".into(),
                version: Some("2.1.358".into()),
                min_version: Some("2.1.200".into()),
                auth_status: "authenticated".into(),
                auth_detail: Some("Detected ANTHROPIC_API_KEY".into()),
                checked_at: "2026-12-30T10:00:00Z".into(),
                ..HarnessProbeReport::default()
            },
        ),
        (
            "antigravity".into(),
            HarnessProbeReport {
                brand: "antigravity".into(),
                profile_id: "antigravity".into(),
                availability: "not_installed".into(),
                command_source: "none".into(),
                min_version: Some("1.5.15".into()),
                auth_status: "unknown".into(),
                remediation: Some(HarnessRemediation {
                    summary_key: "harness.antigravity.not_installed".into(),
                    install_command: None,
                    login_command: Some("agy login".into()),
                    docs_url: Some("https://antigravity.google".into()),
                }),
                checked_at: "2026-12-30T10:00:00Z".into(),
                ..HarnessProbeReport::default()
            },
        ),
    ]);
    for (id, model) in [
        ("opencode", "openai/gpt-5"),
        ("dsh", "deepseek-official/deepseek-chat"),
        ("claude", "sonnet"),
    ] {
        if let Some(report) = probes.get_mut(id) {
            report.verification = Some(HarnessVerification {
                status: "passed".into(),
                checked_at: "2026-12-30T10:00:00Z".into(),
                verified_at: Some("2026-12-30T10:00:00Z".into()),
                resolved_model: Some(model.into()),
                ..HarnessVerification::default()
            });
        }
    }
    probes
}

fn sample_harness_models() -> BTreeMap<String, HarnessModelDiscoveryResponse> {
    BTreeMap::from([
        (
            "opencode".into(),
            HarnessModelDiscoveryResponse {
                models: vec![
                    HarnessModelOption {
                        id: "openai/gpt-5".into(),
                        display_name: "GPT-5".into(),
                        provider: Some("openai".into()),
                        is_default: true,
                        efforts: vec![
                            HarnessEffortOption {
                                value: "low".into(),
                                label: "Low".into(),
                                description: None,
                            },
                            HarnessEffortOption {
                                value: "medium".into(),
                                label: "Medium".into(),
                                description: None,
                            },
                            HarnessEffortOption {
                                value: "high".into(),
                                label: "High".into(),
                                description: None,
                            },
                        ],
                        default_effort: Some("medium".into()),
                    },
                    HarnessModelOption {
                        id: "deepseek/deepseek-chat".into(),
                        display_name: "DeepSeek Chat".into(),
                        provider: Some("deepseek".into()),
                        is_default: false,
                        efforts: vec![],
                        default_effort: None,
                    },
                ],
                source: "cli".into(),
                default_model: Some("openai/gpt-5".into()),
                warning: None,
                cached_at: Some("2026-12-30T10:00:00Z".into()),
            },
        ),
        (
            "dsh".into(),
            HarnessModelDiscoveryResponse {
                models: vec![HarnessModelOption {
                    id: "deepseek-official/deepseek-chat".into(),
                    display_name: "DeepSeek Chat".into(),
                    provider: Some("deepseek-official".into()),
                    is_default: true,
                    efforts: vec![
                        HarnessEffortOption {
                            value: "low".into(),
                            label: "Low".into(),
                            description: None,
                        },
                        HarnessEffortOption {
                            value: "high".into(),
                            label: "High".into(),
                            description: None,
                        },
                    ],
                    default_effort: Some("low".into()),
                }],
                source: "session".into(),
                default_model: Some("deepseek-official/deepseek-chat".into()),
                warning: None,
                cached_at: Some("2026-12-30T10:00:00Z".into()),
            },
        ),
    ])
}

fn sample_conversations() -> Vec<ConversationItem> {
    vec![
        ConversationItem {
            conversation_key: "dm:100000004".into(),
            conversation_type: "dm".into(),
            conversation_ref: "100000004".into(),
            display_name: Some("Alice".into()),
            unread_count: 2,
            pending_count: 0,
            latest_seq: "128".into(),
            last_read_seq: "126".into(),
            last_activity_at: Some("2026-12-19T09:30:00Z".into()),
            is_backlog: false,
            in_flight: false,
            runtime_session_id: Some("sess_demo_abc123".into()),
            acp_session_id: Some("sess_demo_abc123".into()),
            raw_count: 128,
        },
        ConversationItem {
            conversation_key: "room:20000001".into(),
            conversation_type: "room".into(),
            conversation_ref: "20000001".into(),
            display_name: Some("茶话会".into()),
            unread_count: 0,
            pending_count: 0,
            latest_seq: "64".into(),
            last_read_seq: "64".into(),
            last_activity_at: Some("2026-12-19T08:10:00Z".into()),
            is_backlog: true,
            in_flight: true,
            runtime_session_id: None,
            acp_session_id: None,
            raw_count: 40,
        },
        ConversationItem {
            conversation_key: "dm:100000009".into(),
            conversation_type: "dm".into(),
            conversation_ref: "100000009".into(),
            display_name: None,
            unread_count: 0,
            pending_count: 0,
            latest_seq: "12".into(),
            last_read_seq: "12".into(),
            last_activity_at: Some("2026-12-18T21:00:00Z".into()),
            is_backlog: false,
            in_flight: false,
            runtime_session_id: None,
            acp_session_id: None,
            raw_count: 10,
        },
    ]
}

fn sample_mood() -> MoodResponse {
    MoodResponse {
        mood: MoodSnapshot {
            value: 76,
            level: "good".into(),
            tone_tag: Some("warm".into()),
            reason: Some("manual adjustment".into()),
            updated_at: "2026-12-19T09:00:00Z".into(),
        },
        history: vec![
            MoodHistoryEntry {
                at: 1_766_000_000_000.0,
                delta: 6,
                value: 76,
                reason: Some("warm interaction".into()),
                source: "keyword".into(),
            },
            MoodHistoryEntry {
                at: 1_765_990_000_000.0,
                delta: 10,
                value: 70,
                reason: Some("Quick: Happier".into()),
                source: "manual".into(),
            },
        ],
    }
}

fn populate_harnesses(s: &mut State) {
    s.presets = sample_presets();
    s.harness_brands = sample_harness_brands();
    s.harness_probes = sample_harness_probes();
    s.harness_models = sample_harness_models();
    s.harness_test_results = BTreeMap::from([(
        "opencode".into(),
        HarnessTestResult {
            ok: true,
            latency_ms: 420,
            checked_at: Some("2026-12-30T10:00:00Z".into()),
            resolved_command: Some("opencode".into()),
            version: Some("2.0.21".into()),
            resolved_model: Some("openai/gpt-5".into()),
            error: None,
        },
    )]);
    s.harness_probed_once = true;
    s.selected_harness_id = "opencode".into();
    if let Some(first) = s.presets.first().cloned() {
        s.harness_form.load_profile(&first);
    }
}

fn sample_account_bundle(s: &mut State) {
    let account = sample_account();
    s.status = Some(StatusResponse {
        ok: true,
        pid: 4821,
        version: "0.1.0".into(),
        home_dir: "C:/Users/demo/AppData/Roaming/Jadekaninchen".into(),
        uptime_sec: 542.0,
        accounts: vec![account.clone()],
    });
    populate_harnesses(s);
    s.config = Some(GlobalConfig {
        language: "zh".into(),
        default_preset_id: "opencode".into(),
        ..GlobalConfig::default()
    });
    s.conversations = sample_conversations();
    s.memory_conversations = vec!["dm:100000004".into(), "dm:100000009".into()];
    s.proactive = Some(ProactiveResponse {
        config: ProactiveConfig::default(),
        proactive: ProactiveState {
            account_hourly_log: vec![],
            conversations: BTreeMap::from([
                (
                    "dm:100000004".into(),
                    ProactiveConvState {
                        reminders: vec![ProactiveReminder {
                            id: "r1".into(),
                            text: "Ask about the trip".into(),
                            due_at: "2026-12-20T09:00:00Z".into(),
                            fired_at: None,
                        }],
                        ..ProactiveConvState::default()
                    },
                ),
                ("room:20000001".into(), ProactiveConvState::default()),
            ]),
        },
    });
    s.cost = Some(CostSummary {
        date: "2026-12-19".into(),
        calls: 12,
        daily_call_cap: 200,
        spent_usd: 0.42,
        daily_budget_usd: 5.0,
        prompt_tokens: Some(12000),
        completion_tokens: Some(3400),
    });
    s.mood = Some(sample_mood());
    s.mood_form.value = 76;
    let persona = PersonaItem {
        id: "default".into(),
        name: "玉兔".into(),
        content: "---\nname: 玉兔\ndescription: Warm companion persona\ntags: [default, companion]\n---\n\nYou are 玉兔 on MondChat.\n\n## How You Talk\n- Keep replies short and friendly.\n".into(),
        cover_rev: None,
    };
    s.personas = Some(PersonasResponse {
        current: "default".into(),
        personas: vec![persona.clone()],
    });
    s.samples = Some(BTreeMap::from([
        ("en".into(), persona.clone()),
        ("zh".into(), persona),
    ]));
    s.runtime_info = Some(RuntimeInfo {
        pid: 4821,
        home_dir: "C:/Users/demo/AppData/Roaming/Jadekaninchen".into(),
        uptime_sec: 542.0,
        version: "0.1.0".into(),
    });
    s.settings.auto_launch = false;
    s.selected_account_id = account.id.clone();
    let proactive_cfg = s.proactive.as_ref().map(|p| p.config.clone());
    s.detail.load(&account, proactive_cfg.as_ref(), true);
    if let Some(personas) = &s.personas {
        if let Some(p) = personas.personas.first() {
            s.persona_form.load_persona(&account.id, p, Vec::new());
        }
    }
    s.last_updated_at = Some(now_ms());
    s.daemon_phase = DaemonPhase::Running;
    s.apply_account_data_defaults();
}

fn sample_logs() -> Vec<LogEntry> {
    vec![
        LogEntry {
            ts: "2026-12-19T09:30:01.120Z".into(),
            level: "info".into(),
            account_id: Some("acc-rabbit".into()),
            scope: "dispatch".into(),
            message: "Connection READY, entering SYNCING".into(),
        },
        LogEntry {
            ts: "2026-12-19T09:30:01.480Z".into(),
            level: "info".into(),
            account_id: Some("acc-rabbit".into()),
            scope: "dispatch".into(),
            message: "Unread snapshot merged, entering LIVE".into(),
        },
        LogEntry {
            ts: "2026-12-19T09:31:12.004Z".into(),
            level: "warn".into(),
            account_id: Some("acc-rabbit".into()),
            scope: "outbound".into(),
            message: "Rate bucket near limit for dm:100000004".into(),
        },
        LogEntry {
            ts: "2026-12-19T09:32:44.990Z".into(),
            level: "error".into(),
            account_id: Some("acc-rabbit".into()),
            scope: "harness".into(),
            message: "Harness turn failed: HTTP 429 token=sk-secret-value".into(),
        },
    ]
}

pub fn apply_scene(s: &mut State, scene: &str) {
    if scene == "onboarding" {
        s.locale = crate::i18n::Locale::Zh;
        s.status = Some(StatusResponse {
            ok: true,
            pid: 4821,
            version: "0.1.0".into(),
            home_dir: "C:/Users/demo/AppData/Roaming/Jadekaninchen".into(),
            uptime_sec: 3.0,
            accounts: Vec::new(),
        });
        populate_harnesses(s);
        return;
    }
    if s.locale == crate::i18n::Locale::En {
        s.locale = crate::i18n::Locale::Zh;
    }
    match scene {
        "overview" | "dark" | "light" | "palette" | "connection" | "logs" | "quick-add" => {
            sample_account_bundle(s);
            match scene {
                "dark" => s.theme_override = Some(true),
                "light" => s.theme_override = Some(false),
                "palette" => s.command_open = true,
                "connection" => s.connection_open = true,
                "quick-add" => {
                    s.quick_add_open = true;
                    s.onboarding = OnboardingForm::new(
                        OnboardingMode::QuickAdd,
                        default_api_base(),
                        "",
                        "opencode",
                    );
                }
                "logs" => {
                    s.logs_form.open = true;
                    s.logs_form.level = LogLevel::All;
                    s.logs = Some(sample_logs());
                }
                _ => {}
            }
        }
        "guide" => {
            sample_account_bundle(s);
            s.guide_step = Some(0);
        }
        "detail" => {
            sample_account_bundle(s);
            s.overview_sub_view = OverviewSubView::Detail;
        }
        "conversations" => {
            sample_account_bundle(s);
            s.view = ViewKey::Conversations;
            let key = "dm:100000004".to_string();
            s.workbench.loaded_account_id = s.active_account_id();
            s.workbench.selected_key = key.clone();
            let memory = "# Memory\n- [2026-12-11 | p:0.8 | src:manual] 喜欢喝冰拿铁\n- [2026-12-15 | p:0.7 | src:agent] 周末常去爬山\n".to_string();
            let summary = "---\nthroughSeq: 128\nupdatedAt: 2026-12-19T09:00:00Z\n---\n\n最近聊了周末徒步和咖啡店。\n".to_string();
            s.workbench.memory_md.replace_text(memory.clone());
            s.workbench.summary_md.replace_text(summary.clone());
            s.workbench.baseline = Some((memory, summary));
            s.workbench.files = Some(MemoryFilesResponse {
                conversation_key: key,
                summary_md: s.workbench.summary_md.text.clone(),
                memory_md: s.workbench.memory_md.text.clone(),
                archive_md: "Old archived summary line.\n".into(),
                topics: BTreeMap::from([
                    ("coffee.md".into(), "喜欢手冲和冰拿铁。\n".into()),
                    ("hiking.md".into(), "常去城郊徒步。\n".into()),
                ]),
                raw_count: 128,
            });
        }
        "persona" => {
            sample_account_bundle(s);
            s.view = ViewKey::Persona;
        }
        "presets" | "harnesses" => {
            sample_account_bundle(s);
            s.view = ViewKey::Presets;
            s.selected_harness_id = "opencode".into();
            if let Some(first) = s.presets.first().cloned() {
                s.harness_form.load_profile(&first);
            }
        }
        "settings" => {
            sample_account_bundle(s);
            s.view = ViewKey::Settings;
            if let Some(config) = &s.config {
                let lang = config.language.clone();
                let config = config.clone();
                s.settings.load(&config, &lang, true);
            }
            s.settings.tab = SettingsTab::General;
        }
        "recovery" => {
            s.recovery = Some(RecoveryView {
                kind: RecoveryKind::DaemonCrashed,
                title: s.t("recoveryTitleCrash"),
                message: s.t("recoveryMessageCrash"),
                detail: s.tf(
                    "recoveryDetailCrash",
                    &[("code", "1"), ("signal", "null")],
                ),
                log_path: "C:/Users/demo/AppData/Roaming/Jadekaninchen/daemon.log".into(),
                crash_path: Some(
                    "C:/Users/demo/AppData/Roaming/Jadekaninchen/logs/crash-2026-12-19T09-30-00-000Z.log"
                        .into(),
                ),
                report_text: "=== Jadekaninchen Crash Diagnostic ===\nphase: daemon-exit".into(),
            });
        }
        _ => {}
    }
}
