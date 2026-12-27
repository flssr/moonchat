//! Settings draft comparison, validation and payload construction.

use crate::format::format_duration_human as format_duration_impl;
use crate::i18n::Locale;
use crate::logic::is_http_url;
use crate::model::{default_api_base, GlobalConfig};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsTab {
    General,
    Desktop,
    Runtime,
    Cost,
}

pub const SETTINGS_TABS: [SettingsTab; 4] = [
    SettingsTab::General,
    SettingsTab::Desktop,
    SettingsTab::Runtime,
    SettingsTab::Cost,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettingsField {
    Timezone,
    Language,
    DefaultApiBase,
    WorkspaceRoot,
    DebounceMs,
    ChunkPauseMs,
    BacklogThresholdMs,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SettingsDraft {
    pub timezone: String,
    pub language: String,
    pub default_api_base: String,
    pub default_preset_id: String,
    pub workspace_root: String,
    pub debounce_ms: i64,
    pub chunk_pause_ms: i64,
    pub backlog_threshold_ms: i64,
}

impl Default for SettingsDraft {
    fn default() -> Self {
        Self {
            timezone: "Asia/Shanghai".into(),
            language: "en".into(),
            default_api_base: default_api_base().into(),
            default_preset_id: "opencode-acp".into(),
            workspace_root: String::new(),
            debounce_ms: 3000,
            chunk_pause_ms: 400,
            backlog_threshold_ms: 30 * 60 * 1000,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPayload {
    pub timezone: String,
    pub language: String,
    pub default_api_base: String,
    pub default_preset_id: String,
    pub workspace_root: String,
    pub debounce_ms: i64,
    pub chunk_pause_ms: i64,
    pub backlog_threshold_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SettingsFieldError {
    pub field: SettingsField,
    pub message_key: &'static str,
}

pub const TIMEZONE_PRESETS: [&str; 5] = [
    "Asia/Shanghai",
    "UTC",
    "America/New_York",
    "Europe/London",
    "Asia/Tokyo",
];

pub const CUSTOM_TIMEZONE: &str = "__custom__";
pub const BACKLOG_MIN_MS: i64 = 60_000;

pub fn draft_from_config(config: Option<&GlobalConfig>, fallback_locale: Locale) -> SettingsDraft {
    let defaults = SettingsDraft::default();
    let Some(config) = config else {
        return SettingsDraft {
            language: fallback_locale.code().to_string(),
            ..defaults
        };
    };
    let language = Locale::normalize(Some(&config.language))
        .unwrap_or(fallback_locale)
        .code()
        .to_string();
    SettingsDraft {
        timezone: if config.timezone.is_empty() {
            defaults.timezone
        } else {
            config.timezone.clone()
        },
        language,
        default_api_base: if config.default_api_base.is_empty() {
            defaults.default_api_base
        } else {
            config.default_api_base.clone()
        },
        default_preset_id: if config.default_preset_id.trim().is_empty() {
            defaults.default_preset_id
        } else {
            config.default_preset_id.trim().to_string()
        },
        workspace_root: config.workspace_root.clone().unwrap_or_default(),
        debounce_ms: config.debounce_ms as i64,
        chunk_pause_ms: config.chunk_pause_ms as i64,
        backlog_threshold_ms: config.backlog_threshold_ms as i64,
    }
}

fn text(value: &str) -> String {
    value.trim().to_string()
}

fn general_dirty(draft: &SettingsDraft, base: &SettingsDraft) -> bool {
    text(&draft.timezone) != text(&base.timezone)
        || draft.language != base.language
        || text(&draft.default_api_base) != text(&base.default_api_base)
        || text(&draft.default_preset_id) != text(&base.default_preset_id)
        || text(&draft.workspace_root) != text(&base.workspace_root)
}

fn runtime_dirty(draft: &SettingsDraft, base: &SettingsDraft) -> bool {
    draft.debounce_ms != base.debounce_ms
        || draft.chunk_pause_ms != base.chunk_pause_ms
        || draft.backlog_threshold_ms != base.backlog_threshold_ms
}

pub fn is_settings_dirty(
    draft: &SettingsDraft,
    config: Option<&GlobalConfig>,
    fallback_locale: Locale,
) -> bool {
    let Some(config) = config else {
        return false;
    };
    let base = draft_from_config(Some(config), fallback_locale);
    general_dirty(draft, &base) || runtime_dirty(draft, &base)
}

pub fn is_settings_tab_dirty(
    draft: &SettingsDraft,
    config: Option<&GlobalConfig>,
    tab: SettingsTab,
    fallback_locale: Locale,
) -> bool {
    let Some(config) = config else {
        return false;
    };
    let base = draft_from_config(Some(config), fallback_locale);
    match tab {
        SettingsTab::General => general_dirty(draft, &base),
        SettingsTab::Runtime => runtime_dirty(draft, &base),
        SettingsTab::Desktop | SettingsTab::Cost => false,
    }
}

pub fn build_config_payload(draft: &SettingsDraft) -> SettingsPayload {
    SettingsPayload {
        timezone: text(&draft.timezone),
        language: Locale::normalize(Some(&draft.language))
            .unwrap_or(Locale::En)
            .code()
            .to_string(),
        default_api_base: text(&draft.default_api_base),
        default_preset_id: text(&draft.default_preset_id),
        workspace_root: text(&draft.workspace_root),
        debounce_ms: draft.debounce_ms,
        chunk_pause_ms: draft.chunk_pause_ms,
        backlog_threshold_ms: draft.backlog_threshold_ms,
    }
}

fn valid_timezone_suffix(suffix: &str) -> bool {
    if suffix.is_empty() {
        return false;
    }
    suffix.split('/').all(|segment| {
        !segment.is_empty()
            && segment
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '+')
    })
}

pub fn is_valid_timezone(value: &str) -> bool {
    let zone = value.trim();
    if zone.is_empty() || zone.chars().any(char::is_whitespace) {
        return false;
    }
    if matches!(zone, "UTC" | "GMT" | "UCT" | "Zulu" | "Universal") {
        return true;
    }
    const REGION_PREFIXES: [&str; 14] = [
        "Africa/",
        "America/",
        "Antarctica/",
        "Arctic/",
        "Asia/",
        "Atlantic/",
        "Australia/",
        "Europe/",
        "Indian/",
        "Pacific/",
        "Etc/",
        "US/",
        "Canada/",
        "Mexico/",
    ];
    for prefix in REGION_PREFIXES {
        if let Some(suffix) = zone.strip_prefix(prefix) {
            return valid_timezone_suffix(suffix);
        }
    }
    false
}

pub fn is_preset_timezone(value: &str) -> bool {
    let zone = value.trim();
    TIMEZONE_PRESETS.contains(&zone)
}

pub fn timezone_select_value(value: &str) -> String {
    let zone = value.trim();
    if is_preset_timezone(zone) {
        zone.to_string()
    } else {
        CUSTOM_TIMEZONE.to_string()
    }
}

pub fn settings_errors(draft: &SettingsDraft) -> Vec<SettingsFieldError> {
    let mut errors = Vec::new();
    if !is_valid_timezone(&draft.timezone) {
        errors.push(SettingsFieldError {
            field: SettingsField::Timezone,
            message_key: "settingsErrTimezone",
        });
    }
    if !is_http_url(&draft.default_api_base) {
        errors.push(SettingsFieldError {
            field: SettingsField::DefaultApiBase,
            message_key: "settingsErrApiBase",
        });
    }
    if draft.debounce_ms < 0 {
        errors.push(SettingsFieldError {
            field: SettingsField::DebounceMs,
            message_key: "settingsErrDuration",
        });
    }
    if draft.chunk_pause_ms < 0 {
        errors.push(SettingsFieldError {
            field: SettingsField::ChunkPauseMs,
            message_key: "settingsErrDuration",
        });
    }
    if draft.backlog_threshold_ms < BACKLOG_MIN_MS {
        errors.push(SettingsFieldError {
            field: SettingsField::BacklogThresholdMs,
            message_key: "settingsErrBacklog",
        });
    }
    errors
}

pub fn format_duration_human(ms: f64, locale: Locale) -> String {
    format_duration_impl(ms, locale)
}

pub fn usage_percent(used: f64, cap: f64) -> f64 {
    if !used.is_finite() || !cap.is_finite() || cap <= 0.0 {
        return 0.0;
    }
    ((used / cap) * 100.0).clamp(0.0, 100.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> GlobalConfig {
        GlobalConfig {
            control_host: "127.0.0.1".into(),
            control_port: 17890,
            timezone: "Asia/Shanghai".into(),
            language: "zh-CN".into(),
            default_api_base: "https://api.example.com".into(),
            default_preset_id: "opencode-acp".into(),
            workspace_root: Some(String::new()),
            backlog_threshold_ms: 30 * 60 * 1000,
            debounce_ms: 3000,
            chunk_pause_ms: 400,
        }
    }

    #[test]
    fn draft_mirrored_from_config_is_clean() {
        let draft = draft_from_config(Some(&config()), Locale::En);
        assert!(!is_settings_dirty(&draft, Some(&config()), Locale::En));
        assert!(!is_settings_tab_dirty(
            &draft,
            Some(&config()),
            SettingsTab::General,
            Locale::En
        ));
        assert!(!is_settings_tab_dirty(
            &draft,
            Some(&config()),
            SettingsTab::Runtime,
            Locale::En
        ));
        assert!(settings_errors(&draft).is_empty());
        assert_eq!(draft.language, "zh");
    }

    #[test]
    fn empty_config_language_normalizes_to_fallback_and_stays_clean() {
        let mut raw = config();
        raw.language.clear();
        let draft = draft_from_config(Some(&raw), Locale::En);
        assert_eq!(draft.language, "en");
        assert!(!is_settings_dirty(&draft, Some(&raw), Locale::En));

        let mut tagged = config();
        tagged.language = "zh-CN".into();
        let draft = draft_from_config(Some(&tagged), Locale::En);
        assert_eq!(draft.language, "zh");
        assert!(!is_settings_dirty(&draft, Some(&tagged), Locale::En));
    }

    #[test]
    fn nothing_to_compare_before_first_config() {
        let draft = draft_from_config(None, Locale::En);
        assert!(!is_settings_dirty(&draft, None, Locale::En));
        assert!(!is_settings_tab_dirty(
            &draft,
            None,
            SettingsTab::General,
            Locale::En
        ));
    }

    #[test]
    fn dirty_detection_ignores_whitespace_but_catches_real_edits() {
        let draft = draft_from_config(Some(&config()), Locale::En);
        assert!(!is_settings_dirty(
            &SettingsDraft {
                timezone: " Asia/Shanghai ".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
        assert!(!is_settings_dirty(
            &SettingsDraft {
                default_api_base: "https://api.example.com ".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
        assert!(!is_settings_dirty(
            &SettingsDraft {
                workspace_root: "   ".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));

        assert!(is_settings_dirty(
            &SettingsDraft {
                language: "en-US".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
        assert!(is_settings_dirty(
            &SettingsDraft {
                default_api_base: "https://example.com".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
        assert!(is_settings_dirty(
            &SettingsDraft {
                workspace_root: "D:/work".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
        assert!(is_settings_dirty(
            &SettingsDraft {
                timezone: "UTC".into(),
                ..draft.clone()
            },
            Some(&config()),
            Locale::En
        ));
    }

    #[test]
    fn tab_dirty_markers_only_cover_tabs_that_edit_saved_config() {
        let draft = draft_from_config(Some(&config()), Locale::En);
        let general = SettingsDraft {
            timezone: "UTC".into(),
            ..draft.clone()
        };
        assert!(is_settings_tab_dirty(
            &general,
            Some(&config()),
            SettingsTab::General,
            Locale::En
        ));
        assert!(!is_settings_tab_dirty(
            &general,
            Some(&config()),
            SettingsTab::Runtime,
            Locale::En
        ));
        assert!(!is_settings_tab_dirty(
            &general,
            Some(&config()),
            SettingsTab::Desktop,
            Locale::En
        ));
        assert!(!is_settings_tab_dirty(
            &general,
            Some(&config()),
            SettingsTab::Cost,
            Locale::En
        ));

        let runtime = SettingsDraft {
            debounce_ms: 5000,
            ..draft.clone()
        };
        assert!(is_settings_tab_dirty(
            &runtime,
            Some(&config()),
            SettingsTab::Runtime,
            Locale::En
        ));
        assert!(!is_settings_tab_dirty(
            &runtime,
            Some(&config()),
            SettingsTab::General,
            Locale::En
        ));
        assert!(is_settings_dirty(&runtime, Some(&config()), Locale::En));
    }

    #[test]
    fn save_payload_trims_text_and_becomes_clean_when_applied() {
        let draft = SettingsDraft {
            timezone: " Asia/Tokyo ".into(),
            default_api_base: " https://api.example.com ".into(),
            workspace_root: " D:/workspace ".into(),
            debounce_ms: 5000,
            chunk_pause_ms: 250,
            backlog_threshold_ms: 1_800_000,
            ..draft_from_config(Some(&config()), Locale::En)
        };
        let payload = build_config_payload(&draft);
        assert_eq!(payload.timezone, "Asia/Tokyo");
        assert_eq!(payload.default_api_base, "https://api.example.com");
        assert_eq!(payload.workspace_root, "D:/workspace");
        assert_eq!(payload.debounce_ms, 5000);
        assert_eq!(payload.chunk_pause_ms, 250);
        let json = serde_json::to_value(&payload).unwrap();
        assert_eq!(json["defaultApiBase"], "https://api.example.com");
        assert_eq!(json["backlogThresholdMs"], 1_800_000);

        let saved = GlobalConfig {
            timezone: payload.timezone.clone(),
            language: payload.language.clone(),
            default_api_base: payload.default_api_base.clone(),
            default_preset_id: payload.default_preset_id.clone(),
            workspace_root: Some(payload.workspace_root.clone()),
            debounce_ms: payload.debounce_ms as u64,
            chunk_pause_ms: payload.chunk_pause_ms as u64,
            backlog_threshold_ms: payload.backlog_threshold_ms as u64,
            ..config()
        };
        assert!(!is_settings_dirty(&draft, Some(&saved), Locale::En));
        assert!(settings_errors(&draft).is_empty());
    }

    #[test]
    fn durations_render_in_human_units_across_locales() {
        assert_eq!(format_duration_human(3000.0, Locale::Zh), "3 秒");
        assert_eq!(format_duration_human(400.0, Locale::Zh), "0.4 秒");
        assert_eq!(format_duration_human(1_800_000.0, Locale::Zh), "30 分钟");
        assert_eq!(format_duration_human(3_600_000.0, Locale::Zh), "1 小时");
        assert_eq!(format_duration_human(0.0, Locale::Zh), "0 秒");
        assert_eq!(format_duration_human(90_000.0, Locale::En), "1.5 min");
        assert_eq!(format_duration_human(3000.0, Locale::En), "3 s");
        assert_eq!(format_duration_human(1_800_000.0, Locale::Ja), "30 分");
        assert_eq!(format_duration_human(3_600_000.0, Locale::De), "1 Std.");
        assert_eq!(format_duration_human(-1.0, Locale::En), "—");
    }

    #[test]
    fn common_timezones_map_to_presets_and_anything_else_is_custom() {
        assert!(is_preset_timezone("Asia/Shanghai"));
        assert!(is_preset_timezone("UTC"));
        assert!(!is_preset_timezone("Europe/Berlin"));
        assert_eq!(timezone_select_value("Asia/Tokyo"), "Asia/Tokyo");
        assert_eq!(timezone_select_value("Europe/Berlin"), CUSTOM_TIMEZONE);
        assert_eq!(timezone_select_value(""), CUSTOM_TIMEZONE);

        assert!(is_valid_timezone("Asia/Shanghai"));
        assert!(is_valid_timezone("Europe/Berlin"));
        assert!(is_valid_timezone("UTC"));
        assert!(is_valid_timezone("Etc/GMT+8"));
        assert!(!is_valid_timezone("Mars/Olympus"));
        assert!(!is_valid_timezone("  "));
        assert!(!is_valid_timezone("Asia/"));
    }

    #[test]
    fn field_validation_reports_timezone_api_base_and_numeric_bounds_in_order() {
        let base = draft_from_config(Some(&config()), Locale::En);
        let keys = |draft: &SettingsDraft| {
            settings_errors(draft)
                .into_iter()
                .map(|error| error.message_key)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            keys(&SettingsDraft {
                timezone: String::new(),
                ..base.clone()
            }),
            vec!["settingsErrTimezone"]
        );
        assert_eq!(
            keys(&SettingsDraft {
                default_api_base: "api.example.com".into(),
                ..base.clone()
            }),
            vec!["settingsErrApiBase"]
        );

        let negative = settings_errors(&SettingsDraft {
            debounce_ms: -1,
            chunk_pause_ms: -5,
            ..base.clone()
        });
        assert_eq!(
            negative.into_iter().map(|e| e.field).collect::<Vec<_>>(),
            vec![SettingsField::DebounceMs, SettingsField::ChunkPauseMs]
        );
        assert_eq!(
            settings_errors(&SettingsDraft {
                backlog_threshold_ms: BACKLOG_MIN_MS - 1,
                ..base.clone()
            })
            .into_iter()
            .map(|e| e.field)
            .collect::<Vec<_>>(),
            vec![SettingsField::BacklogThresholdMs]
        );
        assert!(settings_errors(&SettingsDraft {
            backlog_threshold_ms: BACKLOG_MIN_MS,
            ..base
        })
        .is_empty());
    }

    #[test]
    fn usage_percent_clamps_and_tolerates_empty_caps() {
        assert_eq!(usage_percent(5.0, 10.0), 50.0);
        assert_eq!(usage_percent(20.0, 10.0), 100.0);
        assert_eq!(usage_percent(-1.0, 10.0), 0.0);
        assert_eq!(usage_percent(3.0, 0.0), 0.0);
        assert_eq!(usage_percent(f64::NAN, 10.0), 0.0);
    }
}
