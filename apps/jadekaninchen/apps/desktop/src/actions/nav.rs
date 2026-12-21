//! Navigation, dirty guards and overlay open/close transitions.

use super::*;
use crate::forms::*;
use crate::state::*;

pub fn proactive_config(s: &State) -> Option<&crate::model::ProactiveConfig> {
    s.proactive.as_ref().map(|p| &p.config)
}

pub fn detail_is_dirty(s: &State) -> bool {
    match s.current_account() {
        Some(account) => s.detail.is_dirty(account, proactive_config(s)),
        None => false,
    }
}

pub fn settings_is_dirty(s: &State) -> bool {
    match &s.config {
        Some(config) => s.settings.is_dirty(config, s.locale),
        None => false,
    }
}

pub fn workbench_is_dirty(s: &State) -> bool {
    s.workbench.is_dirty()
}

pub fn apply_view(s: &mut State, next: ViewKey) {
    if next == ViewKey::Overview {
        s.overview_sub_view = OverviewSubView::Summary;
        s.detail_anchor = DetailAnchor::Base;
    }
    if s.view == ViewKey::Conversations && next != ViewKey::Conversations {
        s.workbench.pending_switch = None;
    }
    if s.view == ViewKey::Presets && next != ViewKey::Presets && s.preset_form.open {
        s.preset_form.open = false;
        s.preset_form.confirm_close = false;
        s.preset_form.error.clear();
        s.preset_form.baseline = None;
    }
    s.view = next;
    s.pending_nav = None;
    crate::prefs::set(PREF_VIEW, next.as_str());
    if next == ViewKey::Conversations {
        sync_workbench(s);
    }
}

pub fn request_view(s: &mut State, next: ViewKey) {
    if next == s.view && s.overview_sub_view == OverviewSubView::Summary {
        return;
    }
    if s.view == ViewKey::Settings && settings_is_dirty(s) && next != ViewKey::Settings {
        s.pending_nav = Some(PendingNav::View(next));
        return;
    }
    if s.view == ViewKey::Conversations && workbench_is_dirty(s) && next != ViewKey::Conversations {
        s.pending_nav = Some(PendingNav::View(next));
        return;
    }
    if s.view == ViewKey::Overview
        && s.overview_sub_view == OverviewSubView::Detail
        && detail_is_dirty(s)
    {
        s.pending_nav = Some(PendingNav::View(next));
        return;
    }
    apply_view(s, next);
}

pub fn request_select_account(s: &mut State, id: &str) {
    if id == s.active_account_id() {
        return;
    }
    if s.view == ViewKey::Overview
        && s.overview_sub_view == OverviewSubView::Detail
        && detail_is_dirty(s)
    {
        s.pending_nav = Some(PendingNav::Account(id.to_string()));
        return;
    }
    if s.view == ViewKey::Conversations && workbench_is_dirty(s) {
        s.pending_nav = Some(PendingNav::Account(id.to_string()));
        return;
    }
    s.select_account(id);
    refresh_account_now(s);
    load_detail_from_current(s, true);
}

pub fn load_detail_from_current(s: &mut State, force: bool) {
    if let Some(account) = s.current_account().cloned() {
        let proactive = proactive_config(s).cloned();
        s.detail.load(&account, proactive.as_ref(), force);
    }
}

pub fn open_quick_add(s: &mut State) {
    crate::prefs::set(PREF_VIEW, ViewKey::Overview.as_str());
    s.view = ViewKey::Overview;
    s.overview_sub_view = OverviewSubView::Summary;
    s.detail_anchor = DetailAnchor::Base;
    s.add_mode = OnboardingMode::QuickAdd;
    s.force_onboarding = true;
    s.pending_nav = None;
    let api_base = s
        .config
        .as_ref()
        .map(|c| c.default_api_base.trim().to_string())
        .filter(|base| !base.is_empty())
        .unwrap_or_else(|| "https://api.mondchat.com".into());
    let workspace = s
        .config
        .as_ref()
        .and_then(|c| c.workspace_root.clone())
        .unwrap_or_default();
    s.onboarding = OnboardingForm::new(OnboardingMode::QuickAdd, &api_base, &workspace, "");
    sync_onboarding_defaults(s);
}

pub fn request_add_account(s: &mut State) {
    if s.view == ViewKey::Settings && settings_is_dirty(s) {
        s.pending_nav = Some(PendingNav::AddAccount);
        return;
    }
    if s.view == ViewKey::Conversations && workbench_is_dirty(s) {
        s.pending_nav = Some(PendingNav::AddAccount);
        return;
    }
    if s.view == ViewKey::Overview
        && s.overview_sub_view == OverviewSubView::Detail
        && detail_is_dirty(s)
    {
        s.pending_nav = Some(PendingNav::AddAccount);
        return;
    }
    open_quick_add(s);
}

pub fn open_detail(s: &mut State, anchor: DetailAnchor) {
    s.detail_anchor = anchor;
    s.overview_sub_view = OverviewSubView::Detail;
    load_detail_from_current(s, false);
}

pub fn request_detail_back(s: &mut State) {
    if detail_is_dirty(s) {
        s.pending_nav = Some(PendingNav::DetailSummary);
        return;
    }
    s.overview_sub_view = OverviewSubView::Summary;
    s.detail_anchor = DetailAnchor::Base;
}

pub fn request_settings_tab(s: &mut State, tab: SettingsTab) {
    if tab == s.settings.tab {
        return;
    }
    if settings_is_dirty(s) {
        s.pending_nav = Some(PendingNav::SettingsTab(tab));
        return;
    }
    s.settings.tab = tab;
    s.settings.error.clear();
    s.settings.notice.clear();
    if tab == SettingsTab::Desktop {
        refresh_auto_launch_status(s);
    }
}

