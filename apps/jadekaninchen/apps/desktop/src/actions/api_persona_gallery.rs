//! Outer persona gallery actions: context menu, quick activation, single and batch deletion.

use super::*;
use crate::forms::PersonaContextMenu;

pub fn open_persona_context_menu(s: &mut State, persona_id: &str, x: f32, y: f32) {
    if !s.persona_form.busy.is_empty() || s.persona_form.batch_mode || persona_id.is_empty() {
        return;
    }
    let exists = s
        .personas
        .as_ref()
        .is_some_and(|resp| resp.personas.iter().any(|p| p.id == persona_id));
    if !exists {
        return;
    }
    s.persona_form.context_menu = Some(PersonaContextMenu {
        persona_id: persona_id.to_string(),
        x,
        y,
    });
}

pub fn close_persona_context_menu(s: &mut State) {
    s.persona_form.context_menu = None;
}

pub fn activate_persona(s: &mut State, persona_id: &str) {
    s.persona_form.context_menu = None;
    if !s.persona_form.busy.is_empty() || persona_id.is_empty() {
        return;
    }
    let account_id = s.active_account_id();
    if account_id.is_empty() {
        return;
    }
    let Some((current_id, display_name)) = s.personas.as_ref().and_then(|resp| {
        resp.personas.iter().find(|p| p.id == persona_id).map(|p| {
            let name = if p.name.trim().is_empty() {
                p.id.clone()
            } else {
                p.name.clone()
            };
            (resp.current.clone(), name)
        })
    }) else {
        return;
    };
    if current_id == persona_id {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let target_id = persona_id.to_string();
    s.persona_form.busy = "activate".into();
    s.persona_form.notice.clear();
    s.persona_form.error.clear();
    spawn("activate persona", move || {
        let patch = serde_json::json!({ "persona": target_id });
        let result = client.update_account(&account_id, &patch);
        handle.update(move |s, _| {
            if s.active_account_id() != account_id {
                return;
            }
            s.persona_form.busy.clear();
            match result {
                Ok(_) => {
                    if let Some(resp) = s.personas.as_mut() {
                        resp.current = target_id.clone();
                    }
                    if let Some(status) = s.status.as_mut() {
                        if let Some(acc) = status.accounts.iter_mut().find(|a| a.id == account_id) {
                            acc.persona = Some(target_id.clone());
                        }
                    }
                    s.persona_form.synced_signature.clear();
                    s.persona_form.delete_confirm_id = None;
                    s.persona_form.notice =
                        s.tf("personaActivated", &[("name", display_name.as_str())]);
                    refresh_core_now(s);
                    refresh_account_now(s);
                }
                Err(err) => {
                    s.persona_form.error = localized_error_text(s, &err);
                }
            }
        });
    });
}

pub fn request_persona_delete(s: &mut State, persona_id: &str) {
    s.persona_form.context_menu = None;
    if !s.persona_form.busy.is_empty() || s.persona_form.batch_mode {
        return;
    }
    let current_id = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    if !persona_deletable(persona_id, current_id) {
        return;
    }
    s.persona_form.notice.clear();
    s.persona_form.error.clear();
    s.persona_form.delete_confirm_id = Some(persona_id.to_string());
}

pub fn cancel_persona_delete(s: &mut State) {
    if !s.persona_form.busy.is_empty() {
        return;
    }
    s.persona_form.delete_confirm_id = None;
}

pub fn confirm_persona_delete(s: &mut State) {
    let Some(persona_id) = s.persona_form.delete_confirm_id.clone() else {
        return;
    };
    let current_id = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    if !persona_deletable(&persona_id, current_id) {
        s.persona_form.delete_confirm_id = None;
        return;
    }
    run_delete_persona(s, persona_id, false);
}

pub fn enter_persona_batch_mode(s: &mut State) {
    if !s.persona_form.busy.is_empty() {
        return;
    }
    s.persona_form.notice.clear();
    s.persona_form.error.clear();
    s.persona_form.context_menu = None;
    s.persona_form.delete_confirm_id = None;
    s.persona_form.batch_selected.clear();
    s.persona_form.batch_confirming = false;
    s.persona_form.batch_mode = true;
}

pub fn exit_persona_batch_mode(s: &mut State) {
    if !s.persona_form.busy.is_empty() {
        return;
    }
    s.persona_form.clear_batch();
}

pub fn toggle_persona_batch_select(s: &mut State, id: &str) {
    if !s.persona_form.busy.is_empty() || !s.persona_form.batch_mode {
        return;
    }
    let current = s
        .personas
        .as_ref()
        .map(|resp| resp.current.as_str())
        .unwrap_or("default");
    if !persona_deletable(id, current) {
        return;
    }
    if !s.persona_form.batch_selected.remove(id) {
        s.persona_form.batch_selected.insert(id.to_string());
    }
    if s.persona_form.batch_selected.is_empty() {
        s.persona_form.batch_confirming = false;
    }
}

pub fn toggle_persona_batch_select_all(s: &mut State) {
    if !s.persona_form.busy.is_empty() || !s.persona_form.batch_mode {
        return;
    }
    let deletable: Vec<String> = s
        .personas
        .as_ref()
        .map(|resp| {
            let current = resp.current.as_str();
            resp.personas
                .iter()
                .filter(|p| persona_deletable(&p.id, current))
                .map(|p| p.id.clone())
                .collect()
        })
        .unwrap_or_default();
    if deletable.is_empty() {
        s.persona_form.batch_selected.clear();
        s.persona_form.batch_confirming = false;
        return;
    }
    let all_selected = deletable
        .iter()
        .all(|id| s.persona_form.batch_selected.contains(id));
    if all_selected {
        s.persona_form.batch_selected.clear();
        s.persona_form.batch_confirming = false;
    } else {
        s.persona_form.batch_selected = deletable.into_iter().collect();
    }
}

pub fn request_persona_batch_delete(s: &mut State) {
    if !s.persona_form.busy.is_empty() || !s.persona_form.batch_mode {
        return;
    }
    prune_persona_batch_selection(s);
    if !s.persona_form.batch_selected.is_empty() {
        s.persona_form.batch_confirming = true;
    }
}

pub fn cancel_persona_batch_delete(s: &mut State) {
    if !s.persona_form.busy.is_empty() {
        return;
    }
    s.persona_form.batch_confirming = false;
}

pub fn confirm_persona_batch_delete(s: &mut State) {
    if !s.persona_form.busy.is_empty() {
        return;
    }
    let account_id = s.active_account_id();
    if account_id.is_empty() {
        return;
    }
    prune_persona_batch_selection(s);
    let targets: Vec<String> = s.persona_form.batch_selected.iter().cloned().collect();
    if targets.is_empty() {
        s.persona_form.batch_confirming = false;
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.persona_form.busy = "batch-delete".into();
    s.persona_form.notice.clear();
    s.persona_form.error.clear();
    spawn("batch delete personas", move || {
        let mut deleted = Vec::new();
        let mut failures: Vec<(String, String)> = Vec::new();
        for persona_id in targets {
            match client.delete_persona(&account_id, &persona_id) {
                Ok(_) => deleted.push(persona_id),
                Err(err) => failures.push((persona_id, error_text(&err))),
            }
        }
        handle.update(move |s, _| {
            if s.active_account_id() != account_id {
                return;
            }
            s.persona_form.busy.clear();
            s.persona_form.batch_confirming = false;
            for pid in &deleted {
                s.persona_covers
                    .remove(&persona_cover_key(&account_id, pid));
                s.persona_form.batch_selected.remove(pid);
            }
            if let Some(resp) = s.personas.as_mut() {
                resp.personas.retain(|p| !deleted.contains(&p.id));
            }
            s.persona_form.synced_signature.clear();
            if !deleted.is_empty() {
                s.persona_form.notice = s.tf(
                    "personaBatchDeleted",
                    &[("count", &deleted.len().to_string())],
                );
            }
            if failures.is_empty() {
                s.persona_form.clear_batch();
            } else {
                let first_error = failures[0].1.as_str();
                s.persona_form.error = s.tf(
                    "personaBatchDeleteFailed",
                    &[
                        ("count", &failures.len().to_string()),
                        ("error", first_error),
                    ],
                );
            }
            refresh_core_now(s);
            refresh_account_now(s);
        });
    });
}
