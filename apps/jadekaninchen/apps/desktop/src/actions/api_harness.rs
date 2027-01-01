//! Asynchronous harness discovery, probing, model listing, connection testing,
//! profile CRUD, and built-in reset actions.

use super::*;
use crate::forms::HarnessFormMode;
use crate::logic::harness as harness_logic;
use crate::model::{HarnessBrandMeta, HarnessesSnapshot, PresetItem};
use crate::state::{PendingNav, State, ViewKey};

pub fn brand_meta_for<'a>(s: &'a State, brand: &str) -> Option<&'a HarnessBrandMeta> {
    s.harness_brands.iter().find(|meta| meta.brand == brand)
}

pub fn next_harness_snapshot_gen(s: &mut State) -> u64 {
    s.harness_snapshot_gen = s.harness_snapshot_gen.wrapping_add(1);
    s.harness_snapshot_gen
}

pub fn harness_snapshot_is_latest(s: &State, request_gen: u64) -> bool {
    s.harness_snapshot_gen == request_gen
}

pub fn should_store_harness_test_result(
    s: &State,
    profile_id: &str,
    candidate: &crate::model::HarnessTestResult,
) -> bool {
    let Some(existing) = s.harness_test_results.get(profile_id) else {
        return true;
    };
    match (
        existing.checked_at.as_deref(),
        candidate.checked_at.as_deref(),
    ) {
        (Some(previous), Some(next)) => next >= previous,
        (Some(_), None) => false,
        (None, _) => true,
    }
}

pub fn harness_form_is_dirty(s: &State) -> bool {
    s.harness_form.is_dirty()
}

pub fn sync_harness_selection(s: &mut State, force_reload: bool) {
    if !force_reload && s.harness_form.mode != HarnessFormMode::Selected {
        return;
    }
    let target_id = if s
        .presets
        .iter()
        .any(|profile| profile.id == s.selected_harness_id)
    {
        s.selected_harness_id.clone()
    } else {
        let default_id = s
            .config
            .as_ref()
            .map(|c| c.default_preset_id.as_str())
            .filter(|id| !id.trim().is_empty())
            .unwrap_or(harness_logic::DEFAULT_HARNESS_ID);
        s.presets
            .iter()
            .find(|p| p.id == default_id)
            .or_else(|| s.presets.first())
            .map(|p| p.id.clone())
            .unwrap_or_default()
    };
    if target_id.is_empty() {
        return;
    }
    s.selected_harness_id = target_id.clone();
    let should_load = force_reload
        || s.harness_form.loaded_profile_id != target_id
        || s.harness_form.baseline.is_none();
    if should_load && (force_reload || !s.harness_form.is_dirty()) {
        if let Some(profile) = s.presets.iter().find(|p| p.id == target_id).cloned() {
            s.harness_form.load_profile(&profile);
        }
    }
}

pub fn apply_harnesses_snapshot(s: &mut State, snapshot: HarnessesSnapshot) {
    if !snapshot.brands.is_empty() {
        s.harness_brands = snapshot.brands;
    }
    if !snapshot.profiles.is_empty() {
        s.presets = snapshot.profiles;
    }
    for (id, report) in snapshot.probes {
        s.harness_probes.insert(id, report);
    }
    if !s.harness_probes.is_empty() {
        s.harness_probed_once = true;
    }
    sync_harness_selection(s, false);
    maybe_smart_select_onboarding(s);
}

pub fn maybe_auto_discover_onboarding_models(s: &mut State) {
    let in_step2 = (s.show_onboarding() || s.quick_add_open) && s.onboarding.step == 2;
    if !in_step2 {
        return;
    }
    let selected = selected_onboarding_preset_id(s);
    let is_ready =
        crate::logic::engine_status::harness_probe_verified(s.harness_probes.get(&selected));
    if is_ready
        && !s.harness_models.contains_key(&selected)
        && !s.harness_models_loading.contains(&selected)
    {
        discover_harness_models(s, &selected, false, false);
    }
}

