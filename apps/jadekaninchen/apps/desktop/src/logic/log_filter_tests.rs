//! Unit tests for log filtering, redaction, formatting and paging.

use super::*;

fn log(level: &str, scope: &str, message: &str) -> LogEntry {
    LogEntry {
        ts: "2026-12-11T03:04:05.678Z".into(),
        level: level.into(),
        account_id: None,
        scope: scope.into(),
        message: message.into(),
    }
}

#[test]
fn count_levels_counts_every_level_plus_total() {
    let counts = count_log_levels(&[
        log("error", "s", "m"),
        log("warn", "s", "m"),
        log("warn", "s", "m"),
        log("info", "s", "m"),
        log("debug", "s", "m"),
    ]);
    assert_eq!(
        counts,
        LogLevelCounts {
            all: 5,
            error: 1,
            warn: 2,
            info: 1,
            debug: 1
        }
    );
    assert_eq!(count_log_levels(&[]), LogLevelCounts::default());
    assert_eq!(
        LOG_FILTER_LEVELS,
        [
            LogLevelFilter::All,
            LogLevelFilter::Error,
            LogLevelFilter::Warn,
            LogLevelFilter::Info,
            LogLevelFilter::Debug
        ]
    );
}

#[test]
fn assign_keys_keeps_same_millisecond_duplicates_unique_and_deterministic() {
    let duplicate = log("info", "account-manager", "tick");
    let input = vec![
        duplicate.clone(),
        duplicate.clone(),
        duplicate.clone(),
        log("info", "account-manager", "other"),
    ];
    let rows = assign_log_keys(&input);
    assert_eq!(rows.len(), 4);
    let keys: Vec<String> = rows.iter().map(|row| row.key.clone()).collect();
    let unique: std::collections::HashSet<_> = keys.iter().collect();
    assert_eq!(unique.len(), 4);
    assert_eq!(keys[0], log_fingerprint(&duplicate));
    assert_eq!(keys[1], format!("{}#1", log_fingerprint(&duplicate)));
    assert_eq!(keys[2], format!("{}#2", log_fingerprint(&duplicate)));
    let second_run: Vec<String> = assign_log_keys(&input)
        .into_iter()
        .map(|row| row.key)
        .collect();
    assert_eq!(second_run, keys);
}

#[test]
fn fingerprint_changes_when_any_rendered_field_changes() {
    let base = log("info", "account-manager", "account started");
    let variants = vec![
        LogEntry {
            ts: "2026-12-11T03:04:05.679Z".into(),
            ..base.clone()
        },
        LogEntry {
            level: "warn".into(),
            ..base.clone()
        },
        LogEntry {
            scope: "transport".into(),
            ..base.clone()
        },
        LogEntry {
            account_id: Some("acc-1".into()),
            ..base.clone()
        },
        LogEntry {
            message: "account stopped".into(),
            ..base.clone()
        },
    ];
    let mut seen = std::collections::HashSet::new();
    seen.insert(log_fingerprint(&base));
    for variant in &variants {
        seen.insert(log_fingerprint(variant));
    }
    assert_eq!(seen.len(), variants.len() + 1);
}

#[test]
fn level_and_keyword_filters_combine() {
    let rows = [
        log("error", "transport", "dispatch websocket closed"),
        log("error", "account-manager", "auth failed"),
        log("info", "transport", "dispatch connected"),
        LogEntry {
            account_id: Some("acc-9".into()),
            ..log("warn", "account-manager", "slow turn")
        },
    ];
    let by = |filter: LogFilter| {
        rows.iter()
            .filter(|row| matches_log_entry(row, &filter))
            .count()
    };
    assert_eq!(by(LogFilter::new(LogLevelFilter::Error, "")), 2);
    assert_eq!(by(LogFilter::new(LogLevelFilter::All, "DISPATCH")), 2);
    assert_eq!(by(LogFilter::new(LogLevelFilter::Error, "dispatch")), 1);
    assert_eq!(by(LogFilter::new(LogLevelFilter::All, "acc-9")), 1);
    assert_eq!(by(LogFilter::default()), 4);
}

#[test]
fn filter_keyed_logs_keeps_stable_keys_of_matching_rows() {
    let rows = assign_log_keys(&[
        log("error", "account-manager", "boom"),
        log("info", "account-manager", "ok"),
    ]);
    let visible = filter_keyed_logs(&rows, &LogFilter::new(LogLevelFilter::Error, ""));
    assert_eq!(visible.len(), 1);
    assert_eq!(visible[0].key, rows[0].key);
    assert_eq!(visible[0].entry.message, "boom");
}

