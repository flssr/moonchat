//! Settings save, language update, folder picker and logs export.

use super::*;
use crate::forms::*;
use crate::i18n::Locale;
use crate::logic::{log_filter, settings as settings_logic};
use crate::model::*;
use crate::state::*;
use rune::{FileDialogOptions, Tx};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkspaceTarget {
    Onboarding,
    Settings,
}

pub fn save_settings(s: &mut State) {
    if s.settings.saving {
        return;
    }
    let Some(config) = s.config.clone() else {
        return;
    };
    let draft = s.settings.to_draft();
    let errors = settings_logic::settings_errors(&draft);
    if !errors.is_empty() {
        s.settings.show_errors = true;
        s.settings.error = s.t(errors[0].message_key);
        s.settings.tab = match errors[0].field {
            settings_logic::SettingsField::DebounceMs
            | settings_logic::SettingsField::ChunkPauseMs
            | settings_logic::SettingsField::BacklogThresholdMs => SettingsTab::Runtime,
            _ => SettingsTab::General,
        };
        return;
    }
    if !s.settings.is_dirty(&config, s.locale) {
        return;
    }
    let payload = settings_logic::build_config_payload(&draft);
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.settings.saving = true;
    s.settings.error.clear();
    s.settings.notice.clear();
    let next_locale = crate::format::normalize_locale(Some(&payload.language));
    spawn("save settings", move || {
        let result = client.update_config(&payload);
        handle.update(move |s, _| {
            s.settings.saving = false;
            match result {
                Ok(res) => {
                    let language = res.config.language.clone();
                    s.config = Some(res.config.clone());
                    if let Some(locale) = next_locale {
                        s.set_locale(locale, true);
                    }
                    let locale_code = s.locale.code().to_string();
                    s.settings.load(&res.config, &locale_code, true);
                    s.settings.show_errors = false;
                    s.settings.pending_tab = None;
                    s.pending_nav = None;
                    s.settings.notice = s.t("settingsSaved");
                    let message = s.t("settingsSaved");
                    toast_info(s, message);
                    let _ = language;
                    refresh_core_now(s);
                    refresh_account_now(s);
                }
                Err(err) => {
                    let message = error_text(&err);
                    s.settings.error = message.clone();
                    toast_error(s, message);
                }
            }
        });
    });
}

pub fn update_config_language(s: &mut State, language: &str) {
    let previous_locale = s.locale;
    let previous_user_picked = s.user_picked_locale;
    if let Some(locale) = Locale::normalize(Some(language)) {
        s.set_locale(locale, true);
    }
    update_config_language_with_previous(
        s,
        language,
        previous_locale,
        previous_user_picked,
    );
}

pub fn update_config_language_with_previous(
    s: &mut State,
    language: &str,
    previous_locale: Locale,
    previous_user_picked: bool,
) {
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let had_config = s.config.is_some();
    let previous_config_language = s.config.as_ref().map(|c| c.language.clone());
    let previous_settings_language = s.settings.language.clone();
    if let Some(config) = s.config.as_mut() {
        config.language = language.to_string();
    }
    s.settings.language = Locale::normalize(Some(language))
        .unwrap_or(s.locale)
        .code()
        .to_string();
    let lang = language.to_string();
    spawn("update language", move || {
        let result = client.update_config(&serde_json::json!({ "language": lang }));
        handle.update(move |s, _| match result {
            Ok(res) => {
                let first_config = !had_config || s.settings.loaded_signature.is_empty();
                s.config = Some(res.config.clone());
                if first_config || !s.settings_is_dirty_for_language() {
                    let locale_code = s.locale.code().to_string();
                    s.settings.load(&res.config, &locale_code, true);
                }
            }
            Err(err) => {
                if let (Some(previous), Some(config)) =
                    (previous_config_language.clone(), s.config.as_mut())
                {
                    config.language = previous;
                }
                s.locale = previous_locale;
                s.user_picked_locale = previous_user_picked;
                s.settings.language = previous_settings_language;
                if previous_user_picked {
                    crate::prefs::set(PREF_LOCALE, previous_locale.code());
                } else {
                    crate::prefs::remove(PREF_LOCALE);
                }
                let msg = error_text(&err);
                toast_error(s, msg);
            }
        });
    });
}

trait SettingsLanguageGuard {
    fn settings_is_dirty_for_language(&self) -> bool;
}

impl SettingsLanguageGuard for State {
    fn settings_is_dirty_for_language(&self) -> bool {
        match &self.config {
            Some(config) => self.settings.is_dirty(config, self.locale),
            None => false,
        }
    }
}

pub fn pick_workspace_folder(s: &mut State, tx: &mut Tx, target: WorkspaceTarget) {
    let current = match target {
        WorkspaceTarget::Onboarding => s.onboarding.workspace_root.text.trim().to_string(),
        WorkspaceTarget::Settings => s.settings.workspace_root.text.trim().to_string(),
    };
    let mut options = FileDialogOptions::default();
    options.title = s.t("dialogPickWorkspace");
    if !current.is_empty() {
        options.directory = Some(std::path::PathBuf::from(current));
    }
    tx.open_folder(options, move |s: &mut State, result, _tx| {
        if let Ok(Some(path)) = result {
            let text = path.to_string_lossy().into_owned();
            match target {
                WorkspaceTarget::Onboarding => {
                    s.onboarding.workspace_root.replace_text(text);
                    s.onboarding.custom_workspace = true;
                }
                WorkspaceTarget::Settings => {
                    s.settings.workspace_root.replace_text(text);
                    s.settings.notice.clear();
                }
            }
        }
    });
}

pub fn export_visible_logs(s: &mut State, tx: &mut Tx) {
    let Some(entries) = s.logs.clone() else {
        return;
    };
    let level = match s.logs_form.level {
        LogLevel::All => log_filter::LogLevelFilter::All,
        LogLevel::Error => log_filter::LogLevelFilter::Error,
        LogLevel::Warn => log_filter::LogLevelFilter::Warn,
        LogLevel::Info => log_filter::LogLevelFilter::Info,
        LogLevel::Debug => log_filter::LogLevelFilter::Debug,
    };
    let filter = log_filter::LogFilter {
        level,
        keyword: s.logs_form.keyword.text.clone(),
    };
    let keyed = log_filter::assign_log_keys(&entries);
    let visible = log_filter::filter_keyed_logs(&keyed, &filter);
    let raw: Vec<LogEntry> = visible.into_iter().map(|item| item.entry).collect();
    let text = log_filter::build_log_export(&raw);
    if text.is_empty() {
        return;
    }
    let stamp = crate::format::format_iso_utc(now_ms())
        .replace([':', 'T'], "-")
        .chars()
        .take(19)
        .collect::<String>();
    let mut options = FileDialogOptions::default();
    options.title = s.t("dialogExportLogs");
    options.file_name = Some(format!("jadekaninchen-{stamp}.log"));
    tx.save_file(options, move |s: &mut State, result, _tx| {
        if let Ok(Some(path)) = result {
            match std::fs::write(&path, text.as_bytes()) {
                Ok(()) => {
                    let message = s.tf(
                        "logExported",
                        &[("path", &path.to_string_lossy())],
                    );
                    toast_info(s, message);
                }
                Err(err) => {
                    let message = format!("{err}");
                    toast_error(s, message);
                }
            }
        }
    });
}

pub fn settings_save_shortcut(s: &mut State) -> bool {
    if s.view != ViewKey::Settings {
        return false;
    }
    if s.settings.tab != SettingsTab::General && s.settings.tab != SettingsTab::Runtime {
        return false;
    }
    save_settings(s);
    true
}