pub fn resolve_pending(s: &mut State, discard: bool) {
    let pending = s.pending_nav.take();
    if !discard {
        return;
    }
    let Some(pending) = pending else { return };
    match pending {
        PendingNav::View(view) => {
            if s.view == ViewKey::Settings {
                discard_settings_draft(s);
            }
            if s.view == ViewKey::Conversations {
                discard_workbench_draft(s);
            }
            if s.view == ViewKey::Overview && s.overview_sub_view == OverviewSubView::Detail {
                discard_detail_draft(s);
            }
            apply_view(s, view);
        }
        PendingNav::Account(id) => {
            if s.view == ViewKey::Overview && s.overview_sub_view == OverviewSubView::Detail {
                discard_detail_draft(s);
            }
            if s.view == ViewKey::Conversations {
                discard_workbench_draft(s);
            }
            s.select_account(&id);
            refresh_account_now(s);
            load_detail_from_current(s, true);
        }
        PendingNav::AddAccount => {
            if s.view == ViewKey::Settings {
                discard_settings_draft(s);
            }
            if s.view == ViewKey::Conversations {
                discard_workbench_draft(s);
            }
            if s.view == ViewKey::Overview && s.overview_sub_view == OverviewSubView::Detail {
                discard_detail_draft(s);
            }
            open_quick_add(s);
        }
        PendingNav::DetailSummary => {
            discard_detail_draft(s);
            s.overview_sub_view = OverviewSubView::Summary;
            s.detail_anchor = DetailAnchor::Base;
        }
        PendingNav::SettingsTab(tab) => {
            discard_settings_draft(s);
            s.settings.tab = tab;
        }
        PendingNav::WorkbenchConversation(key) => {
            discard_workbench_draft(s);
            if s.workbench.loading {
                s.workbench.loading = false;
            }
            request_conversation_switch(s, &key);
        }
    }
}

pub fn discard_settings_draft(s: &mut State) {
    if let Some(config) = s.config.clone() {
        let locale_code = s.locale.code().to_string();
        s.settings.load(&config, &locale_code, true);
    }
    s.settings.show_errors = false;
    s.settings.error.clear();
    s.settings.notice.clear();
    s.settings.pending_tab = None;
    s.pending_nav = None;
}

pub fn discard_detail_draft(s: &mut State) {
    load_detail_from_current(s, true);
    s.detail.show_errors = false;
    s.detail.error.clear();
    s.detail.notice.clear();
    s.detail.remove_error.clear();
    s.detail.remove_confirm = false;
    s.detail.account_key_replacing = false;
    s.detail.account_key.replace_text("");
    s.detail.llm_api_key_replacing = false;
    s.detail.llm_api_key.replace_text("");
}

pub fn discard_workbench_draft(s: &mut State) {
    if let Some((memory, summary)) = s.workbench.baseline.clone() {
        s.workbench.memory_md.replace_text(memory);
        s.workbench.summary_md.replace_text(summary);
    }
    s.workbench.pending_switch = None;
    s.workbench.save_error.clear();
}

pub fn toggle_rail(s: &mut State) {
    s.rail_collapsed = !s.rail_collapsed;
    crate::prefs::set(PREF_RAIL, if s.rail_collapsed { "1" } else { "0" });
}

pub fn toggle_command_palette(s: &mut State) {
    s.command_open = !s.command_open;
    if s.command_open {
        s.command_query.replace_text("");
        s.command_active = 0;
    }
}

pub fn close_command_palette(s: &mut State) {
    s.command_open = false;
}

pub fn open_connection_drawer(s: &mut State) {
    s.connection_error.clear();
    s.connection_busy.clear();
    s.connection_open = true;
}

pub fn close_connection_drawer(s: &mut State) {
    s.connection_open = false;
}

pub fn toggle_logs_drawer(s: &mut State) {
    s.logs_form.open = !s.logs_form.open;
    if s.logs_form.open {
        s.poll_shared.set_logs(true, &s.logs_form.account_filter);
        refresh_logs_now(s);
    } else {
        s.poll_shared.set_logs(false, "");
    }
}

pub fn close_logs_drawer(s: &mut State) {
    s.logs_form.open = false;
    s.poll_shared.set_logs(false, "");
}

pub fn open_logs_for_error(s: &mut State) {
    let account = s.active_account_id();
    s.open_logs_for_error(&account);
    refresh_logs_now(s);
}

pub fn open_logs_for_all_errors(s: &mut State) {
    s.open_logs_for_error("");
    refresh_logs_now(s);
}

pub fn toggle_checked_account(s: &mut State, id: &str) {
    if !s.checked_accounts.remove(id) {
        s.checked_accounts.insert(id.to_string());
    }
}

pub fn clear_checked_accounts(s: &mut State) {
    s.checked_accounts.clear();
    s.batch_progress = None;
}

pub fn select_locale(s: &mut State, locale: crate::i18n::Locale) {
    let previous_locale = s.locale;
    let previous_user_picked = s.user_picked_locale;
    s.set_locale(locale, true);
    update_config_language_with_previous(s, locale.code(), previous_locale, previous_user_picked);
}

// Persistence is an action-layer concern so views never perform disk IO directly.
pub fn ui_state_get(key: &str) -> Option<String> {
    crate::prefs::get(key)
}

pub fn ui_state_set(key: &str, value: &str) {
    crate::prefs::set(key, value);
}
