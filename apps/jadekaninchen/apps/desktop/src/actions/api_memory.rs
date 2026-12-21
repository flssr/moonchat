//! Conversation memory workbench actions.

use super::*;
use crate::state::*;

pub fn request_conversation_switch(s: &mut State, key: &str) {
    let clean = key.trim().to_string();
    if clean.is_empty() || clean == s.workbench.selected_key {
        return;
    }
    if s.workbench.pending_switch.is_some() || s.workbench.loading || s.workbench.saving {
        return;
    }
    if s.workbench.is_dirty() {
        s.workbench.pending_switch = Some(clean);
        return;
    }
    s.workbench.save_error.clear();
    s.workbench.selected_key = clean.clone();
    load_memory_files(s, &clean);
}

pub fn load_memory_files(s: &mut State, key: &str) {
    let account_id = s.active_account_id();
    if account_id.is_empty() || key.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.workbench.load_seq = s.workbench.load_seq.wrapping_add(1);
    let seq = s.workbench.load_seq;
    s.workbench.recall_seq = s.workbench.recall_seq.wrapping_add(1);
    s.workbench.recalling = false;
    s.workbench.loading = true;
    s.workbench.load_error.clear();
    s.workbench.save_error.clear();
    s.workbench.files = None;
    s.workbench.memory_md.replace_text("");
    s.workbench.summary_md.replace_text("");
    s.workbench.baseline = None;
    s.workbench.loaded_key.clear();
    let key_owned = key.to_string();
    spawn("load memory files", move || {
        let result = client.get_memory_files(&account_id, &key_owned);
        handle.update(move |s, _| {
            if s.workbench.load_seq != seq || s.active_account_id() != account_id {
                return;
            }
            s.workbench.loading = false;
            match result {
                Ok(mut files) => {
                    if files.conversation_key.is_empty() {
                        files.conversation_key = key_owned.clone();
                    }
                    s.workbench.memory_md.replace_text(files.memory_md.clone());
                    s.workbench
                        .summary_md
                        .replace_text(files.summary_md.clone());
                    s.workbench.baseline =
                        Some((files.memory_md.clone(), files.summary_md.clone()));
                    s.workbench.loaded_key = key_owned.clone();
                    s.workbench.loaded_account_id = account_id.clone();
                    s.workbench.files = Some(files);
                    s.workbench.recall_results = None;
                    s.workbench.recall_error.clear();
                    s.workbench.recall_query.replace_text("");
                    s.workbench.open_topic = None;
                    s.workbench.archive_open = false;
                    s.workbench.active_tab = crate::forms::MemoryTab::Memory;
                }
                Err(err) => {
                    // Mark this key as attempted so the 2s poller does not retry a broken
                    // load in a loop; the retry button calls load explicitly.
                    s.workbench.loaded_key = key_owned.clone();
                    s.workbench.load_error = error_text(&err);
                }
            }
        });
    });
}

pub fn reload_memory_files(s: &mut State) {
    let key = s.workbench.selected_key.clone();
    load_memory_files(s, &key);
}

pub fn save_memory_files(s: &mut State) {
    if s.workbench.saving || s.workbench.loading {
        return;
    }
    let key = s.workbench.selected_key.clone();
    if key.is_empty() || !s.workbench.is_dirty() {
        return;
    }
    let account_id = s.active_account_id();
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.workbench.saving = true;
    s.workbench.save_error.clear();
    let memory_md = s.workbench.memory_md.text.clone();
    let summary_md = s.workbench.summary_md.text.clone();
    let body = serde_json::json!({
        "memoryMd": memory_md,
        "summaryMd": summary_md,
    });
    spawn("save memory files", move || {
        let result = client.save_memory_files(&account_id, &key, &body);
        handle.update(move |s, _| {
            if s.active_account_id() != account_id || s.workbench.selected_key != key {
                s.workbench.saving = false;
                return;
            }
            s.workbench.saving = false;
            match result {
                Ok(saved) => {
                    let mut files = saved;
                    if files.conversation_key.is_empty() {
                        files.conversation_key = key.clone();
                    }
                    if files.memory_md.is_empty() {
                        files.memory_md = s.workbench.memory_md.text.clone();
                    }
                    if files.summary_md.is_empty() {
                        files.summary_md = s.workbench.summary_md.text.clone();
                    }
                    s.workbench.memory_md.replace_text(files.memory_md.clone());
                    s.workbench
                        .summary_md
                        .replace_text(files.summary_md.clone());
                    s.workbench.baseline =
                        Some((files.memory_md.clone(), files.summary_md.clone()));
                    s.workbench.loaded_key = key.clone();
                    s.workbench.files = Some(files);
                    let message = s.t("memorySaved");
                    toast_info(s, message);
                    if let Some(target) = s.workbench.pending_switch.take() {
                        s.workbench.save_error.clear();
                        s.workbench.selected_key = target.clone();
                        load_memory_files(s, &target);
                    }
                    refresh_account_now(s);
                }
                Err(err) => {
                    let message = error_text(&err);
                    s.workbench.save_error = message.clone();
                    let label = s.t("errorLogs");
                    s.push_toast(
                        message,
                        ToastTone::Error,
                        Some(ToastAction {
                            label,
                            kind: ToastActionKind::OpenLogsForError,
                            account_id: Some(account_id.clone()),
                        }),
                    );
                }
            }
        });
    });
}

