use super::*;

pub struct OnboardingForm {
    pub mode: OnboardingMode,
    pub step: u8,
    pub label: TextEdit,
    pub account_key: TextEdit,
    pub api_base: TextEdit,
    pub llm_api_key: TextEdit,
    pub workspace_root: TextEdit,
    pub work_mode: WorkMode,
    pub preset_id: String,
    pub touched: bool,
    pub edited_label: bool,
    pub edited_key: bool,
    pub edited_api_base: bool,
    pub custom_api_base: bool,
    pub custom_workspace: bool,
    pub submitting: bool,
    pub submit_error: String,
    pub advanced_open: bool,
    pub paste_hint: String,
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
            llm_api_key: edit(""),
            workspace_root: edit(workspace_root),
            work_mode: WorkMode::Acp,
            preset_id: preset_id.to_string(),
            touched: false,
            edited_label: false,
            edited_key: false,
            edited_api_base: false,
            custom_api_base: false,
            custom_workspace: false,
            submitting: false,
            submit_error: String::new(),
            advanced_open: false,
            paste_hint: String::new(),
        }
    }

    pub fn step_count(&self) -> u8 {
        match self.mode {
            OnboardingMode::Onboarding => 3,
            OnboardingMode::QuickAdd => 2,
        }
    }

    pub fn to_draft(&self) -> crate::logic::onboarding::OnboardingDraft {
        crate::logic::onboarding::OnboardingDraft {
            label: self.label.text.trim().to_string(),
            account_key: self.account_key.text.trim().to_string(),
            api_base: self.api_base.text.trim().to_string(),
            work_mode: match self.work_mode {
                WorkMode::Acp => crate::logic::onboarding::WorkMode::Acp,
                WorkMode::DirectLlm => crate::logic::onboarding::WorkMode::DirectLlm,
            },
            workspace_root: self.workspace_root.text.trim().to_string(),
            preset_id: self.preset_id.clone(),
            llm_api_key: self.llm_api_key.text.trim().to_string(),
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
