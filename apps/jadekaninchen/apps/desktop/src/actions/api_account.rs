//! Account-scoped mutations: connection, batch, mood, onboarding,
//! account detail, personas and removal.

use super::*;
use crate::forms::*;
use crate::logic::{account_detail, mood, onboarding as onboarding_logic};
use crate::state::*;

pub fn start_connection_action(s: &mut State, account_id: &str, action: &str) {
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let running = s
        .accounts()
        .iter()
        .find(|a| a.id == account_id)
        .map(|a| a.runtime.running)
        .unwrap_or(false);
    s.connection_busy = action.to_string();
    s.connection_error.clear();
    let id = account_id.to_string();
    let id_for_update = id.clone();
    let action_owned = action.to_string();
    spawn("connection action", move || {
        let result = match action_owned.as_str() {
            "restart" => {
                let stop = if running {
                    client.stop_account(&id).map(|_| ())
                } else {
                    Ok(())
                };
                stop.and_then(|_| client.start_account(&id).map(|_| ()))
            }
            "start" => client.start_account(&id).map(|_| ()),
            "stop" => client.stop_account(&id).map(|_| ()),
            _ => Ok(()),
        };
        handle.update(move |s, _| {
            s.connection_busy.clear();
            match result {
                Ok(()) => {
                    s.connection_error.clear();
                    if s.created_start_error
                        .as_ref()
                        .is_some_and(|(id, _)| id == &id_for_update)
                    {
                        s.created_start_error = None;
                    }
                    refresh_all_with(s, Some(client.clone()));
                }
                Err(err) => {
                    let message = localized_error_text(s, &err);
                    s.connection_error = message.clone();
                    if s.active_account_id() == id_for_update {
                        s.created_start_error =
                            Some((id_for_update.clone(), human_error(&message)));
                    }
                    toast_error(s, message);
                }
            }
        });
    });
}

pub fn run_batch_action(s: &mut State, action: &str) {
    if s.batch_running {
        return;
    }
    let targets: Vec<(String, String)> = s
        .accounts()
        .iter()
        .filter(|a| s.checked_accounts.contains(&a.id))
        .map(|a| (a.id.clone(), a.label.clone()))
        .collect();
    if targets.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let action_owned = action.to_string();
    let total = targets.len();
    s.batch_running = true;
    s.batch_progress = Some(BatchProgressView {
        action: action_owned.clone(),
        done: 0,
        total,
        failures: Vec::new(),
    });
    spawn("batch accounts", move || {
        let mut failures: Vec<(String, String, String)> = Vec::new();
        for (index, (id, label)) in targets.iter().enumerate() {
            let result = if action_owned == "start" {
                client.start_account(id).map(|_| ())
            } else {
                client.stop_account(id).map(|_| ())
            };
            if let Err(err) = result {
                failures.push((id.clone(), label.clone(), error_text(&err)));
            }
            let done = index + 1;
            let failures_snapshot = failures.clone();
            let progress_action = action_owned.clone();
            let update_handle = handle.clone();
            update_handle.update(move |s, _| {
                s.batch_progress = Some(BatchProgressView {
                    action: progress_action.clone(),
                    done,
                    total,
                    failures: failures_snapshot.clone(),
                });
            });
        }
        let failures_final = failures.clone();
        handle.update(move |s, _| {
            s.batch_running = false;
            if failures_final.is_empty() {
                s.batch_progress = None;
                s.checked_accounts.clear();
                let key = if action_owned == "start" {
                    "batchStartDone"
                } else {
                    "batchStopDone"
                };
                let message = s.tf(key, &[("count", &total.to_string())]);
                toast_info(s, message);
            }
            refresh_all_with(s, Some(client.clone()));
        });
    });
}

