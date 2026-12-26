//! Deterministic demo data for every headless scene so visual and interaction
//! checks never depend on a running daemon.

use crate::forms::*;
use crate::model::*;
use crate::state::*;
use std::collections::BTreeMap;

fn sample_account() -> AccountItem {
    AccountItem {
        id: "acc-rabbit".into(),
        label: "玉兔一号".into(),
        api_base: "https://api.mondchat.com".into(),
        preset_id: "opencode-acp".into(),
        enabled: true,
        persona: Some("default".into()),
        group_policy: GroupPolicyConfig {
            require_mention_or_reply: true,
            allowed_room_ids: vec!["10001".into(), "10002".into()],
            ignore_sender_ids: vec!["900001".into()],
            max_consecutive_auto_replies: 3,
            cooldown_ms: 300_000,
        },
        debounce_ms: None,
        chunk_pause_ms: None,
        created_at: "2026-12-01T00:00:00Z".into(),
        updated_at: "2026-12-19T00:00:00Z".into(),
        has_account_key: true,
        runtime: AccountRuntimeStatus {
            id: "acc-rabbit".into(),
            label: "玉兔一号".into(),
            preset_id: "opencode-acp".into(),
            running: true,
            sync_state: "LIVE".into(),
            platform_account_id: Some("10240001".into()),
            display_name: Some("玉兔一号".into()),
            last_error: None,
            last_error_at: None,
            started_at: Some("2026-12-19T08:00:00Z".into()),
            stats: Some(CoordinatorStats {
                inbound_received: 42,
                outbound_sent: 17,
                ..CoordinatorStats::default()
            }),
            human_error: None,
        },
    }
}

fn sample_presets() -> Vec<PresetItem> {
    vec![
        PresetItem {
            id: "opencode-acp".into(),
            name: "OpenCode (ACP)".into(),
            r#type: "acp".into(),
            description: Some("Local opencode ACP agent".into()),
            command: "opencode".into(),
            args: vec!["acp".into()],
            ..PresetItem::default()
        },
        PresetItem {
            id: "antigravity-acp".into(),
            name: "Antigravity (ACP)".into(),
            r#type: "acp".into(),
            description: Some("Google Antigravity ACP CLI".into()),
            command: "agy".into(),
            args: vec!["acp".into()],
            ..PresetItem::default()
        },
        PresetItem {
            id: "codex-acp".into(),
            name: "Codex (ACP)".into(),
            r#type: "acp".into(),
            description: Some("OpenAI Codex ACP adapter".into()),
            command: "codex-acp".into(),
            args: vec![],
            ..PresetItem::default()
        },
        PresetItem {
            id: "dsh-acp".into(),
            name: "DeepSeek Harness (ACP)".into(),
            r#type: "acp".into(),
            description: Some("DeepSeek Harness ACP profile".into()),
            command: "dsh".into(),
            args: vec!["--profile".into(), "acp".into()],
            ..PresetItem::default()
        },
    ]
}

fn sample_conversations() -> Vec<ConversationItem> {
    vec![
        ConversationItem {
            conversation_key: "dm:100000004".into(),
            conversation_type: "dm".into(),
            conversation_ref: "100000004".into(),
            unread_count: 2,
            pending_count: 0,
            latest_seq: "128".into(),
            last_read_seq: "126".into(),
            last_activity_at: Some("2026-12-19T09:30:00Z".into()),
            is_backlog: false,
            in_flight: false,
            acp_session_id: Some("sess_demo_abc123".into()),
            raw_count: 128,
        },
        ConversationItem {
            conversation_key: "room:20000001".into(),
            conversation_type: "room".into(),
            conversation_ref: "20000001".into(),
            unread_count: 0,
            pending_count: 0,
            latest_seq: "64".into(),
            last_read_seq: "64".into(),
            last_activity_at: Some("2026-12-19T08:10:00Z".into()),
            is_backlog: true,
            in_flight: true,
            acp_session_id: None,
            raw_count: 40,
        },
        ConversationItem {
            conversation_key: "dm:100000009".into(),
            conversation_type: "dm".into(),
            conversation_ref: "100000009".into(),
            unread_count: 0,
            pending_count: 0,
            latest_seq: "12".into(),
            last_read_seq: "12".into(),
            last_activity_at: Some("2026-12-18T21:00:00Z".into()),
            is_backlog: false,
            in_flight: false,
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
    s.presets = sample_presets();
    s.config = Some(GlobalConfig {
        language: "zh".into(),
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
            scope: "acp".into(),
            message: "ACP turn failed: HTTP 429 token=sk-secret-value".into(),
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
                        "https://api.mondchat.com",
                        "",
                        "opencode-acp",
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
        "presets" => {
            sample_account_bundle(s);
            s.view = ViewKey::Presets;
            s.preset_form.open = false;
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
