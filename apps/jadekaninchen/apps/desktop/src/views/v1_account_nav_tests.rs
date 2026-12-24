//! Headless coverage for the add-account dialog and account switching.

use super::*;
use crate::model::HumanError;

fn two_accounts() -> State {
    let mut state = overview_state();
    state.locale = crate::i18n::Locale::En;
    if let Some(status) = &mut state.status {
        let mut second = status.accounts[0].clone();
        second.id = "acc-second".into();
        second.label = "Second".into();
        second.preset_id = "direct-llm".into();
        second.has_llm_api_key = false;
        status.accounts.push(second);
    }
    // The daemon poll normally seeds this form; unseeded defaults would count as edits.
    if let Some(config) = state.config.clone() {
        let locale = state.locale.code().to_string();
        state.settings.load(&config, &locale, true);
    }
    state
}

fn showing_detail_of(rt: &Runtime<State>, id: &str) -> bool {
    rt.state.view == ViewKey::Overview
        && rt.state.overview_sub_view == OverviewSubView::Detail
        && rt.state.active_account_id() == id
        && rt.state.detail.account_id == id
        && has(rt, "account-detail")
}

#[test]
fn rail_click_opens_the_edit_page_from_every_view() {
    for view in ViewKey::ALL {
        let mut state = two_accounts();
        state.view = view;
        let mut rt = runtime(state);
        // The already-active account must open too, not only a different one.
        rt.click("rail-account-acc-rabbit");
        rt.frame(0.0);
        assert!(showing_detail_of(&rt, "acc-rabbit"), "from {view:?}");
        rt.click("rail-account-acc-second");
        rt.frame(0.0);
        assert!(showing_detail_of(&rt, "acc-second"), "from {view:?}");
    }
}

#[test]
fn top_bar_picker_switches_in_place() {
    let mut state = two_accounts();
    state.view = ViewKey::Conversations;
    let mut rt = runtime(state);
    rt.click("account-select");
    rt.frame(0.0);
    rt.click("account-select-option-acc-second");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Conversations);
    assert_eq!(rt.state.active_account_id(), "acc-second");
}

#[test]
fn add_account_is_a_dialog_over_the_current_view() {
    let mut state = two_accounts();
    state.view = ViewKey::Settings;
    let mut rt = runtime(state);
    rt.click("rail-add-account");
    rt.frame(0.0);
    assert!(rt.state.quick_add_open);
    assert_eq!(rt.state.view, ViewKey::Settings);
    assert_has(&rt, &["quick-add", "onboarding-label", "onboarding-key"]);
    assert!(!has(&rt, "onboarding"), "no full-page wizard");
    assert_a11y(&rt);

    // Untouched: closes at once.
    rt.click("quick-add-cancel");
    rt.frame(0.0);
    assert!(!rt.state.quick_add_open);
    rt.click("rail-add-account");
    rt.frame(0.0);
    press_key(&mut rt, Key::Escape);
    assert!(!rt.state.quick_add_open);

    // With input: asks first, and closing wipes the typed key.
    rt.click("rail-add-account");
    rt.frame(0.0);
    rt.click("onboarding-key");
    type_text(&mut rt, "mc_agent_secret");
    rt.click("quick-add-close");
    rt.frame(0.0);
    assert!(rt.state.quick_add_open);
    assert_has(&rt, &["inline-confirm"]);
    rt.click("inline-confirm-no");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.account_key.text, "mc_agent_secret");
    rt.click("quick-add-close");
    rt.frame(0.0);
    rt.click("inline-confirm-yes");
    rt.frame(0.0);
    assert!(!rt.state.quick_add_open);
    assert!(rt.state.onboarding.account_key.text.is_empty());
}

#[test]
fn add_account_dialog_preset_picker_and_submit_lock() {
    let mut rt = runtime(two_accounts());
    rt.click("rail-add-account");
    rt.frame(0.0);
    rt.click("onboarding-label");
    type_text(&mut rt, "New");
    rt.click("onboarding-key");
    type_text(&mut rt, "mc_agent_x");
    rt.click("onboarding-primary");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.step, 2);
    rt.click("onboarding-advanced-toggle");
    rt.frame(0.0);
    reveal_in(&mut rt, "quick-add-scroll", "onboarding-preset");
    rt.click("onboarding-preset");
    rt.frame(0.0);
    rt.click("onboarding-preset-option-gemini-acp");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "gemini-acp");
    assert!(rt.state.quick_add_open);

    rt.update(|s, _| s.onboarding.submitting = true);
    rt.frame(0.0);
    press_key(&mut rt, Key::Escape);
    assert!(rt.state.quick_add_open);
    assert!(!rt.state.onboarding.confirm_close);
}

#[test]
fn unsaved_edits_prompt_in_a_dialog_before_switching_account() {
    let mut rt = runtime(two_accounts());
    rt.click("rail-account-acc-rabbit");
    rt.frame(0.0);
    rt.update(|s, _| s.detail.label.replace_text("Edited"));
    rt.frame(0.0);
    rt.click("rail-account-acc-second");
    rt.frame(0.0);
    assert_has(&rt, &["leave-confirm-modal"]);
    assert_a11y(&rt);
    rt.click("leave-confirm-stay");
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-rabbit"));
    assert_eq!(rt.state.detail.label.text, "Edited");
    assert!(!has(&rt, "leave-confirm-modal"));

    // Adding an account leaves the page underneath alone, so it needs no prompt.
    rt.click("rail-add-account");
    rt.frame(0.0);
    assert!(rt.state.quick_add_open);
    assert_eq!(rt.state.detail.label.text, "Edited");
    press_key(&mut rt, Key::Escape);

    rt.click("rail-account-acc-second");
    rt.frame(0.0);
    rt.click("leave-confirm-discard");
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-second"));
    assert_eq!(rt.state.detail.label.text, "Second");
}

#[test]
fn key_problems_lead_to_the_credentials_section() {
    let mut state = two_accounts();
    state.selected_account_id = "acc-second".into();
    for preset in &mut state.presets {
        preset.has_api_key = false;
    }
    let mut rt = runtime(state);
    rt.click("overview-llm-key-fix");
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-second"));
    assert_eq!(rt.state.detail_anchor, DetailAnchor::Credentials);
    assert_has(&rt, &["detail-llm-api-key-input"]);

    let mut state = two_accounts();
    state.view = ViewKey::Conversations;
    if let Some(status) = &mut state.status {
        status.accounts[0].runtime.human_error = Some(HumanError {
            category: "auth".into(),
            code: Some("llm_auth".into()),
            title: "raw".into(),
            suggestion: String::new(),
            raw: "Direct-LLM HTTP 401".into(),
        });
    }
    let mut rt = runtime(state);
    rt.click("error-banner-key");
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-rabbit"));
    assert_eq!(rt.state.detail_anchor, DetailAnchor::Credentials);
}
