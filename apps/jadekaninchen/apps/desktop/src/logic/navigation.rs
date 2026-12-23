//! Shell view keys, hash/storage persistence and header clock formatting.

pub use crate::format::format_clock_time;
use crate::format::{format_relative_time as format_relative, TsInput};
use crate::i18n::Locale;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ViewKey {
    Overview,
    Conversations,
    Presets,
    Settings,
}

impl ViewKey {
    pub const ALL: [ViewKey; 4] = [
        ViewKey::Overview,
        ViewKey::Conversations,
        ViewKey::Presets,
        ViewKey::Settings,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            ViewKey::Overview => "overview",
            ViewKey::Conversations => "conversations",
            ViewKey::Presets => "presets",
            ViewKey::Settings => "settings",
        }
    }

    pub fn from_exact(value: &str) -> Option<ViewKey> {
        match value {
            "overview" => Some(ViewKey::Overview),
            "conversations" => Some(ViewKey::Conversations),
            "presets" => Some(ViewKey::Presets),
            "settings" => Some(ViewKey::Settings),
            _ => None,
        }
    }
}

pub const VIEW_STORAGE_KEY: &str = "jadekaninchen.view";
pub const RAIL_STORAGE_KEY: &str = "jadekaninchen.railCollapsed";

pub trait StorageLike {
    fn get_item(&self, key: &str) -> Result<Option<String>, String>;
    fn set_item(&mut self, key: &str, value: &str) -> Result<(), String>;
}

#[derive(Clone, Debug, Default)]
pub struct MemoryStorage {
    data: BTreeMap<String, String>,
}

impl MemoryStorage {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_pairs(entries: &[(&str, &str)]) -> Self {
        let mut storage = Self::new();
        for (key, value) in entries {
            storage.data.insert((*key).to_string(), (*value).to_string());
        }
        storage
    }

    pub fn data(&self) -> &BTreeMap<String, String> {
        &self.data
    }

    pub fn data_mut(&mut self) -> &mut BTreeMap<String, String> {
        &mut self.data
    }
}

impl StorageLike for MemoryStorage {
    fn get_item(&self, key: &str) -> Result<Option<String>, String> {
        Ok(self.data.get(key).cloned())
    }

    fn set_item(&mut self, key: &str, value: &str) -> Result<(), String> {
        self.data.insert(key.to_string(), value.to_string());
        Ok(())
    }
}

pub fn is_view_key(value: &str) -> bool {
    ViewKey::from_exact(value).is_some()
}

pub fn parse_view_from_hash(hash: Option<&str>) -> Option<ViewKey> {
    let raw = hash?.trim();
    let raw = raw.strip_prefix('#').unwrap_or(raw);
    let raw = raw.strip_prefix('/').unwrap_or(raw);
    let cut = match raw.find(|ch| ch == '/' || ch == '?' || ch == '#') {
        Some(index) => &raw[..index],
        None => raw,
    };
    ViewKey::from_exact(&cut.to_lowercase())
}

pub fn view_to_hash(view: ViewKey) -> String {
    format!("#/{}", view.as_str())
}

fn safe_get<S: StorageLike + ?Sized>(storage: Option<&S>, key: &str) -> Option<String> {
    let storage = storage?;
    storage.get_item(key).ok().flatten()
}

fn safe_set<S: StorageLike + ?Sized>(storage: Option<&mut S>, key: &str, value: &str) {
    if let Some(storage) = storage {
        let _ = storage.set_item(key, value);
    }
}

pub fn read_stored_view<S: StorageLike + ?Sized>(storage: Option<&S>) -> ViewKey {
    let raw = safe_get(storage, VIEW_STORAGE_KEY);
    raw.as_deref()
        .and_then(ViewKey::from_exact)
        .unwrap_or(ViewKey::Overview)
}

pub fn write_stored_view<S: StorageLike + ?Sized>(storage: Option<&mut S>, view: ViewKey) {
    safe_set(storage, VIEW_STORAGE_KEY, view.as_str());
}

