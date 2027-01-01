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
    if s.view == ViewKey::Persona && next != ViewKey::Persona {
        s.persona_form.select_open = false;
        s.persona_form.confirming_delete = false;
        s.persona_form.confirming_template = false;
        s.persona_form.context_menu = None;
        s.persona_form.delete_confirm_id = None;
        s.persona_form.clear_batch();
    }
    if next == ViewKey::Persona {
        s.persona_form.sub_view = PersonaSubView::Gallery;
    }
    if s.view == ViewKey::Presets && next != ViewKey::Presets {
        s.harness_form.model_select_open = false;
        s.harness_form.confirm_delete = false;
        s.harness_form.confirm_reset = false;
    }
    if s.view == ViewKey::Calls && next != ViewKey::Calls {
        s.calls.open_select = None;
        save_call_style(s);
    }
    s.view = next;
    s.pending_nav = None;
    crate::prefs::set(PREF_VIEW, next.as_str());
    if next == ViewKey::Conversations {
        sync_workbench(s);
    } else if next == ViewKey::Persona {
        sync_persona_form(s);
        sync_persona_covers(s);
    } else if next == ViewKey::Calls {
        sync_calls(s);
    } else if next == ViewKey::Presets {
        sync_harness_selection(s, false);
        if !s.harness_probed_once && !s.harness_probing {
            fetch_harnesses(s, false);
        }
    } else if next == ViewKey::Settings && s.settings.tab == SettingsTab::Desktop {
        refresh_auto_launch_status(s);
    }
}

pub fn request_persona_back(s: &mut State) {
    if persona_is_dirty(s) {
        s.pending_nav = Some(PendingNav::PersonaGallery);
        return;
    }
    s.persona_form.confirming_delete = false;
    s.persona_form.confirming_template = false;
    s.persona_form.select_open = false;
    s.persona_form.sub_view = PersonaSubView::Gallery;
}

/// Whether leaving the current view would drop edits the user has not saved.
pub fn view_has_unsaved_draft(s: &State) -> bool {
    match s.view {
        ViewKey::Settings => settings_is_dirty(s),
        ViewKey::Conversations => workbench_is_dirty(s),
        ViewKey::Persona => persona_is_dirty(s),
        ViewKey::Overview => s.overview_sub_view == OverviewSubView::Detail && detail_is_dirty(s),
        ViewKey::Presets => harness_form_is_dirty(s),
        ViewKey::Calls => false,
    }
}

fn discard_view_draft(s: &mut State) {
    match s.view {
        ViewKey::Settings => discard_settings_draft(s),
        ViewKey::Conversations => discard_workbench_draft(s),
        ViewKey::Persona => discard_persona_draft(s),
        ViewKey::Overview if s.overview_sub_view == OverviewSubView::Detail => {
            discard_detail_draft(s)
        }
        ViewKey::Overview => {}
        ViewKey::Presets => discard_harness_draft(s),
        ViewKey::Calls => {}
    }
}

pub fn request_view(s: &mut State, next: ViewKey) {
    if next == s.view
        && (next != ViewKey::Overview || s.overview_sub_view == OverviewSubView::Summary)
        && (next != ViewKey::Persona || s.persona_form.sub_view == PersonaSubView::Gallery)
    {
        return;
    }
    if view_has_unsaved_draft(s) {
        s.pending_nav = Some(PendingNav::View(next));
        return;
    }
    apply_view(s, next);
}

/// Switches the active account while staying on the current view.
pub fn request_select_account(s: &mut State, id: &str) {
    if id == s.active_account_id() {
        return;
    }
    let account_scoped = matches!(
        s.view,
        ViewKey::Overview | ViewKey::Conversations | ViewKey::Persona
    );
    if account_scoped && view_has_unsaved_draft(s) {
        s.pending_nav = Some(PendingNav::Account(id.to_string()));
        return;
    }
    apply_account(s, id);
}

fn apply_account(s: &mut State, id: &str) {
    if s.view == ViewKey::Calls {
        save_call_style(s);
    }
    s.select_account(id);
    if s.view == ViewKey::Calls {
        sync_calls(s);
    }
    refresh_account_now(s);
    load_detail_from_current(s, true);
}