pub fn save_mood(s: &mut State, value: i32, reason: &str) {
    let account_id = s.active_account_id();
    if account_id.is_empty() || !s.mood_form.busy.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let clamped = mood::clamp_mood(f64::from(value));
    let previous = s.mood.clone();
    let previous_value = s.mood_form.value;
    let previous_text = s.mood_form.value_text.text.clone();
    let reason_clean = if reason.trim().is_empty() {
        s.t("moodReasonManual")
    } else {
        reason.trim().to_string()
    };
    let optimistic = mood::build_optimistic_mood(
        previous.as_ref(),
        clamped,
        Some(reason_clean.clone()),
        now_ms(),
    );
    s.mood = Some(optimistic);
    s.mood_form.value = clamped;
    s.mood_form.value_text.replace_text(clamped.to_string());
    s.mood_form.busy = "save".into();
    s.mood_form.error.clear();
    let Some(handle) = s.app_handle.clone() else {
        s.mood_form.busy.clear();
        return;
    };
    spawn("save mood", move || {
        let result = client.set_mood(&account_id, clamped, Some(&reason_clean));
        let account_for_update = account_id.clone();
        handle.update(move |s, _| {
            if s.active_account_id() != account_for_update {
                return;
            }
            s.mood_form.busy.clear();
            match result {
                Ok(_) => {
                    s.mood_form.reason.replace_text("");
                    refresh_account_now(s);
                }
                Err(err) => {
                    s.mood = previous;
                    s.mood_form.value = previous_value;
                    s.mood_form.value_text.replace_text(previous_text);
                    let message = s.tf(
                        "moodUpdateFailed",
                        &[("message", &localized_error_text(s, &err))],
                    );
                    s.mood_form.error = message.clone();
                    toast_error(s, message);
                }
            }
        });
    });
}

pub fn selected_onboarding_preset_id(s: &State) -> String {
    let default_preset_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or(crate::logic::harness::DEFAULT_HARNESS_ID);
    onboarding_logic::effective_preset_id(&s.presets, &s.onboarding.preset_id, default_preset_id)
        .unwrap_or_else(|| default_preset_id.to_string())
}

pub fn current_onboarding_test_key(s: &State) -> String {
    let selected = selected_onboarding_preset_id(s);
    format!("{selected}|{}", s.onboarding.selected_model.trim())
}

pub fn selected_onboarding_probe_matches_model(s: &State) -> bool {
    let selected = selected_onboarding_preset_id(s);
    let stored_model = s
        .presets
        .iter()
        .find(|profile| profile.id == selected)
        .and_then(|profile| profile.model.as_deref())
        .unwrap_or("")
        .trim();
    let chosen = s.onboarding.selected_model.trim();
    chosen.is_empty() || chosen == stored_model
}

pub fn selected_onboarding_probe_verified(s: &State) -> bool {
    let selected = selected_onboarding_preset_id(s);
    selected_onboarding_probe_matches_model(s)
        && crate::logic::engine_status::harness_probe_verified(s.harness_probes.get(&selected))
}

pub fn selected_onboarding_harness_verified(s: &State) -> bool {
    selected_onboarding_probe_verified(s)
        || (s.onboarding.tested_key == current_onboarding_test_key(s)
            && s.onboarding
                .test_result
                .as_ref()
                .is_some_and(|result| result.ok))
}

pub fn selected_onboarding_harness_unready(s: &State) -> bool {
    !selected_onboarding_harness_verified(s)
}

pub fn onboarding_next(s: &mut State) -> bool {
    if s.onboarding.submitting {
        return false;
    }
    if s.onboarding.is_submit_step() {
        return false;
    }
    let errors = onboarding_logic::credential_errors(&s.onboarding.to_draft());
    if !errors.is_empty() {
        s.onboarding.touched = true;
        return false;
    }
    if s.onboarding.step < s.onboarding.step_count() {
        s.onboarding.step += 1;
        s.onboarding.touched = false;
        s.onboarding.edited_label = false;
        s.onboarding.edited_key = false;
        s.onboarding.edited_api_base = false;
        s.onboarding.submit_error.clear();
        s.onboarding.confirm_unready_harness = false;
        if s.onboarding.step == 2 {
            if !s.harness_probed_once && !s.harness_probing {
                probe_harnesses(s, None, false);
            } else {
                maybe_auto_discover_onboarding_models(s);
            }
            maybe_auto_test_onboarding_harness(s);
        }
    }
    true
}

pub fn onboarding_back(s: &mut State) {
    if s.onboarding.submitting {
        return;
    }
    if s.onboarding.step > 1 {
        s.onboarding.step -= 1;
        s.onboarding.touched = false;
        s.onboarding.submit_error.clear();
        s.onboarding.confirm_unready_harness = false;
    }
}

pub fn onboarding_submit_confirmed(s: &mut State) {
    s.onboarding.confirm_unready_harness = true;
    onboarding_submit(s);
}

