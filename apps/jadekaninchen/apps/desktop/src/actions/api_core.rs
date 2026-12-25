//! Core polling, refresh helpers and state application of API responses.

use super::*;
use crate::forms::{DetailAnchor, LogLevel, WorkbenchForm};
use crate::model::*;
use crate::shell::{ControlClient, ControlError, DaemonHandle};
use crate::state::*;
use rune::AppHandle;
use std::collections::BTreeMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

struct CoreData {
    status: StatusResponse,
    presets: Vec<PresetItem>,
    config: GlobalConfig,
    samples: BTreeMap<String, PersonaItem>,
}

fn fetch_core(client: &ControlClient) -> Result<CoreData, ControlError> {
    let status = client.status()?;
    let presets = client.list_presets()?.presets;
    let config = client.get_config()?.config;
    let samples = client.persona_samples()?.samples;
    Ok(CoreData {
        status,
        presets,
        config,
        samples,
    })
}

struct AccountData {
    conversations: Option<Vec<ConversationItem>>,
    memory: Option<Vec<String>>,
    personas: Option<PersonasResponse>,
    proactive: Option<ProactiveResponse>,
    cost: Option<CostSummary>,
    mood: Option<MoodResponse>,
    error: Option<String>,
}

fn fetch_account_data(client: &ControlClient, account_id: &str) -> AccountData {
    let mut data = AccountData {
        conversations: None,
        memory: None,
        personas: None,
        proactive: None,
        cost: None,
        mood: None,
        error: None,
    };
    let mut first_error: Option<String> = None;
    let mut record = |err: ControlError| {
        if first_error.is_none() {
            first_error = Some(error_text(&err));
        }
    };
    match client.account_conversations(account_id) {
        Ok(res) => data.conversations = Some(res.conversations),
        Err(err) => record(err),
    }
    match client.list_memory_conversations(account_id) {
        Ok(res) => data.memory = Some(res.conversations),
        Err(err) => record(err),
    }
    match client.list_personas(account_id) {
        Ok(res) => data.personas = Some(res),
        Err(err) => record(err),
    }
    match client.get_proactive(account_id) {
        Ok(res) => data.proactive = Some(res),
        Err(err) => record(err),
    }
    match client.get_cost(account_id) {
        Ok(res) => data.cost = Some(res.cost),
        Err(err) => record(err),
    }
    match client.get_mood(account_id) {
        Ok(res) => data.mood = Some(res),
        Err(err) => record(err),
    }
    data.error = first_error;
    data
}

fn apply_core_result(s: &mut State, result: Result<CoreData, ControlError>, tx: &mut Tx) {
    match result {
        Ok(data) => {
            let was_loading = s.status.is_none();
            let had_config = s.config.is_some();
            let settings_dirty_before = settings_is_dirty(s);
            s.status = Some(data.status);
            s.presets = data.presets;
            s.config = Some(data.config.clone());
            s.samples = Some(data.samples);
            s.api_error = None;
            s.last_updated_at = Some(now_ms());
            s.daemon_phase = DaemonPhase::Running;
            if !s.user_picked_locale {
                if let Some(locale) = crate::format::normalize_locale(Some(&data.config.language)) {
                    s.apply_locale(locale);
                }
            }
            if !had_config || !settings_dirty_before {
                let locale_code = s.locale.code().to_string();
                s.settings.load(&data.config, &locale_code, !had_config);
            }
            let accounts = s.accounts().to_vec();
            let selected_missing =
                !accounts.is_empty() && !accounts.iter().any(|a| a.id == s.selected_account_id);
            let mut reset_detail = false;
            if selected_missing {
                s.selected_account_id = accounts[0].id.clone();
                if let Some(first) = accounts.first() {
                    crate::prefs::set(PREF_ACCOUNT, &first.id);
                }
                s.reset_account_scoped_state();
                reset_detail = true;
            } else if accounts.is_empty() {
                if !s.selected_account_id.is_empty() {
                    s.selected_account_id.clear();
                }
                s.reset_account_scoped_state();
                reset_detail = true;
                if s.view != ViewKey::Overview {
                    crate::prefs::set(PREF_VIEW, ViewKey::Overview.as_str());
                }
                s.view = ViewKey::Overview;
                s.overview_sub_view = OverviewSubView::Summary;
                s.detail_anchor = DetailAnchor::Base;
            }
            s.prune_checked_accounts();
            s.apply_account_data_defaults();
            if let Some(account) = s.current_account().cloned() {
                let proactive = proactive_config(s).cloned();
                if reset_detail {
                    s.detail.load(&account, proactive.as_ref(), true);
                } else if !detail_is_dirty(s) {
                    s.detail.load(&account, proactive.as_ref(), false);
                }
            }
            sync_onboarding_defaults(s);
            if s.config
                .as_ref()
                .map(|c| c.language.is_empty())
                .unwrap_or(true)
            {
                if let Some(config) = s.config.as_mut() {
                    config.language = s.locale.code().to_string();
                }
            }
            if was_loading {
                tx.instant();
            }
        }
        Err(err) => {
            s.api_error = Some(error_text(&err));
        }
    }
}

