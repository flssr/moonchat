//! Actions of the page about video calls. The call program keeps the settings; see `shell::call_setup`.

use super::*;
use crate::forms::CallsForm;
use crate::model::{call_partner, CallSetup};
use crate::shell::call_setup;
use crate::shell::video_call::start_video_call;
use crate::state::ViewKey;
use serde_json::Value;
use std::sync::Arc;
use std::time::Duration;

const WATCH_EVERY: Duration = Duration::from_secs(1);
/// The windows of the call program stay open for as long as the user likes; the button is free again before that.
const WINDOW_OPENS_WITHIN: Duration = Duration::from_secs(3);

fn agent_id(s: &State) -> Option<String> {
    s.current_account()?.runtime.platform_account_id.clone()
}

/// Whose memories a call uses: the agent's owner, or the user of its most recent private chat.
pub fn call_user(s: &State) -> Option<String> {
    if let Some(owner) = ring_owner(s.calls.ring.as_ref()) {
        return Some(owner);
    }
    let recent = s
        .conversations
        .iter()
        .filter(|c| call_partner(&c.conversation_key).is_some())
        .max_by(|a, b| a.last_activity_at.cmp(&b.last_activity_at))
        .map(|c| c.conversation_key.as_str());
    let remembered = || s.memory_conversations.iter().map(String::as_str);
    recent
        .into_iter()
        .chain(remembered())
        .find_map(call_partner)
        .map(str::to_string)
}

/// Loads the settings of the current agent if they are not shown yet.
pub fn sync_calls(s: &mut State) {
    let agent = agent_id(s).unwrap_or_default();
    let Some(program) = s.calls.program else {
        return;
    };
    if s.calls.agent == agent {
        if s.calls.stale {
            reload_calls(s);
        } else if s.calls.ring.is_none() {
            load_ring(s);
        }
        return;
    }
    let settings = std::mem::take(&mut s.calls.pending_settings);
    let keys = std::mem::take(&mut s.calls.pending_keys);
    if !settings.is_empty() || !keys.is_empty() {
        let before = s.calls.agent.clone();
        spawn("save call settings", move || {
            if let Err(error) = call_setup::save(program, &before, &settings, &keys) {
                eprintln!("jadekaninchen: call settings not saved: {error}");
            }
        });
    }
    s.calls = CallsForm {
        program: Some(program),
        portraits: std::mem::take(&mut s.calls.portraits),
        agent,
        ..CallsForm::default()
    };
    reload_calls(s);
}

pub fn reload_calls(s: &mut State) {
    let Some(program) = s.calls.program else {
        return;
    };
    if s.calls.agent.is_empty() || s.calls.loading || s.calls.saving {
        s.calls.stale = true;
        return;
    }
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    load_ring(s);
    s.calls.loading = true;
    s.calls.stale = false;
    let agent = s.calls.agent.clone();
    spawn("read call settings", move || {
        call_setup::mark_known(program);
        let result = call_setup::query(program, &agent);
        let portraits = load_portraits(result.as_ref().ok());
        handle.update(move |s, _| {
            if s.calls.agent != agent {
                return;
            }
            s.calls.loading = false;
            // What the user changed meanwhile is newer and is being saved.
            if !s.calls.saving {
                apply_setup(s, result, portraits);
            }
            if s.calls.stale {
                reload_calls(s);
            }
        });
    });
}

type Portraits = Vec<(String, Arc<[u8]>)>;

fn load_portraits(setup: Option<&CallSetup>) -> Portraits {
    setup
        .into_iter()
        .flat_map(|setup| &setup.characters)
        .filter_map(|c| Some((c.id.clone(), Arc::from(call_setup::portrait(&c.portrait)?))))
        .collect()
}

fn apply_setup(s: &mut State, result: Result<CallSetup, String>, portraits: Portraits) {
    match result {
        Ok(setup) => {
            // Text being typed is newer than what is saved.
            let typing = s
                .calls
                .setup
                .as_ref()
                .is_some_and(|old| old.settings.style != s.calls.style.text);
            if !typing {
                s.calls.style.replace_text(setup.settings.style.clone());
            }
            s.calls.setup = Some(setup);
            s.calls.error.clear();
        }
        Err(error) => s.calls.error = s.tf("callsReadFailed", &[("message", &error)]),
    }
    for (id, bytes) in portraits {
        let image = s.image_cache.load(bytes);
        s.calls.portraits.insert(id, image);
    }
}

/// Shows the change at once and has the call program save it.
pub fn change_call(s: &mut State, name: &str, value: impl Into<Value>) {
    let value = value.into();
    let Some(setup) = &mut s.calls.setup else {
        return;
    };
    let Ok(Value::Object(mut all)) = serde_json::to_value(&setup.settings) else {
        return;
    };
    if all.get(name) == Some(&value) {
        return;
    }
    all.insert(name.to_string(), value.clone());
    if let Ok(settings) = serde_json::from_value(Value::Object(all)) {
        setup.settings = settings;
        s.calls.pending_settings.insert(name.to_string(), value);
        save_calls(s);
    }
}

