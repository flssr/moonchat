use super::*;
use crate::logic::harness::{
    draft_from_profile, duplicate_profile_draft, harness_draft_dirty, new_custom_draft,
    HarnessDraft,
};
use crate::model::PresetItem;
use rune::TextEdit;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HarnessFormMode {
    Selected,
    NewCustom,
    Duplicate,
}

pub struct HarnessForm {
    pub mode: HarnessFormMode,
    pub loaded_profile_id: String,
    pub brand: String,
    pub builtin: bool,
    pub id: TextEdit,
    pub name: TextEdit,
    pub description: TextEdit,
    pub model: TextEdit,
    pub effort: String,
    pub dsh_profile: TextEdit,
    pub dsh_home: TextEdit,
    pub codex_home: TextEdit,
    pub command_override: TextEdit,
    pub args_override: TextEdit,
    pub cwd: TextEdit,
    pub pass_env: TextEdit,
    pub extra_env: TextEdit,
    pub idle_timeout_ms: TextEdit,
    pub total_timeout_ms: TextEdit,
    pub allow_in_band_fallback: bool,
    pub advanced_open: bool,
    pub model_select_open: bool,
    pub show_errors: bool,
    pub saving: bool,
    pub resetting: bool,
    pub deleting: bool,
    pub confirm_delete: bool,
    pub confirm_reset: bool,
    pub error: String,
    pub notice: String,
    pub baseline: Option<HarnessDraft>,
}

impl Default for HarnessForm {
    fn default() -> Self {
        Self {
            mode: HarnessFormMode::Selected,
            loaded_profile_id: String::new(),
            brand: "opencode".into(),
            builtin: true,
            id: edit(""),
            name: edit(""),
            description: edit(""),
            model: edit(""),
            effort: String::new(),
            dsh_profile: edit("acp"),
            dsh_home: edit(""),
            codex_home: edit(""),
            command_override: edit(""),
            args_override: edit(""),
            cwd: edit(""),
            pass_env: edit(""),
            extra_env: edit(""),
            idle_timeout_ms: edit("45000"),
            total_timeout_ms: edit("180000"),
            allow_in_band_fallback: false,
            advanced_open: false,
            model_select_open: false,
            show_errors: false,
            saving: false,
            resetting: false,
            deleting: false,
            confirm_delete: false,
            confirm_reset: false,
            error: String::new(),
            notice: String::new(),
            baseline: None,
        }
    }
}

impl HarnessForm {
    pub fn load_draft(&mut self, mode: HarnessFormMode, draft: &HarnessDraft, open_advanced: bool) {
        self.mode = mode;
        self.loaded_profile_id = draft.id.clone();
        self.brand = draft.brand.clone();
        self.builtin = draft.builtin;
        self.id.replace_text(draft.id.clone());
        self.name.replace_text(draft.name.clone());
        self.description.replace_text(draft.description.clone());
        self.model.replace_text(draft.model.clone());
        self.effort = draft.effort.clone();
        self.dsh_profile.replace_text(draft.dsh_profile.clone());
        self.dsh_home.replace_text(draft.dsh_home.clone());
        self.codex_home.replace_text(draft.codex_home.clone());
        self.command_override
            .replace_text(draft.command_override.clone());
        self.args_override.replace_text(draft.args_override.clone());
        self.cwd.replace_text(draft.cwd.clone());
        self.pass_env.replace_text(draft.pass_env.clone());
        self.extra_env.replace_text(draft.extra_env.clone());
        self.idle_timeout_ms
            .replace_text(draft.idle_timeout_ms.to_string());
        self.total_timeout_ms
            .replace_text(draft.total_timeout_ms.to_string());
        self.allow_in_band_fallback = draft.allow_in_band_fallback;
        self.advanced_open = open_advanced || draft.brand == "custom";
        self.model_select_open = false;
        self.show_errors = false;
        self.confirm_delete = false;
        self.confirm_reset = false;
        self.error.clear();
        self.notice.clear();
        self.baseline = Some(draft.clone());
    }

    pub fn load_profile(&mut self, profile: &PresetItem) {
        let draft = draft_from_profile(profile);
        let open_adv = draft.brand == "custom";
        self.load_draft(HarnessFormMode::Selected, &draft, open_adv);
    }

    pub fn load_new_custom<S: AsRef<str>>(&mut self, existing_ids: &[S]) {
        let draft = new_custom_draft(existing_ids);
        self.load_draft(HarnessFormMode::NewCustom, &draft, true);
    }

    pub fn load_duplicate<S: AsRef<str>>(&mut self, profile: &PresetItem, existing_ids: &[S]) {
        let draft = duplicate_profile_draft(profile, existing_ids);
        let open_adv = draft.brand == "custom";
        self.load_draft(HarnessFormMode::Duplicate, &draft, open_adv);
    }

    pub fn to_draft(&self) -> HarnessDraft {
        HarnessDraft {
            id: self.id.text.trim().to_string(),
            brand: self.brand.clone(),
            builtin: self.builtin,
            name: self.name.text.trim().to_string(),
            description: self.description.text.trim().to_string(),
            model: self.model.text.trim().to_string(),
            effort: self.effort.trim().to_string(),
            dsh_profile: self.dsh_profile.text.trim().to_string(),
            dsh_home: self.dsh_home.text.trim().to_string(),
            codex_home: self.codex_home.text.trim().to_string(),
            command_override: self.command_override.text.trim().to_string(),
            args_override: self.args_override.text.clone(),
            cwd: self.cwd.text.trim().to_string(),
            pass_env: self.pass_env.text.clone(),
            extra_env: self.extra_env.text.clone(),
            idle_timeout_ms: self
                .idle_timeout_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
            total_timeout_ms: self
                .total_timeout_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
            allow_in_band_fallback: self.allow_in_band_fallback,
        }
    }

    pub fn is_dirty(&self) -> bool {
        if self.mode != HarnessFormMode::Selected {
            return true;
        }
        match &self.baseline {
            Some(baseline) => harness_draft_dirty(&self.to_draft(), baseline),
            None => false,
        }
    }
}
