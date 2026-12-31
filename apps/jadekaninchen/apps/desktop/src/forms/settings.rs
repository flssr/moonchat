use super::*;
use crate::i18n::Locale;
use crate::model::{default_api_base, GlobalConfig, UpdateCheckResult};
use rune::TextEdit;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UpdateInstallStage {
    #[default]
    Idle,
    Downloading,
    Verifying,
    Installing,
    ReadyToRestart,
    Failed,
}

#[derive(Clone, Debug, Default)]
pub struct UpdateProgressState {
    pub stage: UpdateInstallStage,
    pub received_bytes: u64,
    pub total_bytes: Option<u64>,
    pub error_message: Option<String>,
    pub error_raw: Option<String>,
    pub can_cancel: bool,
    pub can_retry: bool,
    pub cancel_flag: Option<Arc<AtomicBool>>,
}

impl UpdateProgressState {
    pub fn is_busy(&self) -> bool {
        matches!(
            self.stage,
            UpdateInstallStage::Downloading
                | UpdateInstallStage::Verifying
                | UpdateInstallStage::Installing
                | UpdateInstallStage::ReadyToRestart
        )
    }

    pub fn progress_ratio(&self) -> Option<f32> {
        let total = self.total_bytes?;
        if total == 0 {
            return None;
        }
        Some((self.received_bytes as f32 / total as f32).clamp(0.0, 1.0))
    }
}

pub struct SettingsForm {
    pub tab: SettingsTab,
    pub pending_tab: Option<SettingsTab>,
    pub timezone: TextEdit,
    pub language: String,
    pub default_api_base: TextEdit,
    pub default_preset_id: String,
    pub workspace_root: TextEdit,
    pub debounce_ms: TextEdit,
    pub chunk_pause_ms: TextEdit,
    pub backlog_threshold_ms: TextEdit,
    pub saving: bool,
    pub show_errors: bool,
    pub error: String,
    pub notice: String,
    pub runtime_open: bool,
    pub runtime_info_open: bool,
    pub auto_launch: bool,
    pub auto_launch_supported: bool,
    pub auto_launch_busy: bool,
    pub auto_launch_notice: String,
    pub desktop_error: String,
    pub checking_update: bool,
    pub update_channel: String,
    pub update_result: Option<UpdateCheckResult>,
    pub update_progress: UpdateProgressState,
    pub update_error_details_open: bool,
    pub loaded_signature: String,
}

impl Default for SettingsForm {
    fn default() -> Self {
        Self {
            tab: SettingsTab::General,
            pending_tab: None,
            timezone: edit("Asia/Shanghai"),
            language: "en".into(),
            default_api_base: edit(default_api_base()),
            default_preset_id: "opencode".into(),
            workspace_root: edit(""),
            debounce_ms: edit("3000"),
            chunk_pause_ms: edit("400"),
            backlog_threshold_ms: edit("1800000"),
            saving: false,
            show_errors: false,
            error: String::new(),
            notice: String::new(),
            runtime_open: false,
            runtime_info_open: true,
            auto_launch: false,
            auto_launch_supported: cfg!(any(target_os = "windows", target_os = "macos")),
            auto_launch_busy: false,
            auto_launch_notice: String::new(),
            desktop_error: String::new(),
            checking_update: false,
            update_channel: "stable".into(),
            update_result: None,
            update_progress: UpdateProgressState::default(),
            update_error_details_open: false,
            loaded_signature: String::new(),
        }
    }
}

impl SettingsForm {
    pub fn to_draft(&self) -> crate::logic::settings::SettingsDraft {
        crate::logic::settings::SettingsDraft {
            timezone: self.timezone.text.trim().to_string(),
            language: self.language.clone(),
            default_api_base: self.default_api_base.text.trim().to_string(),
            default_preset_id: self.default_preset_id.trim().to_string(),
            workspace_root: self.workspace_root.text.trim().to_string(),
            debounce_ms: self.debounce_ms.text.trim().parse::<i64>().unwrap_or(-1),
            chunk_pause_ms: self.chunk_pause_ms.text.trim().parse::<i64>().unwrap_or(-1),
            backlog_threshold_ms: self
                .backlog_threshold_ms
                .text
                .trim()
                .parse::<i64>()
                .unwrap_or(-1),
        }
    }

    pub fn is_dirty(&self, config: &GlobalConfig, locale: Locale) -> bool {
        let draft = self.to_draft();
        crate::logic::settings::is_settings_dirty(&draft, Some(config), locale)
    }

    pub fn is_tab_dirty(&self, config: &GlobalConfig, tab: SettingsTab, locale: Locale) -> bool {
        let draft = self.to_draft();
        let logic_tab = match self.tab {
            SettingsTab::General => crate::logic::settings::SettingsTab::General,
            SettingsTab::Desktop => crate::logic::settings::SettingsTab::Desktop,
            SettingsTab::Runtime => crate::logic::settings::SettingsTab::Runtime,
            SettingsTab::Cost => crate::logic::settings::SettingsTab::Cost,
        };
        let _ = (tab, logic_tab);
        crate::logic::settings::is_settings_tab_dirty(
            &draft,
            Some(config),
            match tab {
                SettingsTab::General => crate::logic::settings::SettingsTab::General,
                SettingsTab::Desktop => crate::logic::settings::SettingsTab::Desktop,
                SettingsTab::Runtime => crate::logic::settings::SettingsTab::Runtime,
                SettingsTab::Cost => crate::logic::settings::SettingsTab::Cost,
            },
            locale,
        )
    }

    pub fn signature(config: &GlobalConfig, locale: &str) -> String {
        format!(
            "{}|{}|{}|{}|{}|{}|{}|{}|{}",
            config.timezone,
            config.language,
            config.default_api_base,
            config.default_preset_id,
            config.workspace_root.clone().unwrap_or_default(),
            config.debounce_ms,
            config.chunk_pause_ms,
            config.backlog_threshold_ms,
            locale
        )
    }

    pub fn load(&mut self, config: &GlobalConfig, locale: &str, force: bool) {
        let signature = Self::signature(config, locale);
        if !force && self.loaded_signature == signature {
            return;
        }
        let fallback = Locale::from_code(locale).unwrap_or(Locale::En);
        let draft = crate::logic::settings::draft_from_config(Some(config), fallback);
        self.timezone.replace_text(draft.timezone);
        self.language = draft.language;
        self.default_api_base.replace_text(draft.default_api_base);
        self.default_preset_id = draft.default_preset_id;
        self.workspace_root.replace_text(draft.workspace_root);
        self.debounce_ms.replace_text(draft.debounce_ms.to_string());
        self.chunk_pause_ms
            .replace_text(draft.chunk_pause_ms.to_string());
        self.backlog_threshold_ms
            .replace_text(draft.backlog_threshold_ms.to_string());
        self.loaded_signature = signature;
    }
}