pub fn sync_onboarding_defaults(s: &mut State) {
    if let Some(config) = s.config.clone() {
        if !s.onboarding.custom_api_base {
            let base = if config.default_api_base.trim().is_empty() {
                "https://api.mondchat.com"
            } else {
                config.default_api_base.trim()
            };
            if s.onboarding.api_base.text.trim() != base {
                s.onboarding.api_base.replace_text(base);
            }
        }
        if !s.onboarding.custom_workspace {
            let workspace = config.workspace_root.clone().unwrap_or_default();
            if s.onboarding.workspace_root.text.trim() != workspace.trim() {
                s.onboarding.workspace_root.replace_text(workspace);
            }
        }
    }
    let default_preset_id = s
        .config
        .as_ref()
        .map(|c| c.default_preset_id.as_str())
        .filter(|id| !id.trim().is_empty())
        .unwrap_or("opencode-acp");
    if let Some(id) = crate::logic::onboarding::effective_preset_id(
        &s.presets,
        &s.onboarding.preset_id,
        default_preset_id,
    ) {
        s.onboarding.preset_id = id;
    }
}

fn apply_logs_result(s: &mut State, result: Result<LogsResponse, ControlError>, filter: &str) {
    if !s.logs_form.open || s.logs_form.account_filter != filter {
        return;
    }
    match result {
        Ok(res) => {
            s.logs = Some(res.logs);
            s.logs_error.clear();
        }
        Err(err) => {
            s.logs_error = error_text(&err);
        }
    }
}

fn apply_account_result(s: &mut State, account_id: &str, data: AccountData) {
    if s.active_account_id() != account_id {
        return;
    }
    if let Some(conversations) = data.conversations {
        s.conversations = conversations;
    }
    if let Some(memory) = data.memory {
        s.memory_conversations = memory;
    }
    if let Some(personas) = data.personas {
        s.personas = Some(personas);
    }
    if let Some(proactive) = data.proactive {
        s.proactive = Some(proactive);
    }
    if let Some(cost) = data.cost {
        s.cost = Some(cost);
    }
    if let Some(mood) = data.mood {
        if s.mood_form.busy.is_empty() {
            if !s.mood_form.open {
                s.mood_form.value = mood.mood.value;
                s.mood_form
                    .value_text
                    .replace_text(mood.mood.value.to_string());
            }
            s.mood = Some(mood);
        }
    }
    apply_account_data_error(s, data.error);
    if let Some(account) = s.current_account().cloned() {
        if !detail_is_dirty(s) {
            let proactive = proactive_config(s).cloned();
            s.detail.load(&account, proactive.as_ref(), false);
        }
    }
    sync_persona_form(s);
    sync_workbench(s);
}

/// Records the account fetch failure so a healthy core status cannot hide
/// stale account data. The fixed 2s poller re-delivers an ongoing failure
/// every tick, so the toast fires only when entering the error state or when
/// the text changes; repeats of the same text stay silent.
fn apply_account_data_error(s: &mut State, error: Option<String>) {
    let Some(text) = error else {
        s.account_data_error = None;
        return;
    };
    let changed = s.account_data_error.as_deref() != Some(text.as_str());
    s.account_data_error = Some(text.clone());
    if !changed {
        return;
    }
    let message = s.tf("accountDataErrorToast", &[("error", &text)]);
    toast_error(s, message);
}

pub(super) fn active_persona_signature(resp: &PersonasResponse) -> Option<String> {
    let active = resp
        .personas
        .iter()
        .find(|p| p.id == resp.current)
        .or_else(|| resp.personas.first())?;
    Some(format!(
        "{}|{}|{}",
        resp.current,
        resp.personas.len(),
        active.content
    ))
}