pub fn read_rail_collapsed<S: StorageLike + ?Sized>(storage: Option<&S>) -> bool {
    safe_get(storage, RAIL_STORAGE_KEY).as_deref() == Some("1")
}

pub fn write_rail_collapsed<S: StorageLike + ?Sized>(
    storage: Option<&mut S>,
    collapsed: bool,
) {
    safe_set(storage, RAIL_STORAGE_KEY, if collapsed { "1" } else { "0" });
}

pub fn resolve_initial_view(
    hash: Option<&str>,
    stored: Option<&str>,
    allow_hash: bool,
) -> ViewKey {
    if allow_hash {
        if let Some(view) = parse_view_from_hash(hash) {
            return view;
        }
    }
    stored
        .and_then(ViewKey::from_exact)
        .unwrap_or(ViewKey::Overview)
}

pub fn format_relative_time(ts: impl TsInput, now_ms: i64, locale: Locale) -> String {
    format_relative(ts, locale, now_ms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::local_offset_or_utc;
    use time::{Date, Month, PrimitiveDateTime, Time};

    fn local_ms(year: i32, month: u8, day: u8, h: u8, m: u8, s: u8) -> i64 {
        let offset = local_offset_or_utc();
        let date =
            Date::from_calendar_date(year, Month::try_from(month).unwrap(), day).unwrap();
        let time = Time::from_hms(h, m, s).unwrap();
        let dt = PrimitiveDateTime::new(date, time).assume_offset(offset);
        dt.unix_timestamp() * 1000 + dt.millisecond() as i64
    }

    struct ThrowingStorage;

    impl StorageLike for ThrowingStorage {
        fn get_item(&self, _key: &str) -> Result<Option<String>, String> {
            Err("storage disabled".into())
        }

        fn set_item(&mut self, _key: &str, _value: &str) -> Result<(), String> {
            Err("storage disabled".into())
        }
    }

    #[test]
    fn view_keys_accept_only_four_shell_views() {
        assert!(is_view_key("overview"));
        assert!(is_view_key("conversations"));
        assert!(is_view_key("presets"));
        assert!(is_view_key("settings"));
        assert!(!is_view_key("logs"));
        assert!(!is_view_key(""));
    }

    #[test]
    fn parse_hash_accepts_hash_and_slash_forms() {
        assert_eq!(parse_view_from_hash(Some("#/presets")), Some(ViewKey::Presets));
        assert_eq!(parse_view_from_hash(Some("#presets")), Some(ViewKey::Presets));
        assert_eq!(
            parse_view_from_hash(Some("/conversations")),
            Some(ViewKey::Conversations)
        );
        assert_eq!(parse_view_from_hash(Some("settings")), Some(ViewKey::Settings));
        assert_eq!(
            parse_view_from_hash(Some("#/SETTINGS")),
            Some(ViewKey::Settings)
        );
        assert_eq!(
            parse_view_from_hash(Some("#/presets?tab=env")),
            Some(ViewKey::Presets)
        );
    }

    #[test]
    fn parse_hash_rejects_unknown_or_empty_values() {
        assert_eq!(parse_view_from_hash(Some("")), None);
        assert_eq!(parse_view_from_hash(None), None);
        assert_eq!(parse_view_from_hash(Some("#/logs")), None);
        assert_eq!(
            parse_view_from_hash(Some("#/overview/extra")),
            Some(ViewKey::Overview)
        );
        assert_eq!(parse_view_from_hash(Some("#")), None);
    }

    #[test]
    fn view_hash_round_trips() {
        for view in ViewKey::ALL {
            assert_eq!(parse_view_from_hash(Some(&view_to_hash(view))), Some(view));
        }
    }

    #[test]
    fn resolve_initial_view_prefers_valid_hash_in_browser_mode() {
        assert_eq!(
            resolve_initial_view(Some("#/presets"), Some("conversations"), true),
            ViewKey::Presets
        );
        assert_eq!(
            resolve_initial_view(Some("#/presets"), Some("conversations"), false),
            ViewKey::Conversations
        );
    }

    #[test]
    fn resolve_initial_view_falls_back_from_invalid_hash_to_storage_then_overview() {
        assert_eq!(
            resolve_initial_view(Some("#/nope"), Some("settings"), true),
            ViewKey::Settings
        );
        assert_eq!(
            resolve_initial_view(Some("#/nope"), None, true),
            ViewKey::Overview
        );
        assert_eq!(
            resolve_initial_view(None, Some("bogus"), true),
            ViewKey::Overview
        );
    }

    #[test]
    fn stored_view_reads_writes_and_tolerates_broken_storage() {
        let mut storage = MemoryStorage::new();
        assert_eq!(read_stored_view(Some(&storage)), ViewKey::Overview);
        write_stored_view(Some(&mut storage), ViewKey::Presets);
        assert_eq!(
            storage.data().get(VIEW_STORAGE_KEY).map(String::as_str),
            Some("presets")
        );
        assert_eq!(read_stored_view(Some(&storage)), ViewKey::Presets);

        storage
            .data_mut()
            .insert(VIEW_STORAGE_KEY.into(), "trash".into());
        assert_eq!(read_stored_view(Some(&storage)), ViewKey::Overview);

        let mut broken = ThrowingStorage;
        assert_eq!(read_stored_view(Some(&broken)), ViewKey::Overview);
        write_stored_view(Some(&mut broken), ViewKey::Settings);
        assert_eq!(read_stored_view(None::<&MemoryStorage>), ViewKey::Overview);
    }

    #[test]
    fn rail_collapsed_only_trusts_explicit_one() {
        let mut storage = MemoryStorage::new();
        assert!(!read_rail_collapsed(Some(&storage)));
        write_rail_collapsed(Some(&mut storage), true);
        assert_eq!(
            storage.data().get(RAIL_STORAGE_KEY).map(String::as_str),
            Some("1")
        );
        assert!(read_rail_collapsed(Some(&storage)));
        write_rail_collapsed(Some(&mut storage), false);
        assert!(!read_rail_collapsed(Some(&storage)));

        storage
            .data_mut()
            .insert(RAIL_STORAGE_KEY.into(), "true".into());
        assert!(!read_rail_collapsed(Some(&storage)));
        assert!(!read_rail_collapsed(Some(&ThrowingStorage)));
    }

    #[test]
    fn clock_time_renders_zero_padded_local_hms() {
        assert_eq!(
            format_clock_time(local_ms(2026, 12, 11, 12, 3, 11)),
            "12:03:11"
        );
        assert_eq!(
            format_clock_time(local_ms(2026, 1, 2, 4, 5, 6)),
            "04:05:06"
        );
        assert_eq!(format_clock_time(None::<&str>), "--:--:--");
        assert_eq!(format_clock_time(f64::NAN), "--:--:--");
        assert_eq!(format_clock_time("not-a-date"), "--:--:--");
    }

    #[test]
    fn relative_time_labels_cover_locales_and_refuse_future_times() {
        let now = local_ms(2026, 12, 11, 12, 0, 0);
        assert_eq!(
            format_relative_time(now - 30_000, now, Locale::Zh),
            "刚刚"
        );
        assert!(format_relative_time(now - 3 * 60_000, now, Locale::Zh).contains('3'));
        assert!(format_relative_time(now - 2 * 3_600_000, now, Locale::Zh).contains('2'));
        assert!(format_relative_time(now - 3 * 24 * 3_600_000, now, Locale::Zh).contains('3'));
        assert_eq!(
            format_relative_time(now - 30_000, now, Locale::En),
            "just now"
        );
        assert_eq!(
            format_relative_time(now - 30_000, now, Locale::Ja),
            "たった今"
        );
        assert_eq!(
            format_relative_time(now - 30_000, now, Locale::De),
            "gerade eben"
        );
        assert_eq!(
            format_relative_time(now + 60_000, now, Locale::En),
            "—"
        );
        assert_eq!(
            format_relative_time(None::<&str>, now, Locale::En),
            "—"
        );
    }
}