pub fn maybe_auto_test_onboarding_harness(s: &mut State) {
    let in_step2 = (s.show_onboarding() || s.quick_add_open) && s.onboarding.step == 2;
    if !in_step2 || selected_onboarding_harness_verified(s) {
        return;
    }
    let selected = selected_onboarding_preset_id(s);
    let Some(probe) = s.harness_probes.get(&selected) else {
        return;
    };
    let availability = crate::logic::engine_status::probe_availability(probe);
    let model_mismatch_on_verified =
        crate::logic::engine_status::harness_probe_verified(Some(probe))
            && !selected_onboarding_probe_matches_model(s);
    if availability != "unverified" && !model_mismatch_on_verified {
        return;
    }
    if s.onboarding.testing || s.harness_testing.contains(&selected) {
        return;
    }
    let key = current_onboarding_test_key(s);
    if s.onboarding.auto_test_key == key {
        return;
    }
    s.onboarding.auto_test_key = key;
    test_harness(s, &selected, false, true);
}

pub fn maybe_smart_select_onboarding(s: &mut State) {
    if !s.onboarding.user_selected_preset && !s.presets.is_empty() {
        let config_default = s
            .config
            .as_ref()
            .map(|c| c.default_preset_id.as_str())
            .filter(|id| !id.trim().is_empty())
            .unwrap_or(harness_logic::DEFAULT_HARNESS_ID);
        if let Some(picked) = harness_logic::smart_default_onboarding_profile(
            &s.presets,
            &s.harness_probes,
            config_default,
        ) {
            if picked != s.onboarding.preset_id {
                s.onboarding.preset_id = picked;
                s.onboarding.selected_model.clear();
                s.onboarding.test_result = None;
                s.onboarding.tested_key.clear();
                s.onboarding.auto_test_key.clear();
                s.onboarding.testing = false;
                s.onboarding.confirm_unready_harness = false;
            }
        }
    }
    maybe_auto_discover_onboarding_models(s);
    maybe_auto_test_onboarding_harness(s);
}

pub fn fetch_harnesses(s: &mut State, refresh: bool) {
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    if refresh {
        s.harness_probing = true;
    }
    let request_gen = next_harness_snapshot_gen(s);
    spawn("fetch harnesses", move || {
        let result = client.list_harnesses(refresh);
        handle.update(move |s, _| {
            if refresh {
                s.harness_probing = false;
            }
            if !harness_snapshot_is_latest(s, request_gen) {
                return;
            }
            match result {
                Ok(snapshot) => {
                    apply_harnesses_snapshot(s, snapshot);
                }
                Err(err) => {
                    if refresh {
                        let msg = localized_error_text(s, &err);
                        toast_error(s, msg);
                    }
                }
            }
        });
    });
}

