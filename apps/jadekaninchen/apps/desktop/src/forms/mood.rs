use super::*;
use crate::model::ProactiveResponse;
use rune::TextEdit;

pub struct MoodForm {
    pub open: bool,
    pub value: i32,
    pub value_text: TextEdit,
    pub reason: TextEdit,
    pub busy: String,
    pub error: String,
}

impl Default for MoodForm {
    fn default() -> Self {
        Self {
            open: false,
            value: 60,
            value_text: edit("60"),
            reason: edit(""),
            busy: String::new(),
            error: String::new(),
        }
    }
}

pub struct LogsForm {
    pub open: bool,
    pub level: LogLevel,
    pub account_filter: String,
    pub keyword: TextEdit,
    pub following: bool,
    pub expanded: std::collections::BTreeSet<String>,
    pub limit: usize,
    pub preset_seq: u64,
    pub width_or_height: Option<f32>,
}

impl Default for LogsForm {
    fn default() -> Self {
        Self {
            open: false,
            level: LogLevel::All,
            account_filter: String::new(),
            keyword: edit(""),
            following: true,
            expanded: std::collections::BTreeSet::new(),
            limit: 80,
            preset_seq: 0,
            width_or_height: None,
        }
    }
}

pub fn proactive_count_from_response(data: Option<&ProactiveResponse>) -> (usize, usize) {
    match data {
        Some(res) => (
            res.proactive.tracked_count(),
            res.proactive.pending_reminders(),
        ),
        None => (0, 0),
    }
}