fn sync_persona_form(s: &mut State) {
    if !s.detail.account_id.eq(&s.active_account_id())
        || s.detail.persona.creating
        || !s.detail.persona.busy.is_empty()
    {
        return;
    }
    let (signature, active) = {
        let Some(resp) = s.personas.as_ref() else {
            return;
        };
        let Some(active) = resp
            .personas
            .iter()
            .find(|p| p.id == resp.current)
            .or_else(|| resp.personas.first())
        else {
            return;
        };
        (
            active_persona_signature(resp).unwrap_or_default(),
            active.clone(),
        )
    };
    if s.detail.persona.synced_signature != signature {
        s.detail.persona.load_persona(&active, Vec::new());
        s.detail.persona.synced_signature = signature;
    }
}

pub fn sync_workbench(s: &mut State) {
    let active = s.active_account_id();
    if active.is_empty() {
        return;
    }
    if s.workbench.loaded_account_id != active {
        s.workbench = WorkbenchForm {
            list_collapsed: s.workbench.list_collapsed,
            loaded_account_id: active.clone(),
            ..WorkbenchForm::default()
        };
    }
    let merged =
        crate::logic::memory::merge_conversations(&s.conversations, &s.memory_conversations);
    let first_key = merged
        .first()
        .map(|row| row.key.clone())
        .unwrap_or_default();
    if let Some(requested) =
        (!s.requested_memory_conv.trim().is_empty()).then(|| s.requested_memory_conv.clone())
    {
        s.requested_memory_conv.clear();
        if s.workbench.selected_key != requested {
            if s.workbench.is_dirty() {
                s.workbench.pending_switch = Some(requested);
            } else {
                s.workbench.selected_key = requested;
            }
        }
    }
    if s.workbench.selected_key.is_empty() && !first_key.is_empty() {
        s.workbench.selected_key = first_key;
    }
    let key = s.workbench.selected_key.clone();
    if !key.is_empty()
        && s.workbench.loaded_key != key
        && !s.workbench.loading
        && s.workbench.pending_switch.is_none()
        && !s.workbench.is_dirty()
    {
        load_memory_files(s, &key);
    }
}

pub fn start_poller(
    handle: AppHandle<State>,
    client: ControlClient,
    shared: Arc<PollShared>,
    daemon: DaemonHandle,
) {
    spawn("daemon poller", move || {
        let mut tick: u64 = 0;
        loop {
            if shared.stop.load(Ordering::Relaxed) {
                break;
            }
            if let Some(info) = daemon.take_unexpected_exit() {
                let exit_handle = handle.clone();
                exit_handle.update(move |s, tx| {
                    handle_unexpected_exit(s, info);
                    tx.instant();
                });
                break;
            }
            let target = shared.snapshot();
            if tick.is_multiple_of(2) {
                let result = fetch_core(&client);
                let core_handle = handle.clone();
                core_handle.update(move |s, tx| {
                    apply_core_result(s, result, tx);
                });
                if target.logs_open {
                    let filter = target.logs_account_filter.clone();
                    let result =
                        client.get_logs(200, (!filter.is_empty()).then_some(filter.as_str()));
                    let log_handle = handle.clone();
                    let filter_for_update = filter.clone();
                    log_handle.update(move |s, _tx| {
                        apply_logs_result(s, result, &filter_for_update);
                    });
                }
            } else if !target.account_id.is_empty() {
                let data = fetch_account_data(&client, &target.account_id);
                let account_id = target.account_id.clone();
                let account_handle = handle.clone();
                account_handle.update(move |s, _| {
                    apply_account_result(s, &account_id, data);
                });
            }
            tick = tick.wrapping_add(1);
            std::thread::sleep(Duration::from_millis(2000));
        }
    });
}

pub fn refresh_all(s: &mut State) {
    let client = client(s);
    refresh_all_with(s, client);
}

pub fn refresh_all_with(s: &mut State, client: Option<ControlClient>) {
    s.refreshing = true;
    let Some(client) = client else {
        s.refreshing = false;
        return;
    };
    let account_id = s.active_account_id();
    let Some(handle) = s.app_handle.clone() else {
        s.refreshing = false;
        return;
    };
    spawn("refresh all", move || {
        let core = fetch_core(&client);
        let account = if account_id.is_empty() {
            None
        } else {
            Some((account_id.clone(), fetch_account_data(&client, &account_id)))
        };
        handle.update(move |s, tx| {
            apply_core_result(s, core, tx);
            if let Some((id, data)) = account {
                apply_account_result(s, &id, data);
            }
            s.refreshing = false;
        });
    });
}