/// Opens an account's edit page from anywhere, switching to it first when needed.
pub fn request_account_detail(s: &mut State, id: &str) {
    let showing_detail =
        s.view == ViewKey::Overview && s.overview_sub_view == OverviewSubView::Detail;
    if showing_detail && id == s.active_account_id() {
        return;
    }
    if view_has_unsaved_draft(s) {
        s.pending_nav = Some(PendingNav::AccountDetail(id.to_string()));
        return;
    }
    apply_account_detail(s, id);
}

fn apply_account_detail(s: &mut State, id: &str) {
    apply_view(s, ViewKey::Overview);
    if id != s.active_account_id() {
        apply_account(s, id);
    }
    open_detail(s, DetailAnchor::Base);
}

pub fn load_detail_from_current(s: &mut State, force: bool) {
    if let Some(account) = s.current_account().cloned() {
        let proactive = proactive_config(s).cloned();
        s.detail.load(&account, proactive.as_ref(), force);
    }
}

/// Opens the add-account dialog over the current view. With no account yet, the
/// overview already is the full-page wizard, so navigate there instead.
pub fn request_add_account(s: &mut State) {
    if s.accounts().is_empty() {
        request_view(s, ViewKey::Overview);
        return;
    }
    if s.quick_add_open {
        return;
    }
    s.onboarding = OnboardingForm::new(OnboardingMode::QuickAdd, "", "", "");
    sync_onboarding_defaults(s);
    s.onboarding_preset_open = false;
    s.quick_add_open = true;
}

pub fn request_close_quick_add(s: &mut State) {
    if s.onboarding.submitting {
        return;
    }
    if s.onboarding.has_input() {
        s.onboarding.confirm_close = true;
        return;
    }
    close_quick_add(s);
}

/// Resets the shared wizard form so typed secrets never outlive the dialog.
pub fn close_quick_add(s: &mut State) {
    s.quick_add_open = false;
    s.onboarding_preset_open = false;
    s.onboarding = OnboardingForm::new(OnboardingMode::Onboarding, "", "", "");
    sync_onboarding_defaults(s);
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

fn apply_settings_tab(s: &mut State, tab: SettingsTab) {
    s.settings.tab = tab;
    s.settings.error.clear();
    s.settings.notice.clear();
    if tab == SettingsTab::Desktop {
        refresh_auto_launch_status(s);
    }
}

pub fn request_settings_tab(s: &mut State, tab: SettingsTab) {
    if tab == s.settings.tab {
        return;
    }
    if settings_is_dirty(s) {
        s.pending_nav = Some(PendingNav::SettingsTab(tab));
        return;
    }
    apply_settings_tab(s, tab);
}

pub fn resolve_pending(s: &mut State, discard: bool) {
    let pending = s.pending_nav.take();
    if !discard {
        return;
    }
    let Some(pending) = pending else { return };
    match pending {
        PendingNav::View(view) => {
            discard_view_draft(s);
            apply_view(s, view);
        }
        PendingNav::Account(id) => {
            discard_view_draft(s);
            apply_account(s, &id);
        }
        PendingNav::AccountDetail(id) => {
            discard_view_draft(s);
            apply_account_detail(s, &id);
        }
        PendingNav::DetailSummary => {
            discard_detail_draft(s);
            s.overview_sub_view = OverviewSubView::Summary;
            s.detail_anchor = DetailAnchor::Base;
        }
        PendingNav::PersonaGallery => {
            discard_persona_draft(s);
            s.persona_form.sub_view = PersonaSubView::Gallery;
        }
        PendingNav::SettingsTab(tab) => {
            discard_settings_draft(s);
            apply_settings_tab(s, tab);
        }
        PendingNav::WorkbenchConversation(key) => {
            discard_workbench_draft(s);
            if s.workbench.loading {
                s.workbench.loading = false;
            }
            request_conversation_switch(s, &key);
        }
        PendingNav::HarnessProfile(id) => {
            discard_harness_draft(s);
            apply_select_harness_profile(s, &id);
        }
        PendingNav::HarnessNew => {
            discard_harness_draft(s);
            apply_new_custom_harness(s);
        }
        PendingNav::HarnessDuplicate(id) => {
            discard_harness_draft(s);
            apply_duplicate_harness_profile(s, &id);
        }
        PendingNav::Guide => {
            discard_view_draft(s);
            start_guide(s);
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
