//! Logs drawer filtering, stable keys, redaction, formatting and paging.

pub use crate::format::format_log_time;
use crate::model::LogEntry;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum LogLevelFilter {
    #[default]
    All,
    Debug,
    Info,
    Warn,
    Error,
}

impl LogLevelFilter {
    pub const fn as_str(self) -> &'static str {
        match self {
            LogLevelFilter::All => "all",
            LogLevelFilter::Debug => "debug",
            LogLevelFilter::Info => "info",
            LogLevelFilter::Warn => "warn",
            LogLevelFilter::Error => "error",
        }
    }
}

pub const LOG_FILTER_LEVELS: [LogLevelFilter; 5] = [
    LogLevelFilter::All,
    LogLevelFilter::Error,
    LogLevelFilter::Warn,
    LogLevelFilter::Info,
    LogLevelFilter::Debug,
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LogLevelCounts {
    pub all: usize,
    pub error: usize,
    pub warn: usize,
    pub info: usize,
    pub debug: usize,
}

pub fn count_log_levels(entries: &[LogEntry]) -> LogLevelCounts {
    let mut counts = LogLevelCounts {
        all: entries.len(),
        ..Default::default()
    };
    for entry in entries {
        match entry.level.as_str() {
            "error" => counts.error += 1,
            "warn" => counts.warn += 1,
            "info" => counts.info += 1,
            "debug" => counts.debug += 1,
            _ => {}
        }
    }
    counts
}

#[derive(Clone, Debug, PartialEq)]
pub struct KeyedLogEntry {
    pub key: String,
    pub entry: LogEntry,
}

pub fn log_fingerprint(entry: &LogEntry) -> String {
    [
        entry.ts.as_str(),
        entry.level.as_str(),
        entry.scope.as_str(),
        entry.account_id.as_deref().unwrap_or(""),
        entry.message.as_str(),
    ]
    .join("|")
}

pub fn assign_log_keys(entries: &[LogEntry]) -> Vec<KeyedLogEntry> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    entries
        .iter()
        .map(|entry| {
            let base = log_fingerprint(entry);
            let occurrence = *seen.get(&base).unwrap_or(&0);
            seen.insert(base.clone(), occurrence + 1);
            let key = if occurrence == 0 {
                base
            } else {
                format!("{base}#{occurrence}")
            };
            KeyedLogEntry {
                key,
                entry: entry.clone(),
            }
        })
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogFilter {
    pub level: LogLevelFilter,
    pub keyword: String,
}

impl LogFilter {
    pub fn new(level: LogLevelFilter, keyword: impl Into<String>) -> Self {
        Self {
            level,
            keyword: keyword.into(),
        }
    }
}

pub fn matches_log_entry(entry: &LogEntry, filter: &LogFilter) -> bool {
    if filter.level != LogLevelFilter::All && entry.level != filter.level.as_str() {
        return false;
    }
    let query = filter.keyword.trim().to_lowercase();
    if query.is_empty() {
        return true;
    }
    let haystack = format!(
        "{} {} {} {}",
        entry.level,
        entry.scope,
        entry.account_id.as_deref().unwrap_or(""),
        entry.message
    )
    .to_lowercase();
    haystack.contains(&query)
}

pub fn filter_keyed_logs(entries: &[KeyedLogEntry], filter: &LogFilter) -> Vec<KeyedLogEntry> {
    entries
        .iter()
        .filter(|item| matches_log_entry(&item.entry, filter))
        .cloned()
        .collect()
}

fn char_len_at(text: &str, index: usize) -> usize {
    text[index..]
        .chars()
        .next()
        .map(char::len_utf8)
        .unwrap_or(1)
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn is_word_boundary(bytes: &[u8], index: usize) -> bool {
    index == 0 || !is_word_byte(bytes[index - 1])
}

fn is_boundary_after(bytes: &[u8], index: usize) -> bool {
    index == bytes.len() || !is_word_byte(bytes[index])
}

fn starts_with_ci(bytes: &[u8], pos: usize, needle: &str) -> bool {
    let needle = needle.as_bytes();
    let end = pos + needle.len();
    end <= bytes.len() && bytes[pos..end].eq_ignore_ascii_case(needle)
}

fn is_bearer_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-')
}

fn redact_bearer(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && starts_with_ci(bytes, index, "bearer") {
            let mut cursor = index + 6;
            let ws_start = cursor;
            while cursor < bytes.len() {
                let Some(ch) = text[cursor..].chars().next() else {
                    break;
                };
                if ch.is_whitespace() {
                    cursor += ch.len_utf8();
                } else {
                    break;
                }
            }
            if cursor > ws_start {
                let token_start = cursor;
                while cursor < bytes.len() && is_bearer_token_byte(bytes[cursor]) {
                    cursor += 1;
                }
                if cursor - token_start >= 4 {
                    out.push_str(&text[last..token_start]);
                    out.push_str("***");
                    last = cursor;
                    index = cursor;
                    continue;
                }
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn redact_sk(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && bytes[index..].starts_with(b"sk-") {
            let mut cursor = index + 3;
            let token_start = cursor;
            while cursor < bytes.len()
                && (bytes[cursor].is_ascii_alphanumeric()
                    || bytes[cursor] == b'_'
                    || bytes[cursor] == b'-')
            {
                cursor += 1;
            }
            if cursor - token_start >= 6 {
                out.push_str(&text[last..index]);
                out.push_str("sk-***");
                last = cursor;
                index = cursor;
                continue;
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn is_jwt_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

fn redact_jwt(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if is_word_boundary(bytes, index) && text[index..].starts_with("eyJ") {
            let mut cursor = index;
            while cursor < bytes.len() && is_jwt_byte(bytes[cursor]) {
                cursor += 1;
            }
            let first_len = cursor - index;
            if first_len >= 4 && bytes.get(cursor) == Some(&b'.') {
                let second_start = cursor + 1;
                let mut second_end = second_start;
                while second_end < bytes.len() && is_jwt_byte(bytes[second_end]) {
                    second_end += 1;
                }
                if second_end > second_start && bytes.get(second_end) == Some(&b'.') {
                    let third_start = second_end + 1;
                    let mut third_end = third_start;
                    while third_end < bytes.len() && is_jwt_byte(bytes[third_end]) {
                        third_end += 1;
                    }
                    if third_end > third_start {
                        out.push_str(&text[last..index]);
                        out.push_str("eyJ***");
                        last = third_end;
                        index = third_end;
                        continue;
                    }
                }
            }
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

fn optional_sep_keyword_end(bytes: &[u8], pos: usize, prefix: &str, suffix: &str) -> Option<usize> {
    if !starts_with_ci(bytes, pos, prefix) {
        return None;
    }
    let mut cursor = pos + prefix.len();
    if cursor < bytes.len() && (bytes[cursor] == b'_' || bytes[cursor] == b'-') {
        cursor += 1;
    }
    if !starts_with_ci(bytes, cursor, suffix) {
        return None;
    }
    cursor += suffix.len();
    is_boundary_after(bytes, cursor).then_some(cursor)
}

fn llm_keyword_end(bytes: &[u8], pos: usize) -> Option<usize> {
    if !starts_with_ci(bytes, pos, "llm") {
        return None;
    }
    let mut cursor = pos + 3;
    while cursor < bytes.len() && bytes[cursor].is_ascii_alphabetic() {
        cursor += 1;
    }
    if cursor < bytes.len() && (bytes[cursor] == b'_' || bytes[cursor] == b'-') {
        let mut next = cursor + 1;
        // Match snake_case/kebab-case forms such as llm_api_key and llm-api-key.
        if starts_with_ci(bytes, next, "api") {
            next += 3;
            if next < bytes.len() && (bytes[next] == b'_' || bytes[next] == b'-') {
                next += 1;
            }
        }
        if starts_with_ci(bytes, next, "key") && is_boundary_after(bytes, next + 3) {
            return Some(next + 3);
        }
    }
    if cursor >= pos + 6
        && starts_with_ci(bytes, cursor - 3, "key")
        && is_boundary_after(bytes, cursor)
    {
        return Some(cursor);
    }
    None
}

fn fixed_keyword_end(bytes: &[u8], pos: usize, keyword: &str) -> Option<usize> {
    if !starts_with_ci(bytes, pos, keyword) {
        return None;
    }
    let end = pos + keyword.len();
    is_boundary_after(bytes, end).then_some(end)
}

fn credential_keyword_end(bytes: &[u8], pos: usize) -> Option<usize> {
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "account", "key") {
        return Some(end);
    }
    if let Some(end) = llm_keyword_end(bytes, pos) {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "api", "key") {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "access", "token") {
        return Some(end);
    }
    if let Some(end) = optional_sep_keyword_end(bytes, pos, "refresh", "token") {
        return Some(end);
    }
    for keyword in [
        "token",
        "secret",
        "passwd",
        "password",
        "authorization",
        "x-jk-token",
        "jadekaninchen_llm_api_key",
    ] {
        if let Some(end) = fixed_keyword_end(bytes, pos, keyword) {
            return Some(end);
        }
    }
    None
}

fn try_credential_match(text: &str, start: usize) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    if !is_word_boundary(bytes, start) {
        return None;
    }
    let keyword_end = credential_keyword_end(bytes, start)?;
    let mut cursor = keyword_end;
    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
        cursor += 1;
    }
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() {
            cursor += ch.len_utf8();
        } else {
            break;
        }
    }
    if cursor >= bytes.len() || (bytes[cursor] != b':' && bytes[cursor] != b'=') {
        return None;
    }
    cursor += 1;
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() {
            cursor += ch.len_utf8();
        } else {
            break;
        }
    }
    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
        cursor += 1;
    }
    let value_start = cursor;
    while cursor < bytes.len() {
        let ch = text[cursor..].chars().next()?;
        if ch.is_whitespace() || matches!(ch, '"' | '\'' | ',' | ';' | '}' | ']') {
            break;
        }
        cursor += ch.len_utf8();
    }
    if cursor == value_start {
        return None;
    }
    Some((value_start, cursor))
}

fn redact_credentials(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut last = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if let Some((value_start, value_end)) = try_credential_match(text, index) {
            out.push_str(&text[last..value_start]);
            out.push_str("***");
            last = value_end;
            index = value_end;
            continue;
        }
        index += char_len_at(text, index);
    }
    out.push_str(&text[last..]);
    out
}

pub fn redact_secrets(text: &str) -> String {
    let step = redact_bearer(text);
    let step = redact_sk(&step);
    let step = redact_jwt(&step);
    redact_credentials(&step)
}

pub fn format_log_line(entry: &LogEntry) -> String {
    let scope = match entry.account_id.as_deref() {
        Some(account_id) if !account_id.is_empty() => format!("{}:{account_id}", entry.scope),
        _ => entry.scope.clone(),
    };
    redact_secrets(&format!(
        "[{}] [{}] [{}] {}",
        entry.ts,
        entry.level.to_uppercase(),
        scope,
        entry.message
    ))
}

pub fn build_log_export(entries: &[LogEntry]) -> String {
    if entries.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = entries.iter().map(format_log_line).collect();
    format!("{}\n", lines.join("\n"))
}

pub const LOG_PAGE_SIZE: usize = 80;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogPage<T> {
    pub shown: Vec<T>,
    pub hidden: usize,
}

pub fn page_log_entries<T: Clone>(entries: &[T], limit: usize) -> LogPage<T> {
    let size = limit.max(1);
    let start = entries.len().saturating_sub(size);
    LogPage {
        shown: entries[start..].to_vec(),
        hidden: start,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogsDrawerState {
    pub open: bool,
    pub level_preset: LogLevelFilter,
    pub preset_seq: u64,
    pub account_filter: String,
}

impl Default for LogsDrawerState {
    fn default() -> Self {
        INITIAL_LOGS_DRAWER_STATE
    }
}

pub const INITIAL_LOGS_DRAWER_STATE: LogsDrawerState = LogsDrawerState {
    open: false,
    level_preset: LogLevelFilter::All,
    preset_seq: 0,
    account_filter: String::new(),
};

pub fn open_logs_drawer(state: &LogsDrawerState) -> LogsDrawerState {
    let mut next = state.clone();
    next.open = true;
    next
}

pub fn toggle_logs_drawer(state: &LogsDrawerState) -> LogsDrawerState {
    let mut next = state.clone();
    next.open = !state.open;
    next
}

pub fn close_logs_drawer(state: &LogsDrawerState) -> LogsDrawerState {
    let mut next = state.clone();
    next.open = false;
    next
}

pub fn open_logs_drawer_for_error(state: &LogsDrawerState, account_id: &str) -> LogsDrawerState {
    LogsDrawerState {
        open: true,
        level_preset: LogLevelFilter::Error,
        preset_seq: state.preset_seq + 1,
        account_filter: account_id.to_string(),
    }
}

#[cfg(test)]
mod tests {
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
}