pub fn onboarding_submit(s: &mut State) {
    if s.onboarding.submitting || !s.onboarding.is_submit_step() {
        return;
    }
    let errors = onboarding_logic::credential_errors(&s.onboarding.to_draft());
    if !errors.is_empty() {
        s.onboarding.touched = true;
        s.onboarding.submit_error = s.t(errors[0].message_key);
        return;
    }
    if selected_onboarding_harness_unready(s) && !s.onboarding.confirm_unready_harness {
        s.onboarding.confirm_unready_harness = true;
        return;
    }
    s.onboarding.confirm_unready_harness = false;
    let Some(client) = client(s) else {
        s.onboarding.submit_error = s.t("daemonDisconnected");
        return;
    };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.onboarding.submitting = true;
    s.onboarding.submit_error.clear();
    let draft = s.onboarding.to_draft();
    let first_account = s.accounts().is_empty();
    let locale = s.locale.code().to_string();
    let default_workspace = s
        .config
        .as_ref()
        .and_then(|c| c.workspace_root.clone())
        .unwrap_or_default();
    let workspace_changed = draft.workspace_root.trim() != default_workspace.trim();
    let workspace_root = draft.workspace_root.trim().to_string();
    let default_preset_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.clone())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(|| crate::logic::harness::DEFAULT_HARNESS_ID.into());
    let selected_preset =
        onboarding_logic::effective_preset_id(&s.presets, &draft.preset_id, &default_preset_id)
            .unwrap_or_else(|| default_preset_id.clone());
    // Persist the chosen harness profile as global default on first-run onboarding only.
    let save_default_preset =
        s.onboarding.mode == OnboardingMode::Onboarding && selected_preset != default_preset_id;
    let selected_model_override = {
        let chosen = s.onboarding.selected_model.trim();
        let existing_model = s
            .presets
            .iter()
            .find(|p| p.id == selected_preset)
            .and_then(|p| p.model.as_deref())
            .unwrap_or("")
            .trim();
        if !chosen.is_empty() && chosen != existing_model {
            s.presets
                .iter()
                .find(|p| p.id == selected_preset)
                .map(|profile| {
                    let mut profile_draft = crate::logic::harness::draft_from_profile(profile);
                    profile_draft.model = chosen.to_string();
                    let meta = brand_meta_for(s, &profile_draft.brand);
                    crate::logic::harness::build_harness_profile_payload(&profile_draft, meta)
                })
        } else {
            None
        }
    };
    let config_preset_id = selected_preset.clone();
    spawn("create account", move || {
        if let Some(profile_payload) = selected_model_override {
            let _ = client.save_preset(&profile_payload);
        }
        if workspace_changed || save_default_preset {
            let mut body = serde_json::Map::new();
            if workspace_changed {
                body.insert("workspaceRoot".into(), workspace_root.into());
            }
            if save_default_preset {
                body.insert("defaultPresetId".into(), config_preset_id.into());
            }
            if let Err(err) = client.update_config(&serde_json::Value::Object(body)) {
                handle.update(move |s, _| {
                    s.onboarding.submitting = false;
                    s.onboarding.submit_error = localized_error_text(s, &err);
                });
                return;
            }
        }
        let mut payload = serde_json::Map::new();
        payload.insert("label".into(), draft.label.trim().into());
        payload.insert("accountKey".into(), draft.account_key.trim().into());
        payload.insert("presetId".into(), selected_preset.into());
        payload.insert("locale".into(), locale.into());
        payload.insert("autoStart".into(), true.into());
        if !draft.api_base.trim().is_empty() {
            payload.insert("apiBase".into(), draft.api_base.trim().into());
        }
        let value = serde_json::Value::Object(payload);
        let result = client.add_account(&value);
        handle.update(move |s, _| {
            s.onboarding.submitting = false;
            match result {
                Ok(created) => {
                    account_created(s, created, first_account);
                    refresh_all_with(s, Some(client.clone()));
                }
                Err(err) => {
                    s.onboarding.submit_error = localized_error_text(s, &err);
                }
            }
        });
    });
}

pub(crate) fn account_created(
    s: &mut State,
    created: crate::model::AccountCreatedResponse,
    first_account: bool,
) {
    let account_id = created.account.id;
    let has_start_error = created.start_error.is_some();
    close_quick_add(s);
    s.created_start_error = created.start_error.map(|err| (account_id.clone(), err));
    // The dialog can open over unsaved edits; never drop them on success.
    if !view_has_unsaved_draft(s) {
        apply_view(s, ViewKey::Overview);
        s.selected_account_id = account_id.clone();
        crate::prefs::set(PREF_ACCOUNT, &account_id);
        s.reset_account_scoped_state();
        s.poll_shared.set_account(&account_id);
    }
    // Defer the full-screen tour when initial start failed so the user sees the error and checklist.
    if first_account && !has_start_error {
        start_first_guide(s);
    }
    let message = s.t("accountCreatedConnecting");
    toast_info(s, message);
}

