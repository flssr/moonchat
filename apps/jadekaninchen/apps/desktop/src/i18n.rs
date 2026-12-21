//! Supported locales, dictionary loading and placeholder interpolation.

use std::collections::HashMap;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Locale {
    Zh,
    #[default]
    En,
    Ja,
    De,
}

impl Locale {
    pub const ALL: [Locale; 4] = [Locale::Zh, Locale::En, Locale::Ja, Locale::De];

    pub const fn code(self) -> &'static str {
        match self {
            Locale::Zh => "zh",
            Locale::En => "en",
            Locale::Ja => "ja",
            Locale::De => "de",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Locale::Zh => "中文",
            Locale::En => "English",
            Locale::Ja => "日本語",
            Locale::De => "Deutsch",
        }
    }

    pub const fn bcp47(self) -> &'static str {
        match self {
            Locale::Zh => "zh-CN",
            Locale::En => "en-US",
            Locale::Ja => "ja-JP",
            Locale::De => "de-DE",
        }
    }

    pub fn from_code(code: &str) -> Option<Locale> {
        match code.trim().to_ascii_lowercase().as_str() {
            "zh" => Some(Locale::Zh),
            "en" => Some(Locale::En),
            "ja" => Some(Locale::Ja),
            "de" => Some(Locale::De),
            _ => None,
        }
    }

    pub fn normalize(raw: Option<&str>) -> Option<Locale> {
        let clean = raw?.trim().to_lowercase();
        if clean.is_empty() {
            return None;
        }
        let primary = clean.split(['-', '_']).next().unwrap_or("");
        Locale::from_code(primary)
    }
}

fn load_dict(raw: &str) -> HashMap<String, String> {
    serde_json::from_str::<HashMap<String, String>>(raw)
        .expect("embedded locale dictionary is valid")
}

pub static ZH_DICT: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| load_dict(include_str!("../assets/locales/zh.json")));
pub static EN_DICT: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| load_dict(include_str!("../assets/locales/en.json")));
pub static JA_DICT: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| load_dict(include_str!("../assets/locales/ja.json")));
pub static DE_DICT: LazyLock<HashMap<String, String>> =
    LazyLock::new(|| load_dict(include_str!("../assets/locales/de.json")));

pub fn dict(locale: Locale) -> &'static HashMap<String, String> {
    match locale {
        Locale::Zh => LazyLock::force(&ZH_DICT),
        Locale::En => LazyLock::force(&EN_DICT),
        Locale::Ja => LazyLock::force(&JA_DICT),
        Locale::De => LazyLock::force(&DE_DICT),
    }
}

/// Explicit user choice wins over the system language list, then English.
pub fn resolve_locale(user_choice: Option<&str>, system_locales: &[String]) -> Locale {
    if let Some(locale) = Locale::normalize(user_choice) {
        return locale;
    }
    for candidate in system_locales {
        if let Some(locale) = Locale::normalize(Some(candidate)) {
            return locale;
        }
    }
    Locale::En
}

fn clean_env_locale(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let base = trimmed.split(['.', '@']).next().unwrap_or("").trim();
    if base.is_empty() {
        return None;
    }
    let upper = base.to_ascii_uppercase();
    if upper == "C" || upper == "POSIX" {
        return None;
    }
    Some(base.replace('_', "-"))
}

/// Reads the OS preferred languages first, then any POSIX locale overrides.
pub fn detect_system_locales() -> Vec<String> {
    let mut locales: Vec<String> = rune::system_languages()
        .into_iter()
        .filter_map(|tag| clean_env_locale(&tag))
        .collect();
    const KEYS: [&str; 4] = ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"];
    for key in KEYS {
        let Ok(raw) = std::env::var(key) else {
            continue;
        };
        for part in raw.split(':') {
            if let Some(clean) = clean_env_locale(part) {
                if !locales.contains(&clean) {
                    locales.push(clean);
                }
            }
        }
    }
    locales
}