pub fn choose_call_key(s: &mut State, use_: &str, id: &str) {
    if let Some(keys) = s.calls.setup.as_mut().and_then(|c| c.keys.get_mut(use_)) {
        keys.chosen = id.to_string();
        s.calls.pending_keys.insert(use_.to_string(), id.into());
        save_calls(s);
    }
}

pub fn save_call_style(s: &mut State) {
    let style = s.calls.style.text.trim().to_string();
    change_call(s, "style", style);
}

fn save_calls(s: &mut State) {
    let Some(program) = s.calls.program else {
        return;
    };
    if s.calls.saving {
        return;
    }
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    s.calls.saving = true;
    let settings = std::mem::take(&mut s.calls.pending_settings);
    let keys = std::mem::take(&mut s.calls.pending_keys);
    let agent = s.calls.agent.clone();
    spawn("save call settings", move || {
        let result = call_setup::save(program, &agent, &settings, &keys);
        call_setup::mark_known(program);
        handle.update(move |s, tx| {
            if s.calls.agent != agent {
                return;
            }
            s.calls.saving = false;
            if !s.calls.pending_settings.is_empty() || !s.calls.pending_keys.is_empty() {
                save_calls(s);
                return;
            }
            match result {
                Ok(setup) => {
                    apply_setup(s, Ok(setup), Vec::new());
                    if std::mem::take(&mut s.calls.call_when_saved) {
                        try_call(s, tx);
                    }
                }
                Err(error) => {
                    s.calls.call_when_saved = false;
                    let message = s.tf("callsSaveFailed", &[("message", &error)]);
                    toast_error(s, message);
                    // Shows again what is really saved.
                    reload_calls(s);
                }
            }
        });
    });
}

/// Starts a real call, like the button in Mondchat.
pub fn try_call(s: &mut State, _tx: &mut Tx) {
    save_call_style(s);
    if s.calls.saving {
        s.calls.call_when_saved = true;
        return;
    }
    let (Some(program), Some(user)) = (s.calls.program, call_user(s)) else {
        return;
    };
    let agent = s.calls.agent.clone();
    call_from_chat(s, program, &agent, &user);
}

pub fn call_from_chat(s: &mut State, program: &str, agent: &str, user: &str) {
    if let Err(error) = start_video_call(program, agent, user) {
        let message = s.tf("videoCallFailed", &[("message", &error)]);
        toast_error(s, message);
    }
}

/// Opens a dialog or window of the call program. What was changed there is shown afterwards.
pub fn open_call_tool(s: &mut State, what: &str) {
    let (Some(program), Some(handle)) = (s.calls.program, s.app_handle.clone()) else {
        return;
    };
    if s.calls.opening.is_some() {
        return;
    }
    s.calls.opening = Some(what.to_string());
    let (agent, user, what) = (s.calls.agent.clone(), call_user(s), what.to_string());
    let is_dialog = what == "design" || what.starts_with("key-");
    if !is_dialog {
        let handle = handle.clone();
        spawn("call window opens", move || {
            std::thread::sleep(WINDOW_OPENS_WITHIN);
            handle.update(|s, _| s.calls.opening = None);
        });
    }
    spawn("call program dialog", move || {
        let result = call_setup::open(program, &agent, user.as_deref(), &what);
        handle.update(move |s, _| {
            if is_dialog {
                s.calls.opening = None;
            }
            if let Err(error) = result {
                let message = s.tf("callsOpenFailed", &[("message", &error)]);
                toast_error(s, message);
            }
            if s.calls.agent == agent {
                reload_calls(s);
            }
        });
    });
}

/// Watches for changes made in a call window, and for its button that leads here.
pub fn start_calls_watch(handle: rune::AppHandle<State>) {
    let Some(program) = crate::model::VIDEO_CALL_PROGRAM else {
        return;
    };
    if let Ok(executable) = std::env::current_exe() {
        call_setup::announce(program, &executable);
    }
    call_setup::mark_known(program);
    spawn("call settings watch", move || loop {
        std::thread::sleep(WATCH_EVERY);
        if let Some(agent) = call_setup::take_wish(program) {
            let window = handle.clone();
            handle.update(move |s, _| {
                show_calls_of(s, &agent);
                window.open();
            });
        }
        if call_setup::changed(program) {
            handle.update(|s, _| {
                if s.view == ViewKey::Calls {
                    reload_calls(s);
                } else {
                    // Read again when the page is opened.
                    s.calls.stale = true;
                }
            });
        }
    });
}

fn show_calls_of(s: &mut State, agent: &str) {
    let account = s
        .accounts()
        .iter()
        .find(|a| a.runtime.platform_account_id.as_deref() == Some(agent))
        .map(|a| a.id.clone());
    if let Some(id) = account {
        request_select_account(s, &id);
    }
    request_view(s, ViewKey::Calls);
}

#[cfg(test)]
#[path = "calls_tests.rs"]
mod tests;