pub fn save_account_detail(s: &mut State) {
    if s.detail.saving {
        return;
    }
    let Some(account) = s.current_account().cloned() else {
        return;
    };
    if s.detail.account_id != account.id {
        let proactive_now = proactive_config(s).cloned();
        s.detail.load(&account, proactive_now.as_ref(), false);
    }
    let proactive_cfg = proactive_config(s).cloned();
    let drafts = s.detail.to_drafts(&account, proactive_cfg.as_ref());
    let errors = account_detail::account_detail_errors(&drafts, proactive_cfg.as_ref());
    if !errors.is_empty() {
        s.detail.show_errors = true;
        s.detail.error = s.t(errors[0].message_key);
        return;
    }
    let patch = account_detail::build_account_patch(&drafts, &account);
    let proactive_patch = account_detail::build_proactive_patch(&drafts, proactive_cfg.as_ref());
    if patch.is_empty() && proactive_patch.is_none() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.detail.saving = true;
    s.detail.error.clear();
    s.detail.notice.clear();
    let account_id = account.id.clone();
    let account_label = account.label.clone();
    let was_running = account.runtime.running;
    let secrets_changed = patch.account_key.is_some();
    let base_changed = patch
        .label
        .as_deref()
        .is_some_and(|next| next != account.label)
        || patch
            .api_base
            .as_deref()
            .is_some_and(|next| next != account.api_base);
    let preset_changed = patch
        .preset_id
        .as_deref()
        .is_some_and(|next| next != account.preset_id);
    spawn("save account detail", move || {
        let mut failures: Vec<ControlError> = Vec::new();
        let mut update_response = crate::model::AccountUpdateResponse::default();
        if !patch.is_empty() {
            match client.update_account(&account_id, &patch) {
                Ok(resp) => update_response = resp,
                Err(err) => failures.push(err),
            }
        }
        if let Some(proactive) = &proactive_patch {
            if let Err(err) = client.update_proactive(&account_id, proactive) {
                failures.push(err);
            }
        }
        handle.update(move |s, _| {
            if s.active_account_id() != account_id {
                return;
            }
            s.detail.saving = false;
            if !failures.is_empty() {
                let message = failures
                    .iter()
                    .map(|err| localized_error_text(s, err))
                    .collect::<Vec<_>>()
                    .join(" ");
                s.detail.error = message.clone();
                toast_error(s, message);
                return;
            }
            s.detail.show_errors = false;
            s.detail.account_key_replacing = false;
            s.detail.account_key.replace_text("");
            let notice = if update_response.runtime_reloaded {
                if update_response.reset_sessions > 0 {
                    s.tf(
                        "accountDetailHotSwappedSessions",
                        &[("count", &update_response.reset_sessions.to_string())],
                    )
                } else {
                    s.t("accountDetailHotSwapped")
                }
            } else {
                s.tf("accountDetailSaved", &[("label", &account_label)])
            };
            s.detail.notice = notice.clone();
            refresh_all_with(s, Some(client.clone()));
            if was_running
                && (secrets_changed
                    || base_changed
                    || (preset_changed && !update_response.runtime_reloaded))
            {
                let message = s.t("accountDetailSavedRestart");
                let label = s.t("restartNow");
                s.push_toast(
                    message,
                    ToastTone::Info,
                    Some(ToastAction {
                        label,
                        kind: ToastActionKind::RestartCurrentAccount,
                        account_id: Some(account_id.clone()),
                    }),
                );
            } else {
                toast_info(s, notice);
            }
        });
    });
}

pub fn remove_account(s: &mut State) {
    if s.detail.removing {
        return;
    }
    let account_id = s.active_account_id();
    if account_id.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.detail.removing = true;
    s.detail.remove_error.clear();
    spawn("remove account", move || {
        let result = client.delete_account(&account_id);
        handle.update(move |s, _| {
            s.detail.removing = false;
            match result {
                Ok(_) => {
                    s.detail.remove_confirm = false;
                    s.overview_sub_view = OverviewSubView::Summary;
                    s.detail_anchor = DetailAnchor::Base;
                    s.selected_account_id.clear();
                    s.reset_account_scoped_state();
                    let message = s.t("accountRemoved");
                    toast_info(s, message);
                    refresh_all_with(s, Some(client.clone()));
                }
                Err(err) => {
                    s.detail.remove_error = localized_error_text(s, &err);
                }
            }
        });
    });
}