pub fn probe_harnesses(s: &mut State, profile_ids: Option<Vec<String>>, live_auth_check: bool) {
    if s.harness_probing {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.harness_probing = true;
    let request_gen = next_harness_snapshot_gen(s);
    spawn("probe harnesses", move || {
        let result = client.probe_harnesses(profile_ids.as_deref(), None, live_auth_check);
        handle.update(move |s, _| {
            s.harness_probing = false;
            if !harness_snapshot_is_latest(s, request_gen) {
                return;
            }
            s.harness_probed_once = true;
            match result {
                Ok(resp) => {
                    for (id, report) in resp.probes {
                        s.harness_probes.insert(id, report);
                    }
                    maybe_smart_select_onboarding(s);
                }
                Err(err) => {
                    let msg = localized_error_text(s, &err);
                    toast_error(s, msg);
                }
            }
        });
    });
}

pub fn discover_harness_models(
    s: &mut State,
    profile_id: &str,
    refresh: bool,
    use_form_draft: bool,
) {
    let id = profile_id.trim().to_string();
    if id.is_empty() || s.harness_models_loading.contains(&id) {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let draft_payload = if use_form_draft {
        let draft = s.harness_form.to_draft();
        let meta = brand_meta_for(s, &draft.brand);
        Some(harness_logic::build_harness_profile_payload(&draft, meta))
    } else {
        None
    };
    s.harness_models_loading.insert(id.clone());
    let id_for_req = id.clone();
    spawn("discover harness models", move || {
        let result = client.discover_harness_models(&id_for_req, refresh, draft_payload.as_ref());
        handle.update(move |s, _| {
            s.harness_models_loading.remove(&id);
            match result {
                Ok(resp) => {
                    s.harness_models.insert(id, resp);
                }
                Err(err) => {
                    let msg = localized_error_text(s, &err);
                    toast_error(s, msg);
                }
            }
        });
    });
}

pub fn test_harness(s: &mut State, profile_id: &str, use_form_draft: bool, onboarding_mode: bool) {
    let id = profile_id.trim().to_string();
    if id.is_empty() || s.harness_testing.contains(&id) {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let draft_payload = if use_form_draft {
        let draft = s.harness_form.to_draft();
        let meta = brand_meta_for(s, &draft.brand);
        Some(harness_logic::build_harness_profile_payload(&draft, meta))
    } else if onboarding_mode && !s.onboarding.selected_model.trim().is_empty() {
        Some(serde_json::json!({ "model": s.onboarding.selected_model.trim() }))
    } else {
        None
    };
    let requested_onboarding = onboarding_mode.then(|| {
        (
            selected_onboarding_preset_id(s),
            s.onboarding.selected_model.trim().to_string(),
        )
    });
    let request_gen = next_harness_snapshot_gen(s);
    s.harness_testing.insert(id.clone());
    if onboarding_mode {
        s.onboarding.testing = true;
        s.onboarding.test_result = None;
        s.onboarding.tested_key.clear();
    }
    let id_for_req = id.clone();
    spawn("test harness", move || {
        let result = client.test_harness(&id_for_req, draft_payload.as_ref());
        let refreshed = client.list_harnesses(false).ok();
        handle.update(move |s, _| {
            s.harness_testing.remove(&id);
            let still_current =
                requested_onboarding
                    .as_ref()
                    .is_none_or(|(requested_preset, requested_model)| {
                        selected_onboarding_preset_id(s) == *requested_preset
                            && s.onboarding.selected_model.trim() == requested_model.as_str()
                    });
            let snapshot_allowed = still_current && harness_snapshot_is_latest(s, request_gen);
            if onboarding_mode && still_current {
                s.onboarding.testing = false;
            }
            let requested_key = requested_onboarding
                .as_ref()
                .map(|(preset, model)| format!("{preset}|{model}"));
            match result {
                Ok(res) => {
                    if onboarding_mode && still_current {
                        s.onboarding.test_result = Some(res.clone());
                        if let Some(key) = requested_key {
                            s.onboarding.tested_key = key;
                        }
                    }
                    if should_store_harness_test_result(s, &id, &res) {
                        s.harness_test_results.insert(id.clone(), res.clone());
                    }
                    if snapshot_allowed {
                        if let Some(snapshot) = refreshed {
                            apply_harnesses_snapshot(s, snapshot);
                        }
                    }
                    if res.ok && snapshot_allowed {
                        let msg =
                            s.tf("harnessTestOkToast", &[("ms", &res.latency_ms.to_string())]);
                        toast_info(s, msg);
                    }
                }
                Err(err) => {
                    let message = localized_error_text(s, &err);
                    let synthetic = crate::model::HarnessTestResult {
                        ok: false,
                        latency_ms: 0,
                        checked_at: None,
                        resolved_command: None,
                        version: None,
                        resolved_model: None,
                        error: Some(human_error(&message)),
                    };
                    if onboarding_mode && still_current {
                        s.onboarding.test_result = Some(synthetic.clone());
                        if let Some(key) = requested_key {
                            s.onboarding.tested_key = key;
                        }
                    }
                    if should_store_harness_test_result(s, &id, &synthetic) {
                        s.harness_test_results.insert(id, synthetic);
                    }
                    if snapshot_allowed {
                        if let Some(snapshot) = refreshed {
                            apply_harnesses_snapshot(s, snapshot);
                        }
                    }
                    if snapshot_allowed {
                        toast_error(s, message);
                    }
                }
            }
        });
    });
}

pub fn save_harness_profile(s: &mut State) {
    if s.harness_form.saving {
        return;
    }
    let draft = s.harness_form.to_draft();
    let errors = harness_logic::validate_harness_draft(&draft);
    if !errors.is_empty() {
        s.harness_form.show_errors = true;
        s.harness_form.error = s.t(errors[0].message_key);
        return;
    }
    let meta = brand_meta_for(s, &draft.brand);
    let payload = harness_logic::build_harness_profile_payload(&draft, meta);
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let saved_id = draft.id.clone();
    s.harness_form.saving = true;
    s.harness_form.error.clear();
    s.harness_form.notice.clear();
    spawn("save harness profile", move || {
        let result = client.save_preset(&payload);
        let refreshed = if result.is_ok() {
            client.list_harnesses(false).ok()
        } else {
            None
        };
        handle.update(move |s, _| {
            s.harness_form.saving = false;
            match result {
                Ok(val) => {
                    if let Some(snapshot) = refreshed {
                        apply_harnesses_snapshot(s, snapshot);
                    } else if let Some(saved) = val
                        .get("profile")
                        .or_else(|| val.get("preset"))
                        .and_then(|v| serde_json::from_value::<PresetItem>(v.clone()).ok())
                    {
                        if let Some(slot) = s.presets.iter_mut().find(|p| p.id == saved.id) {
                            *slot = saved;
                        } else {
                            s.presets.push(saved);
                        }
                    }
                    s.selected_harness_id = saved_id.clone();
                    if let Some(profile) = s.presets.iter().find(|p| p.id == saved_id).cloned() {
                        s.harness_form.load_profile(&profile);
                    }
                    let reloaded_count = val
                        .get("reloadedAccounts")
                        .and_then(serde_json::Value::as_array)
                        .map_or(0, Vec::len);
                    let failed_count = val
                        .get("reloadFailedAccounts")
                        .and_then(serde_json::Value::as_array)
                        .map_or(0, Vec::len);
                    let message = if failed_count > 0 && reloaded_count > 0 {
                        s.tf(
                            "harnessSavedReloadPartial",
                            &[
                                ("reloaded", &reloaded_count.to_string()),
                                ("failed", &failed_count.to_string()),
                            ],
                        )
                    } else if failed_count > 0 {
                        s.tf(
                            "harnessSavedReloadFailed",
                            &[("failed", &failed_count.to_string())],
                        )
                    } else if reloaded_count > 0 {
                        s.tf(
                            "harnessSavedReloaded",
                            &[("count", &reloaded_count.to_string())],
                        )
                    } else {
                        s.t("harnessSaved")
                    };
                    s.harness_form.notice = message.clone();
                    if failed_count > 0 {
                        toast_error(s, message);
                    } else {
                        toast_info(s, message);
                    }
                    refresh_core_now(s);
                }
                Err(err) => {
                    let message = localized_error_text(s, &err);
                    s.harness_form.error = message.clone();
                    toast_error(s, message);
                }
            }
        });
    });
}

pub fn reset_harness_profile(s: &mut State, profile_id: &str) {
    if s.harness_form.resetting {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let id = profile_id.to_string();
    s.harness_form.resetting = true;
    s.harness_form.confirm_reset = false;
    s.harness_form.error.clear();
    spawn("reset harness profile", move || {
        let result = client.reset_harness(&id);
        let refreshed = if result.is_ok() {
            client.list_harnesses(false).ok()
        } else {
            None
        };
        handle.update(move |s, _| {
            s.harness_form.resetting = false;
            match result {
                Ok(res) => {
                    if let Some(snapshot) = refreshed {
                        apply_harnesses_snapshot(s, snapshot);
                    } else if let Some(slot) = s.presets.iter_mut().find(|p| p.id == res.profile.id)
                    {
                        *slot = res.profile.clone();
                    }
                    s.harness_test_results.remove(&id);
                    s.harness_form.load_profile(&res.profile);
                    let message = if res.reloaded_accounts.is_empty() {
                        s.t("harnessResetDone")
                    } else {
                        s.tf(
                            "harnessResetReloaded",
                            &[("count", &res.reloaded_accounts.len().to_string())],
                        )
                    };
                    s.harness_form.notice = message.clone();
                    toast_info(s, message);
                    refresh_core_now(s);
                }
                Err(err) => {
                    s.harness_form.error = localized_error_text(s, &err);
                    let msg = s.harness_form.error.clone();
                    toast_error(s, msg);
                }
            }
        });
    });
}

pub fn delete_custom_profile(s: &mut State, profile_id: &str) {
    if s.harness_form.deleting {
        return;
    }
    let Some(profile) = s.presets.iter().find(|p| p.id == profile_id).cloned() else {
        return;
    };
    if harness_logic::is_builtin_profile(&profile) {
        return;
    }
    let used_by = crate::logic::preset::preset_usage_count(s.accounts(), &profile.id);
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let id = profile.id.clone();
    let name = profile.name.clone();
    s.harness_form.deleting = true;
    s.harness_form.confirm_delete = false;
    s.harness_form.error.clear();
    spawn("delete custom harness", move || {
        let result = client.delete_preset(&id);
        let refreshed = if result.is_ok() {
            client.list_harnesses(false).ok()
        } else {
            None
        };
        handle.update(move |s, _| {
            s.harness_form.deleting = false;
            match result {
                Ok(_) => {
                    s.presets.retain(|p| p.id != id);
                    s.harness_probes.remove(&id);
                    s.harness_models.remove(&id);
                    s.harness_test_results.remove(&id);
                    if let Some(snapshot) = refreshed {
                        apply_harnesses_snapshot(s, snapshot);
                    }
                    s.selected_harness_id = harness_logic::DEFAULT_HARNESS_ID.to_string();
                    sync_harness_selection(s, true);
                    let message = if used_by > 0 {
                        s.tf(
                            "presetDeletedInUse",
                            &[("name", &name), ("count", &used_by.to_string())],
                        )
                    } else {
                        s.t("harnessDeleted")
                    };
                    toast_info(s, message);
                    refresh_core_now(s);
                }
                Err(err) => {
                    let message = localized_error_text(s, &err);
                    s.harness_form.error = message.clone();
                    toast_error(s, message);
                }
            }
        });
    });
}

pub fn set_default_harness(s: &mut State, profile_id: &str) {
    let id = profile_id.trim().to_string();
    if id.is_empty() {
        return;
    }
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let name = s
        .presets
        .iter()
        .find(|p| p.id == id)
        .map(|p| p.name.clone())
        .unwrap_or_else(|| id.clone());
    let body = serde_json::json!({ "defaultPresetId": id });
    spawn("set default harness", move || {
        let result = client.update_config(&body);
        handle.update(move |s, _| match result {
            Ok(res) => {
                s.config = Some(res.config.clone());
                let locale_code = s.locale.code().to_string();
                s.settings.load(&res.config, &locale_code, true);
                let message = s.tf("harnessDefaultUpdated", &[("name", &name)]);
                toast_info(s, message);
                refresh_core_now(s);
            }
            Err(err) => {
                toast_error(s, error_text(&err));
            }
        });
    });
}

pub fn select_harness_profile(s: &mut State, profile_id: &str) {
    if s.harness_form.mode == HarnessFormMode::Selected && s.selected_harness_id == profile_id {
        return;
    }
    if harness_form_is_dirty(s) {
        s.pending_nav = Some(PendingNav::HarnessProfile(profile_id.to_string()));
        return;
    }
    apply_select_harness_profile(s, profile_id);
}

pub fn apply_select_harness_profile(s: &mut State, profile_id: &str) {
    s.selected_harness_id = profile_id.to_string();
    if let Some(profile) = s.presets.iter().find(|p| p.id == profile_id).cloned() {
        s.harness_form.load_profile(&profile);
    }
}

pub fn start_new_custom_harness(s: &mut State) {
    if harness_form_is_dirty(s) {
        s.pending_nav = Some(PendingNav::HarnessNew);
        return;
    }
    apply_new_custom_harness(s);
}

pub fn apply_new_custom_harness(s: &mut State) {
    let ids: Vec<String> = s.presets.iter().map(|p| p.id.clone()).collect();
    s.harness_form.load_new_custom(&ids);
}

pub fn duplicate_harness_profile(s: &mut State, profile_id: &str) {
    if harness_form_is_dirty(s) {
        s.pending_nav = Some(PendingNav::HarnessDuplicate(profile_id.to_string()));
        return;
    }
    apply_duplicate_harness_profile(s, profile_id);
}

pub fn apply_duplicate_harness_profile(s: &mut State, profile_id: &str) {
    let Some(profile) = s.presets.iter().find(|p| p.id == profile_id).cloned() else {
        return;
    };
    let ids: Vec<String> = s.presets.iter().map(|p| p.id.clone()).collect();
    s.harness_form.load_duplicate(&profile, &ids);
}

pub fn discard_harness_draft(s: &mut State) {
    if let Some(profile) = s
        .presets
        .iter()
        .find(|p| p.id == s.selected_harness_id)
        .or_else(|| s.presets.first())
        .cloned()
    {
        s.selected_harness_id = profile.id.clone();
        s.harness_form.load_profile(&profile);
    } else {
        s.harness_form = crate::forms::HarnessForm::default();
    }
    s.pending_nav = None;
}

pub fn open_harness_workbench(s: &mut State, profile_id: &str) {
    let target = profile_id.trim();
    if !target.is_empty() && s.presets.iter().any(|p| p.id == target) {
        s.selected_harness_id = target.to_string();
    }
    if s.view == ViewKey::Presets {
        select_harness_profile(s, &s.selected_harness_id.clone());
    } else {
        request_view(s, ViewKey::Presets);
        if s.view == ViewKey::Presets {
            sync_harness_selection(s, true);
        }
    }
}
