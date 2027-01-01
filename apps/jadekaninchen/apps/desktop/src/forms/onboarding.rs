use super::*;
use crate::model::HarnessTestResult;

pub struct OnboardingForm {
    pub mode: OnboardingMode,
    pub step: u8,
    pub label: TextEdit,
    pub account_key: TextEdit,
    pub api_base: TextEdit,
    pub workspace_root: TextEdit,
    pub preset_id: String,
    pub user_selected_preset: bool,
    pub selected_model: String,
    pub model_select_open: bool,
    pub testing: bool,
    pub test_result: Option<HarnessTestResult>,
    pub tested_key: String,
    pub auto_test_key: String,
    pub touched: bool,
    pub edited_label: bool,
    pub edited_key: bool,
    pub edited_api_base: bool,
    pub custom_api_base: bool,
    pub custom_workspace: bool,
    pub submitting: bool,
    pub submit_error: String,
    pub advanced_open: bool,
    pub workspace_advanced_open: bool,
    pub paste_hint: String,
    pub confirm_close: bool,
    pub confirm_unready_harness: bool,
}

impl OnboardingForm {
    pub fn new(
        mode: OnboardingMode,
        default_api_base: &str,
        workspace_root: &str,
        preset_id: &str,
    ) -> Self {
        Self {
            mode,
            step: 1,
            label: edit(""),
            account_key: edit(""),
            api_base: edit(default_api_base),
            workspace_root: edit(workspace_root),
            preset_id: preset_id.to_string(),
            user_selected_preset: false,
            selected_model: String::new(),
            model_select_open: false,
            testing: false,
            test_result: None,
            tested_key: String::new(),
            auto_test_key: String::new(),
            touched: false,
            edited_label: false,
            edited_key: false,
            edited_api_base: false,
            custom_api_base: false,
            custom_workspace: false,
            submitting: false,
            submit_error: String::new(),
            advanced_open: false,
            workspace_advanced_open: false,
            paste_hint: String::new(),
            confirm_close: false,
            confirm_unready_harness: false,
        }
    }

    pub fn step_count(&self) -> u8 {
        match self.mode {
            OnboardingMode::Onboarding => 3,
            OnboardingMode::QuickAdd => 2,
        }
    }

    /// Whether closing the wizard would lose something the user entered.
    pub fn has_input(&self) -> bool {
        [&self.label, &self.account_key]
            .iter()
            .any(|field| !field.text.trim().is_empty())
            || self.custom_api_base
            || self.custom_workspace
    }

    pub fn to_draft(&self) -> crate::logic::onboarding::OnboardingDraft {
        crate::logic::onboarding::OnboardingDraft {
            label: self.label.text.trim().to_string(),
            account_key: self.account_key.text.trim().to_string(),
            api_base: self.api_base.text.trim().to_string(),
            workspace_root: self.workspace_root.text.trim().to_string(),
            preset_id: self.preset_id.clone(),
        }
    }

    pub fn is_review(&self) -> bool {
        self.mode == OnboardingMode::Onboarding && self.step == self.step_count()
    }

    pub fn is_submit_step(&self) -> bool {
        self.is_review()
            || (self.mode == OnboardingMode::QuickAdd && self.step == self.step_count())
    }
}
