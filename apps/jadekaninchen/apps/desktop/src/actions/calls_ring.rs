//! Whether and when an agent may ring its owner. The daemon keeps this, because it decides about each call.

use super::*;
use crate::model::{CallRing, CallRingConfig};
use serde_json::{Map, Value};

fn ring_account(s: &State) -> Option<String> {
    s.current_account().map(|a| a.id.clone())
}

pub fn load_ring(s: &mut State) {
    let (Some(client), Some(handle), Some(account)) =
        (client(s), s.app_handle.clone(), ring_account(s))
    else {
        return;
    };
    if s.calls.ring_loading {
        return;
    }
    s.calls.ring_loading = true;
    spawn("read ring settings", move || {
        let result = client.get_calls(&account);
        handle.update(move |s, _| {
            s.calls.ring_loading = false;
            // What the user changed meanwhile is newer.
            if ring_account(s).as_deref() == Some(account.as_str()) && !s.calls.ring_saving {
                s.calls.ring = result.ok().filter(|ring| ring.available);
            }
        });
    });
}

/// Shows the change at once and has the daemon save it.
pub fn change_ring(s: &mut State, name: &str, value: impl Into<Value>) {
    let value = value.into();
    let Some(ring) = &mut s.calls.ring else {
        return;
    };
    let Ok(Value::Object(mut all)) = serde_json::to_value(&ring.config) else {
        return;
    };
    if all.get(name) == Some(&value) {
        return;
    }
    all.insert(name.to_string(), value.clone());
    if let Ok(config) = serde_json::from_value::<CallRingConfig>(Value::Object(all)) {
        ring.config = config;
        s.calls.pending_ring.insert(name.to_string(), value);
        save_ring(s);
    }
}

fn save_ring(s: &mut State) {
    if s.calls.ring_saving {
        return;
    }
    let (Some(client), Some(handle), Some(account)) =
        (client(s), s.app_handle.clone(), ring_account(s))
    else {
        return;
    };
    s.calls.ring_saving = true;
    let patch: Map<String, Value> = std::mem::take(&mut s.calls.pending_ring);
    spawn("save ring settings", move || {
        let result = client.update_calls(&account, &patch);
        handle.update(move |s, _| {
            if ring_account(s).as_deref() != Some(account.as_str()) {
                return;
            }
            s.calls.ring_saving = false;
            if !s.calls.pending_ring.is_empty() {
                save_ring(s);
                return;
            }
            match result {
                Ok(ring) => s.calls.ring = Some(ring),
                Err(error) => {
                    let message = s.tf("callsSaveFailed", &[("message", &error_text(&error))]);
                    toast_error(s, message);
                    // Shows again what is really saved.
                    load_ring(s);
                }
            }
        });
    });
}

/// Rings as the agent would. Answering it connects to nothing.
pub fn test_ring(s: &mut State, _tx: &mut Tx) {
    let (Some(client), Some(handle), Some(account)) =
        (client(s), s.app_handle.clone(), ring_account(s))
    else {
        return;
    };
    if s.calls.ring_testing {
        return;
    }
    s.calls.ring_testing = true;
    spawn("test ring", move || {
        let result = client.test_call_ring(&account);
        handle.update(move |s, _| {
            s.calls.ring_testing = false;
            match result {
                Ok(tried) => {
                    if let Some(why) = ring_problem(&tried.result) {
                        let message = s.t(why);
                        toast_info(s, message);
                    }
                }
                Err(error) => {
                    let message = s.tf("callsOpenFailed", &[("message", &error_text(&error))]);
                    toast_error(s, message);
                }
            }
        });
    });
}

fn ring_problem(result: &str) -> Option<&'static str> {
    Some(match result {
        "ringing" | "answered" | "declined" | "missed" | "none-today" => return None,
        "locked" => "callsRingLocked",
        "full-screen" => "callsRingFullScreen",
        "do-not-disturb" => "callsRingQuiet",
        "in-call" => "callsRingInCall",
        _ => "callsRingNotNow",
    })
}

/// The user of the agent, as the daemon knows it.
pub(super) fn ring_owner(ring: Option<&CallRing>) -> Option<String> {
    ring.and_then(|ring| ring.owner.clone())
}

#[cfg(test)]
#[path = "calls_ring_tests.rs"]
mod tests;