#[test]
fn redaction_masks_credential_like_values() {
    assert_eq!(
        redact_secrets("account_key=abc123 tail"),
        "account_key=*** tail"
    );
    assert_eq!(
        redact_secrets("\"llmApiKey\": \"sk-live-abcdef123456\""),
        "\"llmApiKey\": \"***\""
    );
    assert_eq!(
        redact_secrets("Authorization: Bearer header.payload.value"),
        "Authorization: *** ***"
    );
    assert_eq!(
        redact_secrets("x-jk-token: super-secret-token"),
        "x-jk-token: ***"
    );
    assert_eq!(
        redact_secrets("prefix sk-abcdef123456 suffix"),
        "prefix sk-*** suffix"
    );
    assert_eq!(redact_secrets("no secrets here"), "no secrets here");
    assert_eq!(
        redact_secrets("jwt eyJhbGciOi.eyJzdWIi.sig_value tail"),
        "jwt eyJ*** tail"
    );
    assert_eq!(redact_secrets("password = hunter2"), "password = ***");
    assert_eq!(redact_secrets("api_key: 'secret-value'"), "api_key: '***'");
    assert_eq!(redact_secrets("llm_api_key=raw-val"), "llm_api_key=***");
    assert_eq!(redact_secrets("llm-api-key: raw-val"), "llm-api-key: ***");
    assert_eq!(
        redact_secrets("JADEKANINCHEN_LLM_API_KEY=raw-val"),
        "JADEKANINCHEN_LLM_API_KEY=***"
    );
}

fn assert_redaction_cases(cases: &[(&str, &str)]) {
    for &(input, expected) in cases {
        let actual = redact_secrets(input);
        assert_eq!(actual, expected, "input: {input}");
        assert_eq!(redact_secrets(&actual), actual, "idempotence: {input}");
    }
}

#[test]
fn redaction_masks_prefixed_env_vars_in_multiple_formats() {
    const SECRET_ENV_VARS: &[&str] = &[
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "MONDCHAT_ACCOUNT_KEY",
        "JK_CONTROL_TOKEN",
        "ANTHROPIC_API_KEY",
        "DEEPSEEK_API_KEY",
        "JADEKANINCHEN_ACCOUNT_KEY",
        "ONEBOT_ACCESS_TOKEN",
        "JK_SECRET_FOO",
        "JK_SECRET_TOKEN",
        "JK_SECRET_NAME",
        "OPENROUTER_API_KEY",
        "JK_BRIDGE_TOKEN",
        "MY_SECRET_VALUE",
        "APP_SECRET_KEY",
        "CLIENT_SECRET",
    ];
    for var in SECRET_ENV_VARS {
        let lower = var.to_ascii_lowercase();
        let kebab = lower.replace('_', "-");
        let cases = [
            (format!("{var}=raw-secret-val"), format!("{var}=***")),
            (format!("{lower}: raw-secret-val"), format!("{lower}: ***")),
            (
                format!("{{\"{var}\":\"raw-secret-val\"}}"),
                format!("{{\"{var}\":\"***\"}}"),
            ),
            (
                format!("{kebab} = 'raw-secret-val'"),
                format!("{kebab} = '***'"),
            ),
        ];
        for (input, expected) in cases {
            let actual = redact_secrets(&input);
            assert_eq!(actual, expected, "var={var}, input={input}");
            assert_eq!(redact_secrets(&actual), actual, "idempotence: {input}");
        }
    }
    assert_redaction_cases(&[
        ("x-jk-bridge-token: bridge-val", "x-jk-bridge-token: ***"),
        ("--api-key=flag-val", "--api-key=***"),
        ("-token=short-flag-val", "-token=***"),
    ]);
}

#[test]
fn redaction_leaves_safe_prose_and_non_secret_fields_unchanged() {
    const SAFE_INPUTS: &[&str] = &[
        "Configured OPENAI_API_KEY in settings panel",
        "Fallback env is JADEKANINCHEN_LLM_API_KEY",
        "Missing JK_SECRET_FOO at startup",
        "token_count=42",
        "tokenizer_name=cl100k_base",
        "public_key=ssh-ed25519-pub",
        "keyboard=us",
        "monkey=1",
        "max_tokens=4096",
        "prompt_tokens=12000",
        "token_id=12345",
        "has_api_key: true",
        "has_api_key=false",
        "has_api_key=0",
        "has_api_key=1",
        "has_api_key=yes",
        "has_api_key=no",
        "has_api_key=\"true\"",
        "has_account_key: true",
        "has_llm_api_key: true",
        "has-api-key: true",
        "has--api-key: true",
        "has_-api-key: true",
        "llm_api_key_env=MY_VAR",
        "llm-api-key-name: MY_VAR",
        "apiKeyEnv: JADEKANINCHEN_LLM_API_KEY",
        "llm_api=normal_value",
        "llm_api_keys=count_3",
        "llm_foo=bar",
        "secret_name=MY_VAR",
        "secret_env=MY_VAR",
        "secret_count=3",
        "OPENAI_API_KEY=\"\"",
        "token: ",
    ];
    let pairs: Vec<(&str, &str)> = SAFE_INPUTS.iter().map(|&s| (s, s)).collect();
    assert_redaction_cases(&pairs);
}