pub fn t(locale: Locale, key: &str) -> String {
    if let Some(value) = dict(locale).get(key) {
        return value.clone();
    }
    if locale != Locale::En {
        if let Some(value) = dict(Locale::En).get(key) {
            return value.clone();
        }
    }
    key.to_string()
}

pub const TRAY_OPEN_KEY: &str = "trayOpen";
pub const TRAY_QUIT_KEY: &str = "trayQuit";

/// Tray menu labels for a locale; the native menu is built from these instead
/// of compile-time text so every locale sees its own language.
pub fn tray_labels(locale: Locale) -> (String, String) {
    (t(locale, TRAY_OPEN_KEY), t(locale, TRAY_QUIT_KEY))
}

pub fn tf(locale: Locale, key: &str, params: &[(&str, &str)]) -> String {
    let raw = t(locale, key);
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'{' {
            let mut end = index + 1;
            while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_') {
                end += 1;
            }
            if end > index + 1 && end < bytes.len() && bytes[end] == b'}' {
                let name = &raw[index + 1..end];
                if let Some((_, value)) = params.iter().find(|(key, _)| *key == name) {
                    out.push_str(value);
                }
                index = end + 1;
                continue;
            }
        }
        let ch = raw[index..]
            .chars()
            .next()
            .expect("index is on a char boundary");
        out.push(ch);
        index += ch.len_utf8();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn placeholders(value: &str) -> Vec<String> {
        let bytes = value.as_bytes();
        let mut found = BTreeSet::new();
        let mut index = 0;
        while index < bytes.len() {
            if bytes[index] == b'{' {
                let mut end = index + 1;
                while end < bytes.len()
                    && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_')
                {
                    end += 1;
                }
                if end > index + 1 && end < bytes.len() && bytes[end] == b'}' {
                    found.insert(value[index + 1..end].to_string());
                    index = end + 1;
                    continue;
                }
            }
            index += 1;
        }
        found.into_iter().collect()
    }

    #[test]
    fn supported_locales_match_desktop_list() {
        let options: Vec<(&str, &str, &str)> = Locale::ALL
            .iter()
            .map(|locale| (locale.code(), locale.label(), locale.bcp47()))
            .collect();
        assert_eq!(
            options,
            vec![
                ("zh", "中文", "zh-CN"),
                ("en", "English", "en-US"),
                ("ja", "日本語", "ja-JP"),
                ("de", "Deutsch", "de-DE"),
            ]
        );
        for locale in Locale::ALL {
            assert_eq!(Locale::from_code(locale.code()), Some(locale));
        }
    }

    #[test]
    fn all_four_dictionaries_share_keys_values_and_placeholders() {
        let base = dict(Locale::En);
        let keys: Vec<&String> = base.keys().collect();
        assert!(
            keys.len() >= 300,
            "expected full dictionary, got {}",
            keys.len()
        );
        for locale in Locale::ALL {
            let current = dict(locale);
            assert_eq!(
                current.len(),
                base.len(),
                "key count differs for {}",
                locale.code()
            );
            for (key, en_value) in base {
                let value = current
                    .get(key)
                    .unwrap_or_else(|| panic!("{} missing key {key}", locale.code()));
                assert!(
                    !value.trim().is_empty(),
                    "{} key {key} is empty",
                    locale.code()
                );
                assert_eq!(
                    placeholders(value),
                    placeholders(en_value),
                    "placeholder mismatch for {key} in {}",
                    locale.code()
                );
            }
        }
    }

    #[test]
    fn normalize_and_resolve_follow_priority() {
        assert_eq!(Locale::normalize(Some("zh-CN")), Some(Locale::Zh));
        assert_eq!(Locale::normalize(Some("ja-JP")), Some(Locale::Ja));
        assert_eq!(Locale::normalize(Some("de-AT")), Some(Locale::De));
        assert_eq!(Locale::normalize(Some("en-GB")), Some(Locale::En));
        assert_eq!(Locale::normalize(Some("fr-FR")), None);
        assert_eq!(Locale::normalize(Some("")), None);
        assert_eq!(Locale::normalize(None), None);

        let sys = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            resolve_locale(Some("ja"), &sys(&["de-DE", "zh-CN"])),
            Locale::Ja
        );
        assert_eq!(resolve_locale(None, &sys(&["fr-FR", "de-DE"])), Locale::De);
        assert_eq!(resolve_locale(Some(""), &sys(&["zh-Hans-CN"])), Locale::Zh);
        assert_eq!(
            resolve_locale(Some("invalid"), &sys(&["es-ES"])),
            Locale::En
        );
        assert_eq!(resolve_locale(None, &[]), Locale::En);
    }

    #[test]
    fn clean_env_locale_drops_c_locale_and_encoding() {
        assert_eq!(clean_env_locale("en_US.UTF-8"), Some("en-US".to_string()));
        assert_eq!(clean_env_locale("zh_CN@euro"), Some("zh-CN".to_string()));
        assert_eq!(clean_env_locale("C"), None);
        assert_eq!(clean_env_locale("POSIX"), None);
        assert_eq!(clean_env_locale("  "), None);
    }

    #[test]
    fn translator_falls_back_to_english_then_key() {
        let en_refresh = dict(Locale::En).get("refresh").cloned().unwrap();
        assert_eq!(
            t(Locale::De, "refresh"),
            *dict(Locale::De).get("refresh").unwrap()
        );
        assert_eq!(t(Locale::De, "nonExistentTestKey"), "nonExistentTestKey");
        assert_eq!(t(Locale::En, "refresh"), en_refresh);
        let state_key = t(Locale::En, "stateSyncLabel");
        assert_eq!(
            tf(Locale::En, "stateSyncLabel", &[("state", "LIVE")]),
            state_key.replace("{state}", "LIVE")
        );
        assert_eq!(
            tf(Locale::En, "stateSyncLabel", &[("other", "x")]),
            state_key.replace("{state}", "")
        );
        assert_eq!(tf(Locale::En, "refresh", &[("state", "LIVE")]), en_refresh);
    }

    #[test]
    fn all_persona_validation_keys_exist_everywhere() {
        let keys = [
            "personaName",
            "personaDescription",
            "personaTags",
            "personaTagsPlaceholder",
            "personaDescriptionHint",
            "personaTagsHint",
            "personaRequired",
            "personaErrId",
            "personaErrNameMax",
            "personaErrDescriptionMax",
            "personaErrTagsCount",
            "personaErrTagMax",
            "personaErrBodyMax",
        ];
        for locale in Locale::ALL {
            for key in keys {
                assert!(
                    dict(locale).contains_key(key),
                    "missing key {key} for {}",
                    locale.code()
                );
            }
        }
    }

    #[test]
    fn tray_keys_exist_non_empty_in_every_dictionary() {
        // Presence must be per-dictionary: the English fallback in `t` would
        // otherwise hide a missing translation as a silent English tray.
        for locale in Locale::ALL {
            for key in [TRAY_OPEN_KEY, TRAY_QUIT_KEY] {
                let value = dict(locale)
                    .get(key)
                    .unwrap_or_else(|| panic!("{} missing tray key {key}", locale.code()));
                assert!(
                    !value.trim().is_empty(),
                    "{} tray key {key} is empty",
                    locale.code()
                );
            }
        }
    }

    #[test]
    fn tray_label_set_is_complete_and_localized() {
        let expected = [
            (Locale::Zh, "打开主界面", "退出（停止托管守护进程）"),
            (
                Locale::En,
                "Open main window",
                "Quit (stop the managed daemon)",
            ),
            (
                Locale::Ja,
                "メインウィンドウを開く",
                "終了（管理デーモンを停止）",
            ),
            (
                Locale::De,
                "Hauptfenster öffnen",
                "Beenden (verwalteten Daemon stoppen)",
            ),
        ];
        assert_eq!(expected.len(), Locale::ALL.len());
        for (locale, open, quit) in expected {
            assert_eq!(
                tray_labels(locale),
                (open.to_string(), quit.to_string()),
                "tray labels differ for {}",
                locale.code()
            );
        }
    }
}
