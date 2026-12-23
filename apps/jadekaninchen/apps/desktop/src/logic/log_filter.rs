//! Logs drawer filtering, stable keys, redaction, formatting and paging.

pub use super::log_redaction::redact_secrets;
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
#[path = "log_filter_tests.rs"]
mod tests;
