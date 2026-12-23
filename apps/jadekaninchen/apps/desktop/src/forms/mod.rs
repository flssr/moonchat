//! Editable form state. Every text input owns a Rune `TextEdit` so focus,
//! selection, IME and undo stay native while the rest of the draft stays plain.

use rune::TextEdit;

pub fn edit(text: &str) -> TextEdit {
    TextEdit::new(text)
}

pub fn text_of(edit: &TextEdit) -> String {
    edit.text.clone()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OnboardingMode {
    Onboarding,
    QuickAdd,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkMode {
    Acp,
    DirectLlm,
}

impl WorkMode {
    pub fn as_str(self) -> &'static str {
        match self {
            WorkMode::Acp => "acp",
            WorkMode::DirectLlm => "direct-llm",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PresetMode {
    New,
    Edit,
    Copy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsTab {
    General,
    Desktop,
    Runtime,
    Cost,
}

impl SettingsTab {
    pub const ALL: [SettingsTab; 4] = [
        SettingsTab::General,
        SettingsTab::Desktop,
        SettingsTab::Runtime,
        SettingsTab::Cost,
    ];

    pub fn label_key(self) -> &'static str {
        match self {
            SettingsTab::General => "settingsTabGeneral",
            SettingsTab::Desktop => "settingsTabDesktop",
            SettingsTab::Runtime => "settingsTabRuntime",
            SettingsTab::Cost => "settingsTabCost",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DetailAnchor {
    Base,
    Persona,
    Policy,
    Credentials,
}

impl DetailAnchor {
    pub const ALL: [DetailAnchor; 4] = [
        DetailAnchor::Base,
        DetailAnchor::Persona,
        DetailAnchor::Policy,
        DetailAnchor::Credentials,
    ];

    pub fn label_key(self) -> &'static str {
        match self {
            DetailAnchor::Base => "detailAnchorBase",
            DetailAnchor::Persona => "detailAnchorPersona",
            DetailAnchor::Policy => "detailAnchorPolicy",
            DetailAnchor::Credentials => "detailAnchorCredentials",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MemoryTab {
    Memory,
    Summary,
    Topics,
    Recall,
}

impl MemoryTab {
    pub const ALL: [MemoryTab; 4] = [
        MemoryTab::Memory,
        MemoryTab::Summary,
        MemoryTab::Topics,
        MemoryTab::Recall,
    ];

    pub fn label_key(self) -> &'static str {
        match self {
            MemoryTab::Memory => "tabMemory",
            MemoryTab::Summary => "tabSummary",
            MemoryTab::Topics => "tabTopics",
            MemoryTab::Recall => "tabRecall",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum LogLevel {
    #[default]
    All,
    Error,
    Warn,
    Info,
    Debug,
}

impl LogLevel {
    pub const ALL: [LogLevel; 5] = [
        LogLevel::All,
        LogLevel::Error,
        LogLevel::Warn,
        LogLevel::Info,
        LogLevel::Debug,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            LogLevel::All => "all",
            LogLevel::Error => "error",
            LogLevel::Warn => "warn",
            LogLevel::Info => "info",
            LogLevel::Debug => "debug",
        }
    }

    pub fn label_key(self) -> &'static str {
        match self {
            LogLevel::All => "logAllLevels",
            LogLevel::Error => "logErrorLevel",
            LogLevel::Warn => "logWarnLevel",
            LogLevel::Info => "logInfoLevel",
            LogLevel::Debug => "logDebugLevel",
        }
    }
}

mod account_detail;
mod mood;
mod onboarding;
mod persona;
mod preset;
mod settings;
mod workbench;
pub use account_detail::*;
pub use mood::*;
pub use onboarding::*;
pub use persona::*;
pub use preset::*;
pub use settings::*;
pub use workbench::*;
