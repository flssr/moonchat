//! Tiny JSON preference store in the Jadekaninchen home directory.

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

const FILE_NAME: &str = "ui-state.json";

fn enabled() -> bool {
    // Keep unit tests and headless scenes isolated from the real user profile.
    !cfg!(test) && !rune::is_headless()
}

fn lock() -> MutexGuard<'static, ()> {
    static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn path() -> PathBuf {
    crate::shell::resolve_home_dir(None).join(FILE_NAME)
}

fn load() -> serde_json::Map<String, serde_json::Value> {
    std::fs::read_to_string(path())
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default()
}

pub fn get(key: &str) -> Option<String> {
    if !enabled() {
        return None;
    }
    let _guard = lock();
    load()
        .get(key)
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

pub fn set(key: &str, value: &str) {
    if !enabled() {
        return;
    }
    let _guard = lock();
    let mut map = load();
    map.insert(
        key.to_string(),
        serde_json::Value::String(value.to_string()),
    );
    let path = path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(&serde_json::Value::Object(map)) {
        let _ = std::fs::write(path, raw);
    }
}

pub fn remove(key: &str) {
    if !enabled() {
        return;
    }
    let _guard = lock();
    let mut map = load();
    if map.remove(key).is_none() {
        return;
    }
    let path = path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(raw) = serde_json::to_string_pretty(&serde_json::Value::Object(map)) {
        let _ = std::fs::write(path, raw);
    }
}
