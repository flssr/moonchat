use super::*;
use crate::model::{MemoryFilesResponse, MemorySnippet};
use rune::TextEdit;

pub struct WorkbenchForm {
    pub selected_key: String,
    pub list_collapsed: bool,
    pub files: Option<MemoryFilesResponse>,
    pub memory_md: TextEdit,
    pub summary_md: TextEdit,
    pub baseline: Option<(String, String)>,
    pub loading: bool,
    pub saving: bool,
    pub refreshing: bool,
    pub load_error: String,
    pub save_error: String,
    pub pending_switch: Option<String>,
    pub custom_key: TextEdit,
    pub reload_nonce: u32,
    pub active_tab: MemoryTab,
    pub open_topic: Option<String>,
    pub archive_open: bool,
    pub recall_query: TextEdit,
    pub recall_results: Option<Vec<MemorySnippet>>,
    pub recalling: bool,
    pub recall_error: String,
    pub loaded_account_id: String,
    pub loaded_key: String,
    pub load_seq: u64,
    pub recall_seq: u64,
}

impl Default for WorkbenchForm {
    fn default() -> Self {
        Self {
            selected_key: String::new(),
            list_collapsed: false,
            files: None,
            memory_md: edit(""),
            summary_md: edit(""),
            baseline: None,
            loading: false,
            saving: false,
            refreshing: false,
            load_error: String::new(),
            save_error: String::new(),
            pending_switch: None,
            custom_key: edit(""),
            reload_nonce: 0,
            active_tab: MemoryTab::Memory,
            open_topic: None,
            archive_open: false,
            recall_query: edit(""),
            recall_results: None,
            recalling: false,
            recall_error: String::new(),
            loaded_account_id: String::new(),
            loaded_key: String::new(),
            load_seq: 0,
            recall_seq: 0,
        }
    }
}

impl WorkbenchForm {
    pub fn is_dirty(&self) -> bool {
        match &self.baseline {
            Some((memory, summary)) => {
                self.memory_md.text != *memory || self.summary_md.text != *summary
            }
            None => false,
        }
    }
}