#[test]
fn redaction_masks_non_boolean_has_prefixed_values() {
    assert_redaction_cases(&[
        ("has_api_key=sk-real-secret", "has_api_key=***"),
        ("has_api_key=realrawsecret", "has_api_key=***"),
        ("has_token=realrawsecret", "has_token=***"),
        ("has_secret=realrawsecret", "has_secret=***"),
        ("has_api_key=true1", "has_api_key=***"),
        ("has_jk_secret_foo=true", "has_jk_secret_foo=***"),
    ]);
}

#[test]
fn redaction_handles_long_double_separator_runs_in_linear_time() {
    let input = format!("{}x=1", "a--".repeat(20_000));
    let start = std::time::Instant::now();
    let output = redact_secrets(&input);
    let elapsed = start.elapsed();
    assert_eq!(output, input);
    assert!(
        elapsed < std::time::Duration::from_millis(250),
        "60KB double-separator scan took {elapsed:?}, expected linear time"
    );
    assert_redaction_cases(&[
        ("has--api-key: true", "has--api-key: true"),
        ("has_-api-key: true", "has_-api-key: true"),
    ]);
}

#[test]
fn log_line_redacts_and_keeps_scope_layout() {
    let line = format_log_line(&LogEntry {
        ts: "2026-12-11T03:04:05.678Z".into(),
        level: "warn".into(),
        account_id: Some("acc-1".into()),
        scope: "transport".into(),
        message: "retrying with token=abcd1234".into(),
    });
    assert_eq!(
        line,
        "[2026-12-11T03:04:05.678Z] [WARN] [transport:acc-1] retrying with token=***"
    );
}

#[test]
fn log_export_emits_only_given_rows() {
    let exported = build_log_export(&[log("error", "s", "boom"), log("info", "s", "ok")]);
    assert_eq!(exported.split('\n').count(), 3);
    assert!(exported.contains("[ERROR]"));
    assert!(exported.contains("[INFO]"));
    assert_eq!(build_log_export(&[]), "");
}

#[test]
fn drawer_state_toggles_open_and_closed_without_losing_filters() {
    let opened = toggle_logs_drawer(&INITIAL_LOGS_DRAWER_STATE);
    assert!(opened.open);
    assert_eq!(opened.level_preset, LogLevelFilter::All);
    let filtered = LogsDrawerState {
        account_filter: "acc-1".into(),
        level_preset: LogLevelFilter::Warn,
        ..opened.clone()
    };
    let closed = toggle_logs_drawer(&filtered);
    assert!(!closed.open);
    assert_eq!(closed.account_filter, "acc-1");
    assert!(!close_logs_drawer(&opened).open);
    assert!(open_logs_drawer(&INITIAL_LOGS_DRAWER_STATE).open);
    assert_eq!(open_logs_drawer(&closed).account_filter, "acc-1");
}

#[test]
fn page_entries_keeps_newest_page_and_reports_hidden_rows() {
    let rows: Vec<String> = (0..200).map(|index| format!("row-{index}")).collect();
    let first = page_log_entries(&rows, LOG_PAGE_SIZE);
    assert_eq!(first.shown.len(), 80);
    assert_eq!(first.hidden, 120);
    assert_eq!(first.shown[0], "row-120");
    assert_eq!(first.shown[79], "row-199");
    let all = page_log_entries(&rows, 500);
    assert_eq!(all.shown, rows);
    assert_eq!(all.hidden, 0);
    let empty = page_log_entries(&[] as &[String], 80);
    assert!(empty.shown.is_empty());
    assert_eq!(empty.hidden, 0);
    assert_eq!(page_log_entries(&rows, 0).shown.len(), 1);
}

#[test]
fn error_deep_link_opens_with_error_level_and_account() {
    let first = open_logs_drawer_for_error(&INITIAL_LOGS_DRAWER_STATE, "acc-7");
    assert_eq!(
        first,
        LogsDrawerState {
            open: true,
            level_preset: LogLevelFilter::Error,
            preset_seq: 1,
            account_filter: "acc-7".into(),
        }
    );
    let second = open_logs_drawer_for_error(
        &LogsDrawerState {
            open: false,
            ..first.clone()
        },
        "acc-8",
    );
    assert!(second.open);
    assert_eq!(second.preset_seq, 2);
    assert_eq!(second.account_filter, "acc-8");
}
