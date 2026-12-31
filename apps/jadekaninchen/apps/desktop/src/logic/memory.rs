//! Conversation/memory workbench merging, key shortening and relative buckets.

use crate::format::{parse_ts_ms, TsInput};
use crate::model::{ConversationItem, MemoryFilesResponse};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConversationType {
    Dm,
    Room,
}

impl ConversationType {
    pub const fn as_str(self) -> &'static str {
        match self {
            ConversationType::Dm => "dm",
            ConversationType::Room => "room",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct WorkbenchConversation {
    pub key: String,
    pub display_name: Option<String>,
    pub r#type: ConversationType,
    pub unread_count: u32,
    pub pending_count: u32,
    pub is_backlog: bool,
    pub in_flight: bool,
    pub raw_count: u32,
    pub last_activity_at: Option<String>,
    pub latest_seq: String,
    pub last_read_seq: String,
    pub acp_session_id: Option<String>,
    pub memory_only: bool,
}

pub fn conversation_type_of(key: &str) -> ConversationType {
    if key.starts_with("room:") {
        ConversationType::Room
    } else {
        ConversationType::Dm
    }
}

fn activity_score(item: &WorkbenchConversation) -> i64 {
    if let Some(activity) = &item.last_activity_at {
        if let Some(parsed) = parse_ts_ms(activity) {
            return parsed;
        }
    }
    item.latest_seq.parse::<i64>().unwrap_or(0)
}

pub fn merge_conversations(
    runtime: &[ConversationItem],
    memory_keys: &[String],
) -> Vec<WorkbenchConversation> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut rows: Vec<WorkbenchConversation> = Vec::new();
    for item in runtime {
        let key = item.conversation_key.trim();
        if key.is_empty() || seen.contains(key) {
            continue;
        }
        seen.insert(key.to_string());
        rows.push(WorkbenchConversation {
            key: key.to_string(),
            display_name: item
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_string),
            r#type: if item.conversation_type == "room" {
                ConversationType::Room
            } else {
                ConversationType::Dm
            },
            unread_count: item.unread_count,
            pending_count: item.pending_count,
            is_backlog: item.is_backlog,
            in_flight: item.in_flight,
            raw_count: item.raw_count,
            last_activity_at: item.last_activity_at.clone(),
            latest_seq: item.latest_seq.clone(),
            last_read_seq: item.last_read_seq.clone(),
            acp_session_id: item
                .runtime_session_id
                .clone()
                .or_else(|| item.acp_session_id.clone()),
            memory_only: false,
        });
    }
    rows.sort_by(|a, b| {
        activity_score(b)
            .cmp(&activity_score(a))
            .then_with(|| a.key.cmp(&b.key))
    });

    let mut disk_only: Vec<String> = Vec::new();
    let mut disk_seen: HashSet<String> = HashSet::new();
    for key in memory_keys {
        let clean = key.trim();
        if clean.is_empty() || seen.contains(clean) || disk_seen.contains(clean) {
            continue;
        }
        disk_seen.insert(clean.to_string());
        disk_only.push(clean.to_string());
    }
    disk_only.sort();
    for key in disk_only {
        let conversation_type = conversation_type_of(&key);
        rows.push(WorkbenchConversation {
            key,
            display_name: None,
            r#type: conversation_type,
            unread_count: 0,
            pending_count: 0,
            is_backlog: false,
            in_flight: false,
            raw_count: 0,
            last_activity_at: None,
            latest_seq: "0".into(),
            last_read_seq: "0".into(),
            acp_session_id: None,
            memory_only: true,
        });
    }
    rows
}

pub fn ellipsize_key(key: &str) -> String {
    ellipsize_key_max(key, 12)
}