pub fn confirm_workbench_discard(s: &mut State) {
    let Some(target) = s.workbench.pending_switch.take() else {
        return;
    };
    s.workbench.save_error.clear();
    s.workbench.selected_key = target.clone();
    load_memory_files(s, &target);
}

pub fn cancel_workbench_switch(s: &mut State) {
    s.workbench.pending_switch = None;
}

pub fn submit_custom_conversation(s: &mut State) {
    let key = s.workbench.custom_key.text.trim().to_string();
    if key.is_empty() {
        return;
    }
    s.workbench.custom_key.replace_text("");
    request_conversation_switch(s, &key);
}

pub fn run_recall(s: &mut State, raw_query: Option<&str>) {
    let account_id = s.active_account_id();
    let conv_key = s.workbench.selected_key.clone();
    if account_id.is_empty() || conv_key.is_empty() || s.workbench.recalling {
        return;
    }
    let query = raw_query
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| s.workbench.recall_query.text.trim().to_string());
    if query.is_empty() {
        return;
    }
    s.workbench.recall_query.replace_text(query.clone());
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.workbench.recalling = true;
    s.workbench.recall_error.clear();
    s.workbench.recall_seq = s.workbench.recall_seq.wrapping_add(1);
    let seq = s.workbench.recall_seq;
    spawn("recall memory", move || {
        let result = client.recall_memory(&account_id, &conv_key, &query, 8);
        handle.update(move |s, _| {
            if s.workbench.recall_seq != seq {
                return;
            }
            s.workbench.recalling = false;
            if s.active_account_id() != account_id || s.workbench.selected_key != conv_key {
                return;
            }
            match result {
                Ok(res) => {
                    s.workbench.recall_results = Some(res.snippets);
                    s.workbench.recall_error.clear();
                }
                Err(err) => {
                    s.workbench.recall_results = Some(Vec::new());
                    s.workbench.recall_error = error_text(&err);
                }
            }
        });
    });
}

pub fn open_conversation_from_overview(s: &mut State, conv_key: &str) {
    s.requested_memory_conv = conv_key.to_string();
    request_view(s, ViewKey::Conversations);
    if s.view == ViewKey::Conversations {
        sync_workbench(s);
    }
}

pub fn refresh_memory_conversations(s: &mut State) {
    let account_id = s.active_account_id();
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    spawn("refresh memory list", move || {
        let result = client.list_memory_conversations(&account_id);
        handle.update(move |s, _| {
            if s.active_account_id() != account_id {
                return;
            }
            match result {
                Ok(res) => {
                    s.memory_conversations = res.conversations;
                    sync_workbench(s);
                }
                Err(err) => {
                    let msg = error_text(&err);
                    s.workbench.load_error = msg;
                }
            }
        });
    });
}

pub fn refresh_conversations(s: &mut State) {
    let account_id = s.active_account_id();
    if account_id.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    refresh_memory_conversations(s);
    spawn("refresh conversations", move || {
        let result = client.account_conversations(&account_id);
        handle.update(move |s, _| {
            if s.active_account_id() != account_id {
                return;
            }
            match result {
                Ok(res) => {
                    s.conversations = res.conversations;
                    sync_workbench(s);
                }
                Err(err) => {
                    let msg = error_text(&err);
                    toast_error(s, msg);
                }
            }
        });
    });
}
