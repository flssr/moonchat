//! First-run wizard state machine and overview activation checklist.

use crate::logic::is_http_url;
use crate::model::{AccountItem, HumanError};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OnboardingMode {
    Onboarding,
    QuickAdd,
}

impl OnboardingMode {
    pub fn step_count(self) -> usize {
        match self {
            OnboardingMode::QuickAdd => 2,
            OnboardingMode::Onboarding => 3,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkMode {
    Acp,
    DirectLlm,
}

impl WorkMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            WorkMode::Acp => "acp",
            WorkMode::DirectLlm => "direct-llm",
        }
    }

    pub fn from_code(code: &str) -> WorkMode {
        if code == "direct-llm" {
            WorkMode::DirectLlm
        } else {
            WorkMode::Acp
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum CredentialField {
    Label,
    AccountKey,
    ApiBase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TextField {
    Label,
    AccountKey,
    ApiBase,
    WorkspaceRoot,
    LlmApiKey,
}

#[derive(Clone, PartialEq)]
pub struct OnboardingDraft {
    pub label: String,
    pub account_key: String,
    pub api_base: String,
    pub work_mode: WorkMode,
    pub workspace_root: String,
    pub preset_id: String,
    pub llm_api_key: String,
}

impl std::fmt::Debug for OnboardingDraft {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OnboardingDraft")
            .field("label", &self.label)
            .field(
                "account_key",
                &if self.account_key.is_empty() {
                    ""
                } else {
                    "<redacted>"
                },
            )
            .field("api_base", &self.api_base)
            .field("work_mode", &self.work_mode)
            .field("workspace_root", &self.workspace_root)
            .field("preset_id", &self.preset_id)
            .field(
                "llm_api_key",
                &if self.llm_api_key.is_empty() {
                    ""
                } else {
                    "<redacted>"
                },
            )
            .finish()
    }
}

impl Default for OnboardingDraft {
    fn default() -> Self {
        Self {
            label: String::new(),
            account_key: String::new(),
            api_base: String::new(),
            work_mode: WorkMode::Acp,
            workspace_root: String::new(),
            preset_id: String::new(),
            llm_api_key: String::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct OnboardingState {
    pub mode: OnboardingMode,
    pub step: usize,
    pub draft: OnboardingDraft,
    pub touched: bool,
    pub edited: BTreeSet<CredentialField>,
    pub submitting: bool,
    pub submit_error: String,
}

impl OnboardingState {
    pub fn new(mode: OnboardingMode) -> Self {
        Self::with_draft(mode, OnboardingDraft::default())
    }

    pub fn with_draft(mode: OnboardingMode, draft: OnboardingDraft) -> Self {
        Self {
            mode,
            step: 1,
            draft,
            touched: false,
            edited: BTreeSet::new(),
            submitting: false,
            submit_error: String::new(),
        }
    }
}

pub fn create_onboarding_state(mode: OnboardingMode, draft: OnboardingDraft) -> OnboardingState {
    OnboardingState::with_draft(mode, draft)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CredentialError {
    pub field: CredentialField,
    pub message_key: &'static str,
}

pub fn onboarding_step_count(mode: OnboardingMode) -> usize {
    mode.step_count()
}

/// Resolves the preset shown for a run mode, falling back to the first available preset.
pub fn effective_preset_id(
    work_mode: WorkMode,
    presets: &[crate::model::PresetItem],
    current: &str,
) -> Option<String> {
    let mode_type = work_mode.as_str();
    let filtered: Vec<&crate::model::PresetItem> = presets
        .iter()
        .filter(|preset| preset.r#type == mode_type)
        .collect();
    let pool: Vec<&crate::model::PresetItem> = if filtered.is_empty() {
        presets.iter().collect()
    } else {
        filtered
    };
    pool.iter()
        .find(|preset| preset.id == current)
        .or_else(|| pool.first())
        .map(|preset| preset.id.clone())
}

#[derive(Clone, PartialEq)]
pub enum OnboardingAction {
    Field {
        field: TextField,
        value: String,
    },
    Mode {
        mode: WorkMode,
        preset_id: Option<String>,
    },
    Preset {
        preset_id: String,
    },
    Next,
    Back,
    Touch,
    Submit,
    SubmitFailed {
        message: String,
    },
    Submitted,
}

impl std::fmt::Debug for OnboardingAction {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            OnboardingAction::Field { field, .. } => f
                .debug_struct("Field")
                .field("field", field)
                .field("value", &"<redacted>")
                .finish(),
            OnboardingAction::Mode { mode, preset_id } => f
                .debug_struct("Mode")
                .field("mode", mode)
                .field("preset_id", preset_id)
                .finish(),
            OnboardingAction::Preset { preset_id } => f
                .debug_struct("Preset")
                .field("preset_id", preset_id)
                .finish(),
            OnboardingAction::Next => f.write_str("Next"),
            OnboardingAction::Back => f.write_str("Back"),
            OnboardingAction::Touch => f.write_str("Touch"),
            OnboardingAction::Submit => f.write_str("Submit"),
            OnboardingAction::SubmitFailed { message } => f
                .debug_struct("SubmitFailed")
                .field("message", message)
                .finish(),
            OnboardingAction::Submitted => f.write_str("Submitted"),
        }
    }
}

pub fn is_api_base_valid(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return true;
    }
    is_http_url(trimmed)
}

pub fn credential_errors(draft: &OnboardingDraft) -> Vec<CredentialError> {
    let mut errors = Vec::new();
    if draft.label.trim().is_empty() {
        errors.push(CredentialError {
            field: CredentialField::Label,
            message_key: "onboardingErrLabel",
        });
    }
    if draft.account_key.trim().is_empty() {
        errors.push(CredentialError {
            field: CredentialField::AccountKey,
            message_key: "onboardingErrKey",
        });
    }
    if !is_api_base_valid(&draft.api_base) {
        errors.push(CredentialError {
            field: CredentialField::ApiBase,
            message_key: "onboardingErrApiBase",
        });
    }
    errors
}

pub fn is_step_valid(state: &OnboardingState, step: usize) -> bool {
    if step != 1 {
        return true;
    }
    credential_errors(&state.draft).is_empty()
}

pub fn visible_credential_errors(state: &OnboardingState) -> Vec<CredentialError> {
    let errors = credential_errors(&state.draft);
    if state.touched {
        return errors;
    }
    errors
        .into_iter()
        .filter(|error| state.edited.contains(&error.field))
        .collect()
}

fn mark_edited(edited: &BTreeSet<CredentialField>, field: TextField) -> BTreeSet<CredentialField> {
    let mut next = edited.clone();
    match field {
        TextField::Label => {
            next.insert(CredentialField::Label);
        }
        TextField::AccountKey => {
            next.insert(CredentialField::AccountKey);
        }
        TextField::ApiBase => {
            next.insert(CredentialField::ApiBase);
        }
        TextField::WorkspaceRoot | TextField::LlmApiKey => {}
    }
    next
}

fn set_text_field(draft: &mut OnboardingDraft, field: TextField, value: String) {
    match field {
        TextField::Label => draft.label = value,
        TextField::AccountKey => draft.account_key = value,
        TextField::ApiBase => draft.api_base = value,
        TextField::WorkspaceRoot => draft.workspace_root = value,
        TextField::LlmApiKey => draft.llm_api_key = value,
    }
}

pub fn reduce_onboarding(state: &OnboardingState, action: OnboardingAction) -> OnboardingState {
    let last_step = onboarding_step_count(state.mode);
    let mut next = state.clone();
    match action {
        OnboardingAction::Field { field, value } => {
            set_text_field(&mut next.draft, field, value);
            next.edited = mark_edited(&state.edited, field);
        }
        OnboardingAction::Mode { mode, preset_id } => {
            next.draft.work_mode = mode;
            if let Some(preset_id) = preset_id {
                next.draft.preset_id = preset_id;
            }
        }
        OnboardingAction::Preset { preset_id } => {
            next.draft.preset_id = preset_id;
        }
        OnboardingAction::Next => {
            if state.submitting || state.step >= last_step {
                return state.clone();
            }
            if !is_step_valid(state, state.step) {
                next.touched = true;
                return next;
            }
            next.step = state.step + 1;
            next.touched = false;
            next.edited.clear();
            next.submit_error.clear();
        }
        OnboardingAction::Back => {
            if state.submitting || state.step <= 1 {
                return state.clone();
            }
            next.step = state.step - 1;
            next.touched = false;
            next.edited.clear();
            next.submit_error.clear();
        }
        OnboardingAction::Touch => {
            next.touched = true;
        }
        OnboardingAction::Submit => {
            if state.submitting || state.step != last_step || !is_step_valid(state, state.step) {
                next.touched = true;
                return next;
            }
            next.submitting = true;
            next.submit_error.clear();
        }
        OnboardingAction::SubmitFailed { message } => {
            next.step = last_step;
            next.submitting = false;
            next.submit_error = message;
        }
        OnboardingAction::Submitted => {
            next.submitting = false;
            next.submit_error.clear();
        }
    }
    next
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivationState {
    Done,
    Pending,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActivationItemId {
    Key,
    Connection,
    Message,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActivationItem {
    pub id: ActivationItemId,
    pub state: ActivationState,
    pub sync_state: Option<String>,
    pub error_title: Option<String>,
    pub error_raw: Option<String>,
    pub conversation_count: Option<usize>,
    pub message_count: Option<u64>,
}

fn connected_sync_state(sync_state: &str) -> bool {
    matches!(sync_state, "READY" | "SYNCING" | "LIVE")
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.is_empty())
}

pub fn derive_activation_checklist(
    account: &AccountItem,
    conversation_count: usize,
    fallback_error: Option<&HumanError>,
) -> Vec<ActivationItem> {
    let runtime = &account.runtime;
    let message_count = runtime
        .stats
        .as_ref()
        .map(|stats| stats.inbound_received + stats.outbound_sent)
        .unwrap_or(0);
    let connected = connected_sync_state(&runtime.sync_state);

    let error_title = non_empty(runtime.human_error.as_ref().map(|e| e.title.as_str()))
        .or_else(|| {
            non_empty(
                runtime
                    .last_error
                    .as_deref()
                    .and_then(|text| text.split('\n').next()),
            )
        })
        .or_else(|| {
            if connected {
                None
            } else {
                non_empty(fallback_error.map(|e| e.title.as_str()))
            }
        })
        .unwrap_or("")
        .to_string();
    let error_raw = non_empty(runtime.human_error.as_ref().map(|e| e.raw.as_str()))
        .or_else(|| non_empty(runtime.last_error.as_deref()))
        .or_else(|| {
            if connected {
                None
            } else {
                non_empty(fallback_error.map(|e| e.raw.as_str()))
            }
        })
        .unwrap_or("")
        .to_string();

    let connection_state = if connected {
        ActivationState::Done
    } else if !error_title.is_empty() {
        ActivationState::Failed
    } else {
        ActivationState::Pending
    };

    vec![
        ActivationItem {
            id: ActivationItemId::Key,
            state: if account.has_account_key {
                ActivationState::Done
            } else {
                ActivationState::Failed
            },
            sync_state: None,
            error_title: None,
            error_raw: None,
            conversation_count: None,
            message_count: None,
        },
        ActivationItem {
            id: ActivationItemId::Connection,
            state: connection_state,
            sync_state: Some(runtime.sync_state.clone()),
            error_title: (!error_title.is_empty()).then_some(error_title),
            error_raw: (!error_raw.is_empty()).then_some(error_raw),
            conversation_count: None,
            message_count: None,
        },
        ActivationItem {
            id: ActivationItemId::Message,
            state: if message_count > 0 || conversation_count > 0 {
                ActivationState::Done
            } else {
                ActivationState::Pending
            },
            sync_state: None,
            error_title: None,
            error_raw: None,
            conversation_count: Some(conversation_count),
            message_count: Some(message_count),
        },
    ]
}

pub fn activation_complete(items: &[ActivationItem]) -> bool {
    !items.is_empty() && items.iter().all(|item| item.state == ActivationState::Done)
}

pub fn checklist_storage_key(account_id: &str) -> String {
    format!("jadekaninchen.checklistDismissed.{account_id}")
}

#[cfg(test)]
#[path = "onboarding_tests.rs"]
mod tests;