pub fn ellipsize_key_max(key: &str, max: usize) -> String {
    let clean = key.trim();
    let width = max.max(3);
    let chars: Vec<char> = clean.chars().collect();
    if chars.len() <= width {
        return clean.to_string();
    }
    let head = (((width - 1) as f64 * 0.6).ceil() as usize).max(1);
    let tail = (width - 1 - head).max(1);
    let head_text: String = chars[..head].iter().collect();
    let tail_text: String = chars[chars.len() - tail..].iter().collect();
    format!("{head_text}…{tail_text}")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelativeTime {
    JustNow,
    Minute(i64),
    Hour(i64),
    Day(i64),
    Date(i64),
}

pub fn relative_time(ts: impl TsInput, now_ms: i64) -> RelativeTime {
    let Some(time) = ts.timestamp_ms() else {
        return RelativeTime::Date(0);
    };
    let diff = now_ms.saturating_sub(time).max(0);
    let minute = 60_000i64;
    let hour = 60 * minute;
    let day = 24 * hour;
    if diff < minute {
        return RelativeTime::JustNow;
    }
    if diff < hour {
        return RelativeTime::Minute(diff / minute);
    }
    if diff < day {
        return RelativeTime::Hour(diff / hour);
    }
    if diff < 7 * day {
        return RelativeTime::Day(diff / day);
    }
    RelativeTime::Date(time)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemoryDraft {
    pub memory_md: String,
    pub summary_md: String,
}

pub fn is_memory_dirty(draft: &MemoryDraft, baseline: &MemoryDraft) -> bool {
    draft.memory_md != baseline.memory_md || draft.summary_md != baseline.summary_md
}

pub fn memory_files_editor_changed(
    current: Option<&MemoryFilesResponse>,
    next: &MemoryFilesResponse,
) -> bool {
    match current {
        Some(current) => {
            current.memory_md != next.memory_md || current.summary_md != next.summary_md
        }
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::parse_ts_ms;

    fn conversation(key: &str) -> ConversationItem {
        ConversationItem {
            conversation_key: key.into(),
            conversation_type: if key.starts_with("room:") {
                "room".into()
            } else {
                "dm".into()
            },
            conversation_ref: key.split(':').nth(1).unwrap_or("").into(),
            display_name: None,
            unread_count: 0,
            pending_count: 0,
            latest_seq: "0".into(),
            last_read_seq: "0".into(),
            last_activity_at: None,
            is_backlog: false,
            in_flight: false,
            runtime_session_id: None,
            acp_session_id: None,
            raw_count: 0,
        }
    }

    #[test]
    fn runtime_and_disk_keys_merge_without_duplicates() {
        let rows = merge_conversations(
            &[
                ConversationItem {
                    unread_count: 2,
                    latest_seq: "30".into(),
                    last_read_seq: "28".into(),
                    last_activity_at: Some("2026-12-11T10:00:00.000Z".into()),
                    raw_count: 12,
                    ..conversation("dm:1004")
                },
                ConversationItem {
                    conversation_type: "room".into(),
                    is_backlog: true,
                    in_flight: true,
                    last_activity_at: Some("2026-12-11T12:00:00.000Z".into()),
                    ..conversation("room:77")
                },
            ],
            &[
                "dm:1004".into(),
                "room:77".into(),
                "dm:0999".into(),
                "dm:1000".into(),
            ],
        );
        assert_eq!(
            rows.iter().map(|row| row.key.as_str()).collect::<Vec<_>>(),
            vec!["room:77", "dm:1004", "dm:0999", "dm:1000"]
        );
        let runtime_row = rows.iter().find(|row| row.key == "dm:1004").unwrap();
        assert!(!runtime_row.memory_only);
        assert_eq!(runtime_row.unread_count, 2);
        assert_eq!(runtime_row.raw_count, 12);
        let disk_only = rows.iter().find(|row| row.key == "dm:0999").unwrap();
        assert!(disk_only.memory_only);
        assert_eq!(disk_only.r#type, ConversationType::Dm);
        assert_eq!(disk_only.unread_count, 0);
        assert_eq!(conversation_type_of("room:88"), ConversationType::Room);
        assert_eq!(conversation_type_of("dm:88"), ConversationType::Dm);
    }

    #[test]
    fn runtime_rows_sort_by_activity_then_sequence() {
        let rows = merge_conversations(
            &[
                ConversationItem {
                    last_activity_at: Some("2026-12-11T08:00:00.000Z".into()),
                    ..conversation("dm:1")
                },
                ConversationItem {
                    latest_seq: "900".into(),
                    ..conversation("dm:2")
                },
                ConversationItem {
                    last_activity_at: Some("2026-12-11T09:00:00.000Z".into()),
                    ..conversation("dm:3")
                },
            ],
            &[],
        );
        assert_eq!(
            rows.iter().map(|row| row.key.as_str()).collect::<Vec<_>>(),
            vec!["dm:3", "dm:1", "dm:2"]
        );
    }

    #[test]
    fn long_keys_shorten_in_middle_and_short_keys_stay_intact() {
        assert_eq!(ellipsize_key("dm:100000004"), "dm:100000004");
        assert_eq!(ellipsize_key("dm:100000000004"), "dm:1000…0004");
        assert_eq!(ellipsize_key("room:987654321098"), "room:98…1098");
        assert_eq!(ellipsize_key_max("dm:100000000004", 10), "dm:100…004");
        assert_eq!(ellipsize_key("  dm:100000004  "), "dm:100000004");
    }

    #[test]
    fn relative_time_buckets_seconds_minutes_hours_days_and_dates() {
        let now = parse_ts_ms("2026-12-11T12:00:00.000Z").unwrap();
        assert_eq!(
            relative_time("2026-12-11T11:59:30.000Z", now),
            RelativeTime::JustNow
        );
        assert_eq!(
            relative_time("2026-12-11T11:57:00.000Z", now),
            RelativeTime::Minute(3)
        );
        assert_eq!(
            relative_time("2026-12-11T09:00:00.000Z", now),
            RelativeTime::Hour(3)
        );
        assert_eq!(
            relative_time("2026-12-08T12:00:00.000Z", now),
            RelativeTime::Day(3)
        );
        assert_eq!(
            relative_time("2026-11-01T12:00:00.000Z", now),
            RelativeTime::Date(parse_ts_ms("2026-11-01T12:00:00.000Z").unwrap())
        );
        assert_eq!(relative_time(None::<&str>, now), RelativeTime::Date(0));
        assert_eq!(relative_time("not-a-date", now), RelativeTime::Date(0));
        assert_eq!(
            relative_time("2026-12-11T12:00:30.000Z", now),
            RelativeTime::JustNow
        );
    }

    #[test]
    fn dirty_checks_compare_both_memory_files_exactly() {
        let baseline = MemoryDraft {
            memory_md: "# Memory\n- latte".into(),
            summary_md: "summary".into(),
        };
        assert!(!is_memory_dirty(&baseline, &baseline.clone()));
        assert!(is_memory_dirty(
            &MemoryDraft {
                memory_md: "# Memory".into(),
                ..baseline.clone()
            },
            &baseline
        ));
        assert!(is_memory_dirty(
            &MemoryDraft {
                summary_md: "summary ".into(),
                ..baseline.clone()
            },
            &baseline
        ));
    }

    #[test]
    fn editor_refresh_detects_memory_or_summary_changes_only() {
        let memory = MemoryFilesResponse {
            conversation_key: "dm:1".into(),
            memory_md: "# Memory\n- coffee".into(),
            summary_md: "summary".into(),
            raw_count: 3,
            ..MemoryFilesResponse::default()
        };
        assert!(memory_files_editor_changed(None, &memory));
        assert!(!memory_files_editor_changed(Some(&memory), &memory));
        let raw_only = MemoryFilesResponse {
            raw_count: 4,
            ..memory.clone()
        };
        assert!(!memory_files_editor_changed(Some(&memory), &raw_only));
        let memory_changed = MemoryFilesResponse {
            memory_md: "# Memory\n- tea".into(),
            ..memory.clone()
        };
        assert!(memory_files_editor_changed(Some(&memory), &memory_changed));
        let summary_changed = MemoryFilesResponse {
            summary_md: "new summary".into(),
            ..memory.clone()
        };
        assert!(memory_files_editor_changed(Some(&memory), &summary_changed));
    }
}