pub fn refresh_core_now(s: &mut State) {
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    spawn("refresh core", move || {
        let result = fetch_core(&client);
        handle.update(move |s, tx| {
            apply_core_result(s, result, tx);
        });
    });
}

pub fn refresh_account_now(s: &mut State) {
    let Some(client) = client(s) else { return };
    let account_id = s.active_account_id();
    if account_id.is_empty() {
        return;
    }
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    spawn("refresh account", move || {
        let data = fetch_account_data(&client, &account_id);
        handle.update(move |s, _| {
            apply_account_result(s, &account_id, data);
        });
    });
}

pub fn refresh_logs_now(s: &mut State) {
    let Some(client) = client(s) else { return };
    let Some(handle) = s.app_handle.clone() else {
        return;
    };
    let filter = s.logs_form.account_filter.clone();
    spawn("refresh logs", move || {
        let result = client.get_logs(200, (!filter.is_empty()).then_some(filter.as_str()));
        let filter_for_update = filter.clone();
        handle.update(move |s, _tx| {
            apply_logs_result(s, result, &filter_for_update);
        });
    });
}

pub fn set_logs_filter(s: &mut State, level: LogLevel, account_filter: String, keyword: String) {
    s.logs_form.level = level;
    s.logs_form.account_filter = account_filter;
    s.logs_form.keyword.replace_text(keyword);
    s.logs_form.limit = 80;
    s.poll_shared
        .set_logs(s.logs_form.open, &s.logs_form.account_filter);
    refresh_logs_now(s);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Locale;

    fn state_with_account(id: &str) -> State {
        let account = AccountItem {
            id: id.to_string(),
            ..AccountItem::default()
        };
        let status = StatusResponse {
            accounts: vec![account],
            ..StatusResponse::default()
        };
        let mut s = State::new();
        s.status = Some(status);
        s.selected_account_id = id.to_string();
        s.locale = Locale::En;
        s
    }

    fn account_data(error: Option<&str>) -> AccountData {
        AccountData {
            conversations: None,
            memory: None,
            personas: None,
            proactive: None,
            cost: None,
            mood: None,
            error: error.map(str::to_string),
        }
    }

    fn error_toast_texts(s: &State) -> Vec<String> {
        s.toasts
            .iter()
            .filter(|toast| toast.tone == ToastTone::Error)
            .map(|toast| toast.message.clone())
            .collect()
    }

    #[test]
    fn account_data_error_surfaces_dedupes_and_clears() {
        let mut s = state_with_account("acc-1");
        apply_account_result(&mut s, "acc-1", account_data(Some("HTTP 500 get_mood")));
        assert_eq!(s.account_data_error.as_deref(), Some("HTTP 500 get_mood"));
        assert_eq!(
            error_toast_texts(&s),
            vec!["Account data refresh failed: HTTP 500 get_mood".to_string()]
        );

        apply_account_result(&mut s, "acc-1", account_data(Some("HTTP 500 get_mood")));
        assert_eq!(error_toast_texts(&s).len(), 1, "repeat tick re-notified");

        apply_account_result(&mut s, "acc-1", account_data(Some("HTTP 503 get_cost")));
        assert_eq!(s.account_data_error.as_deref(), Some("HTTP 503 get_cost"));
        assert_eq!(error_toast_texts(&s).len(), 2, "changed text stayed silent");

        apply_account_result(&mut s, "acc-1", account_data(None));
        assert_eq!(s.account_data_error, None);
        assert_eq!(error_toast_texts(&s).len(), 2, "recovery notified");
    }

    #[test]
    fn account_data_error_ignores_stale_session_and_resets() {
        let mut s = state_with_account("acc-2");
        apply_account_result(&mut s, "acc-1", account_data(Some("boom")));
        assert_eq!(s.account_data_error, None);
        assert!(s.toasts.is_empty());

        apply_account_result(&mut s, "acc-2", account_data(Some("boom")));
        assert_eq!(s.account_data_error.as_deref(), Some("boom"));
        s.reset_account_scoped_state();
        assert_eq!(s.account_data_error, None);
    }
}
