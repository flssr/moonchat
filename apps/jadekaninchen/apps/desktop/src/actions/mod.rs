//! UI actions: the only place links between Rune handlers and background API work.

use crate::model::HumanError;
use crate::shell::{ControlClient, ControlError};
use crate::state::{State, ToastAction, ToastActionKind, ToastTone};
use rune::Tx;

mod api_account;
mod api_core;
mod api_harness;
mod api_memory;
mod api_persona;
mod api_persona_gallery;
mod api_presets;
mod api_settings;
mod calls;
mod calls_ring;
mod daemon;
mod guide;
mod nav;
mod updater;

pub use api_account::*;
pub use api_core::*;
pub use api_harness::*;
pub use api_memory::*;
pub use api_persona::*;
pub use api_persona_gallery::*;
pub use api_presets::*;
pub use api_settings::*;
pub use calls::*;
pub use calls_ring::*;
pub use daemon::*;
pub use guide::*;
pub use nav::*;
pub use updater::*;

pub fn client(s: &State) -> Option<ControlClient> {
    if s.control_url.trim().is_empty() {
        return None;
    }
    ControlClient::new(&s.control_url, &s.control_token).ok()
}

pub fn error_text(err: &ControlError) -> String {
    match err {
        ControlError::AuthRequired => "Unauthorized: missing or invalid X-JK-Token".into(),
        other => other.to_string(),
    }
}

/// Maps low-level control-plane errors onto localized user-facing copy while preserving
/// already-localized messages from the daemon.
pub fn localized_error_text(s: &State, err: &ControlError) -> String {
    match err {
        ControlError::AuthRequired => s.t("errControlAuth"),
        ControlError::Transport(_) => s.t("errControlTransport"),
        ControlError::Json(_) => s.t("errControlInvalidResponse"),
        ControlError::InvalidBaseUrl(_)
        | ControlError::InvalidMethod(_)
        | ControlError::InvalidPath(_) => s.t("errControlRequestInvalid"),
        ControlError::Api { status, message } => {
            let trimmed = message.trim();
            let lower = trimmed.to_ascii_lowercase();
            if *status == 401 || lower.contains("unauthorized") || lower.contains("x-jk-token") {
                return s.t("errControlAuth");
            }
            if *status == 403 {
                return s.t("errControlForbidden");
            }
            if *status == 404 || lower.contains("not found") {
                return s.t("errControlNotFound");
            }
            if *status >= 500 {
                return s.t("errControlServer");
            }
            if lower.contains("persona content cannot be empty") {
                return s.t("personaErrEmpty");
            }
            if lower.contains("cannot delete the currently active persona") {
                return s.t("errPersonaDeleteActive");
            }
            if lower.contains("connection refused") || lower.contains("econnrefused") {
                return s.t("errControlTransport");
            }
            if trimmed.is_empty() || lower.starts_with("http ") {
                return s.tf("errControlHttpStatus", &[("code", &status.to_string())]);
            }
            trimmed.to_string()
        }
    }
}

pub fn human_error(raw: &str) -> HumanError {
    HumanError {
        category: "unknown".into(),
        code: None,
        brand: None,
        title: raw.lines().next().unwrap_or(raw).to_string(),
        suggestion: String::new(),
        remediation: None,
        raw: raw.to_string(),
    }
}

pub fn toast(
    s: &mut State,
    message: impl Into<String>,
    tone: ToastTone,
    action: Option<ToastAction>,
) {
    s.push_toast(message, tone, action);
}

pub fn toast_info(s: &mut State, message: impl Into<String>) {
    s.push_toast(message, ToastTone::Info, None);
}

pub fn toast_error(s: &mut State, message: impl Into<String>) {
    let account = s.active_account_id();
    let label = s.t("errorLogs");
    s.push_toast(
        message,
        ToastTone::Error,
        Some(ToastAction {
            label,
            kind: ToastActionKind::OpenLogsForError,
            account_id: (!account.is_empty()).then_some(account),
        }),
    );
}

pub fn handle_toast_action(
    s: &mut State,
    tx: &mut Tx,
    kind: ToastActionKind,
    target_account: Option<&str>,
) {
    let target = target_account
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| s.active_account_id());
    match kind {
        ToastActionKind::OpenLogsForError => {
            s.open_logs_for_error(&target);
            refresh_logs_now(s);
        }
        ToastActionKind::RestartCurrentAccount => {
            if !target.is_empty() {
                start_connection_action(s, &target, "restart");
            }
        }
        ToastActionKind::Refresh => refresh_all(s),
        ToastActionKind::None => {
            let _ = tx;
        }
    }
}

pub(crate) fn spawn(name: &'static str, f: impl FnOnce() + Send + 'static) {
    if let Err(err) = rune::task::spawn(name, f) {
        eprintln!("jadekaninchen: task {name} failed to spawn: {err}");
    }
}
