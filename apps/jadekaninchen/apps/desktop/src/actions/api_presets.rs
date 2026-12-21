//! Preset list and editor actions.

use super::*;
use crate::forms::*;
use crate::logic::preset as preset_logic;

pub fn open_preset_new(s: &mut State) {
    let draft = preset_logic::empty_preset_draft(preset_logic::PresetType::Acp);
    s.preset_form.load(PresetMode::New, &draft);
    s.preset_error.clear();
}

pub fn open_preset_edit(s: &mut State, id: &str) {
    let Some(preset) = s.presets.iter().find(|p| p.id == id).cloned() else {
        return;
    };
    let draft = preset_logic::preset_to_draft(&preset);
    s.preset_form.load(PresetMode::Edit, &draft);
    s.preset_error.clear();
}

pub fn open_preset_copy(s: &mut State, id: &str) {
    let Some(preset) = s.presets.iter().find(|p| p.id == id).cloned() else {
        return;
    };
    let ids: Vec<String> = s.presets.iter().map(|p| p.id.clone()).collect();
    let draft = preset_logic::copy_preset_draft(&preset, &ids);
    s.preset_form.load(PresetMode::Copy, &draft);
    s.preset_error.clear();
}

pub fn preset_form_is_dirty(s: &State) -> bool {
    match &s.preset_form.baseline {
        Some(baseline) => preset_logic::preset_draft_dirty(&s.preset_form.to_draft(), baseline),
        None => false,
    }
}

pub fn request_close_preset(s: &mut State) {
    if s.preset_form.saving {
        return;
    }
    if preset_form_is_dirty(s) {
        s.preset_form.confirm_close = true;
        return;
    }
    s.preset_form.open = false;
}

pub fn discard_close_preset(s: &mut State) {
    s.preset_form.confirm_close = false;
    s.preset_form.open = false;
}

pub fn cancel_close_preset(s: &mut State) {
    s.preset_form.confirm_close = false;
}

pub fn save_preset(s: &mut State) {
    if s.preset_form.saving {
        return;
    }
    let draft = s.preset_form.to_draft();
    let errors = preset_logic::preset_errors(&draft);
    if !errors.is_empty() {
        s.preset_form.show_errors = true;
        return;
    }
    let payload = preset_logic::build_preset_payload(&draft);
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.preset_form.saving = true;
    s.preset_form.error.clear();
    spawn("save preset", move || {
        let result = client.save_preset(&payload);
        handle.update(move |s, _| {
            s.preset_form.saving = false;
            match result {
                Ok(_) => {
                    s.preset_form.open = false;
                    s.preset_form.confirm_close = false;
                    let message = s.t("presetSaved");
                    toast_info(s, message);
                    refresh_core_now(s);
                }
                Err(err) => {
                    s.preset_form.error = error_text(&err);
                }
            }
        });
    });
}

pub fn request_delete_preset(s: &mut State, id: &str) {
    s.preset_confirming_delete = Some(id.to_string());
    s.preset_notice = None;
}

pub fn cancel_delete_preset(s: &mut State) {
    s.preset_confirming_delete = None;
}

pub fn confirm_delete_preset(s: &mut State, id: &str) {
    let Some(preset) = s.presets.iter().find(|p| p.id == id).cloned() else {
        return;
    };
    let used_by = preset_logic::preset_usage_count(s.accounts(), &preset.id);
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.preset_error.clear();
    let id_owned = preset.id.clone();
    let name = preset.name.clone();
    spawn("delete preset", move || {
        let result = client.delete_preset(&id_owned);
        handle.update(move |s, _| {
            match result {
                Ok(_) => {
                    s.preset_confirming_delete = None;
                    let message = if used_by > 0 {
                        s.tf(
                            "presetDeletedInUse",
                            &[("name", &name), ("count", &used_by.to_string())],
                        )
                    } else {
                        s.t("presetDeleted")
                    };
                    s.preset_notice = Some((message.clone(), used_by > 0));
                    toast_info(s, message);
                    refresh_core_now(s);
                }
                Err(err) => {
                    s.preset_error = error_text(&err);
                }
            }
        });
    });
}

pub fn preset_usage(s: &State, preset_id: &str) -> usize {
    preset_logic::preset_usage_count(s.accounts(), preset_id)
}
