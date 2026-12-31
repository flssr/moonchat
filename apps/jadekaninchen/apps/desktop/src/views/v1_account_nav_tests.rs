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
        second.preset_id = "antigravity".into();
        second.harness_brand = Some("antigravity".into());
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
    reveal_in(
        &mut rt,
        "quick-add-scroll",
        "onboarding-preset-option-antigravity",
    );
    rt.click("onboarding-preset-option-antigravity");
    rt.frame(0.0);
    assert_eq!(rt.state.onboarding.preset_id, "antigravity");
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
    state.view = ViewKey::Conversations;
    if let Some(status) = &mut state.status {
        status.accounts[0].runtime.human_error = Some(HumanError {
            category: "auth".into(),
            code: Some("auth".into()),
            brand: None,
            title: "raw".into(),
            suggestion: String::new(),
            remediation: None,
            raw: "HTTP 401 unauthorized".into(),
        });
    }
    let mut rt = runtime(state);
    rt.click("error-banner-key");
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-rabbit"));
    assert_eq!(rt.state.detail_anchor, DetailAnchor::Credentials);
}

#[test]
fn persona_is_standalone_view_removed_from_account_detail() {
    let mut rt = runtime(two_accounts());
    rt.click("overview-chip-persona");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Persona);
    assert_has(
        &rt,
        &[
            "persona",
            "persona-fence-row",
            "persona-card-default",
            "persona-card-new",
        ],
    );
    assert_a11y(&rt);

    rt.click("persona-card-default");
    rt.frame(0.0);
    assert_eq!(rt.state.persona_form.sub_view, PersonaSubView::Detail);
    assert_has(
        &rt,
        &[
            "persona",
            "persona-preview-card",
            "sec-persona",
            "persona-form",
            "persona-save",
            "persona-back",
        ],
    );
    assert_a11y(&rt);

    rt.click("persona-back");
    rt.frame(0.0);
    assert_eq!(rt.state.persona_form.sub_view, PersonaSubView::Gallery);

    rt.click("rail-account-acc-rabbit");
    rt.frame(0.0);
    assert!(showing_detail_of(&rt, "acc-rabbit"));
    assert!(!has(&rt, "sec-persona"));
    assert!(!has(&rt, "detail-anchor-persona"));

    rt.click("nav-persona");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Persona);
    assert_has(&rt, &["persona", "persona-fence-row"]);
}

#[test]
fn persona_unsaved_edits_guard_navigation_and_account_switch() {
    let mut rt = runtime(two_accounts());
    rt.click("nav-persona");
    rt.frame(0.0);
    rt.click("persona-card-default");
    rt.frame(0.0);
    rt.update(|s, _| s.persona_form.name.replace_text("Renamed"));
    rt.frame(0.0);
    assert_has(&rt, &["persona-dirty-badge"]);

    rt.click("persona-back");
    rt.frame(0.0);
    assert_has(&rt, &["leave-confirm-modal"]);
    assert_a11y(&rt);
    rt.click("leave-confirm-stay");
    rt.frame(0.0);
    assert_eq!(rt.state.persona_form.sub_view, PersonaSubView::Detail);
    assert_eq!(rt.state.persona_form.name.text, "Renamed");

    rt.click("nav-presets");
    rt.frame(0.0);
    assert_has(&rt, &["leave-confirm-modal"]);
    rt.click("leave-confirm-stay");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Persona);

    rt.click("account-select");
    rt.frame(0.0);
    rt.click("account-select-option-acc-second");
    rt.frame(0.0);
    assert_has(&rt, &["leave-confirm-modal"]);
    rt.click("leave-confirm-discard");
    rt.frame(0.0);
    assert_eq!(rt.state.view, ViewKey::Persona);
    assert_eq!(rt.state.active_account_id(), "acc-second");
}

#[test]
fn persona_empty_state_shows_connect_action() {
    let mut state = State::new();
    state.locale = crate::i18n::Locale::En;
    state.view = ViewKey::Persona;
    let rt = runtime(state);
    assert_has(&rt, &["persona", "persona-empty", "persona-go-connect"]);
    assert_a11y(&rt);
}

fn many_personas_state(count: usize) -> State {
    let mut state = two_accounts();
    state.view = ViewKey::Persona;
    let mut personas = vec![crate::model::PersonaItem {
        id: "default".into(),
        name: "玉兔".into(),
        content: "---\nname: 玉兔\n---\n\nDefault.\n".into(),
        cover_rev: None,
    }];
    for i in 1..count {
        let id = format!("persona-{i}");
        let name = format!("Persona {i}");
        personas.push(crate::model::PersonaItem {
            id: id.clone(),
            name: name.clone(),
            content: format!("---\nname: {name}\n---\n\nBody {i}.\n"),
            cover_rev: None,
        });
    }
    state.personas = Some(crate::model::PersonasResponse {
        current: "default".into(),
        personas,
    });
    state
}

#[test]
fn persona_card_title_scrim_sits_flush_at_bottom() {
    let rt = runtime(many_personas_state(3));
    let elements = rt.elements();
    let card = elements
        .iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-card-default"))
        .expect("persona-card-default");
    let scrim = elements
        .iter()
        .find(|e| {
            !e.exiting
                && e.key.as_deref() == Some("scrim")
                && e.rect[0] >= card.rect[0] - 1.0
                && e.rect[0] + e.rect[2] <= card.rect[0] + card.rect[2] + 1.0
        })
        .expect("bottom scrim inside persona-card-default");
    let card_bottom = card.rect[1] + card.rect[3];
    let scrim_bottom = scrim.rect[1] + scrim.rect[3];
    assert!(
        (scrim_bottom - card_bottom).abs() <= 4.0,
        "scrim must sit flush at card bottom: card={:?}, scrim={:?}",
        card.rect,
        scrim.rect
    );
    assert!(
        scrim.rect[1] > card.rect[1] + card.rect[3] * 0.5,
        "scrim must stay in lower half of portrait card: card={:?}, scrim={:?}",
        card.rect,
        scrim.rect
    );
    assert!(
        scrim.rect[2] >= card.rect[2] - 6.0,
        "scrim must span card width: card={:?}, scrim={:?}",
        card.rect,
        scrim.rect
    );
}

#[test]
fn persona_fence_supports_mouse_drag_horizontal_scroll() {
    let mut rt = runtime(many_personas_state(10));
    let scroll = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-fence-scroll"))
        .expect("persona-fence-scroll");
    let y = scroll.rect[1] + scroll.rect[3] * 0.5;
    let start_x = scroll.rect[0] + scroll.rect[2] * 0.75;
    let end_x = scroll.rect[0] + scroll.rect[2] * 0.25;

    assert_eq!(rt.scroll_offset_f64("persona-fence-scroll").unwrap().0, 0.0);
    rt.pointer_down(start_x, y);
    rt.frame(1.0 / 60.0);
    rt.pointer_move(end_x, y);
    rt.frame(1.0 / 60.0);
    let offset = rt.scroll_offset_f64("persona-fence-scroll").unwrap().0;
    assert!(
        offset > 80.0,
        "mouse drag should pan persona fence horizontally, got {offset}"
    );
    rt.pointer_up(end_x, y);
    rt.frame(1.0 / 60.0);
    assert_eq!(
        rt.state.persona_form.sub_view,
        PersonaSubView::Gallery,
        "dragging the fence must not trigger card open"
    );
}

#[test]
fn persona_outer_batch_delete_selection_and_confirm_flow() {
    let mut rt = runtime(many_personas_state(4));
    assert_has(&rt, &["persona-batch-enter", "persona-new"]);
    assert_a11y(&rt);

    rt.click("persona-batch-enter");
    rt.frame(0.0);
    assert!(rt.state.persona_form.batch_mode);
    assert!(!has(&rt, "persona-card-new"));
    assert_has(
        &rt,
        &[
            "persona-batch-select-all",
            "persona-batch-delete",
            "persona-batch-cancel",
        ],
    );
    assert_a11y(&rt);

    // Default / active persona is protected and cannot be selected.
    rt.click("persona-card-default");
    rt.frame(0.0);
    assert!(rt.state.persona_form.batch_selected.is_empty());

    rt.click("persona-card-persona-1");
    rt.frame(0.0);
    assert!(rt.state.persona_form.batch_selected.contains("persona-1"));
    assert_eq!(rt.state.persona_form.batch_selected.len(), 1);

    rt.click("persona-batch-select-all");
    rt.frame(0.0);
    assert_eq!(rt.state.persona_form.batch_selected.len(), 3);
    assert!(!rt.state.persona_form.batch_selected.contains("default"));

    rt.click("persona-batch-select-all");
    rt.frame(0.0);
    assert!(rt.state.persona_form.batch_selected.is_empty());

    rt.click("persona-card-persona-1");
    rt.frame(0.0);
    rt.click("persona-card-persona-2");
    rt.frame(0.0);
    rt.click("persona-batch-delete");
    rt.frame(0.0);
    assert!(rt.state.persona_form.batch_confirming);
    assert_has(
        &rt,
        &["inline-confirm", "inline-confirm-yes", "inline-confirm-no"],
    );
    assert_a11y(&rt);

    rt.click("inline-confirm-no");
    rt.frame(0.0);
    assert!(!rt.state.persona_form.batch_confirming);
    assert!(rt.state.persona_form.batch_mode);

    rt.click("persona-batch-cancel");
    rt.frame(0.0);
    assert!(!rt.state.persona_form.batch_mode);
    assert!(rt.state.persona_form.batch_selected.is_empty());
    assert_has(&rt, &["persona-batch-enter", "persona-card-new"]);
}

fn right_click_key(rt: &mut Runtime<State>, key: &str) {
    let el = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing element {key}"));
    let x = el.rect[0] + el.rect[2] * 0.5;
    let y = el.rect[1] + el.rect[3] * 0.5;
    rt.pointer_move(x, y);
    rt.secondary_down(x, y);
    rt.secondary_up(x, y);
    rt.frame(1.0 / 60.0);
}

#[test]
fn persona_card_context_menu_use_and_delete_flow() {
    let mut rt = runtime(many_personas_state(4));

    // Active / default persona: menu opens with both actions disabled.
    right_click_key(&mut rt, "persona-card-default");
    assert_has(
        &rt,
        &[
            "persona-context-menu",
            "persona-context-use",
            "persona-context-delete",
        ],
    );
    assert_a11y(&rt);
    let use_btn = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-context-use"))
        .expect("persona-context-use");
    let del_btn = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-context-delete"))
        .expect("persona-context-delete");
    assert!(use_btn.disabled, "active persona cannot be activated again");
    assert!(del_btn.disabled, "default/active persona cannot be deleted");

    // Escape closes context menu.
    press_key(&mut rt, Key::Escape);
    assert!(!has(&rt, "persona-context-menu"));
    assert!(rt.state.persona_form.context_menu.is_none());

    // Non-active persona: both Use and Delete are enabled.
    right_click_key(&mut rt, "persona-card-persona-1");
    assert_has(
        &rt,
        &[
            "persona-context-menu",
            "persona-context-use",
            "persona-context-delete",
        ],
    );
    assert_a11y(&rt);
    let use_btn = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-context-use"))
        .expect("persona-context-use");
    let del_btn = rt
        .elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some("persona-context-delete"))
        .expect("persona-context-delete");
    assert!(!use_btn.disabled);
    assert!(!del_btn.disabled);

    // Clicking outside scrim closes context menu.
    rt.click("persona-context-scrim");
    rt.frame(0.0);
    assert!(!has(&rt, "persona-context-menu"));

    // Clicking Delete opens outer inline confirmation and closes context menu.
    right_click_key(&mut rt, "persona-card-persona-1");
    rt.click("persona-context-delete");
    rt.frame(0.0);
    assert!(!has(&rt, "persona-context-menu"));
    assert_eq!(
        rt.state.persona_form.delete_confirm_id.as_deref(),
        Some("persona-1")
    );
    assert_has(
        &rt,
        &["inline-confirm", "inline-confirm-yes", "inline-confirm-no"],
    );
    assert_a11y(&rt);

    // Cancel dismisses inline confirm.
    rt.click("inline-confirm-no");
    rt.frame(0.0);
    assert!(rt.state.persona_form.delete_confirm_id.is_none());
    assert!(!has(&rt, "inline-confirm"));

    // Batch mode suppresses single-card context menu.
    rt.click("persona-batch-enter");
    rt.frame(0.0);
    right_click_key(&mut rt, "persona-card-persona-1");
    assert!(!has(&rt, "persona-context-menu"));
}

fn rect_of(rt: &Runtime<State>, key: &str) -> [f32; 4] {
    rt.elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing element {key}"))
        .rect
}

fn drag(rt: &mut Runtime<State>, from: (f32, f32), to: (f32, f32)) {
    rt.pointer_down(from.0, from.1);
    rt.frame(1.0 / 60.0);
    rt.pointer_move(to.0, to.1);
    rt.frame(1.0 / 60.0);
    rt.pointer_up(to.0, to.1);
    rt.frame(1.0 / 60.0);
}

#[test]
fn persona_fence_scroll_bar_drags_to_the_last_card() {
    let mut rt = runtime(many_personas_state(20));
    rt.frame(1.0 / 60.0);
    let viewport = rect_of(&rt, "persona-fence-scroll");
    let y = viewport[1] + viewport[3] - 4.0;
    drag(
        &mut rt,
        (viewport[0] + 20.0, y),
        (viewport[0] + viewport[2], y),
    );
    let add = rect_of(&rt, "persona-card-new");
    assert!(
        rt.scroll_offset_f64("persona-fence-scroll").unwrap().0 > 0.0
            && add[0] + add[2] <= viewport[0] + viewport[2] + 1.0,
        "dragging the bar to its end must reveal the last card: add={add:?}, viewport={viewport:?}"
    );
}

#[test]
fn persona_pages_scroll_vertically_at_minimum_window_size() {
    for sub_view in [PersonaSubView::Gallery, PersonaSubView::Detail] {
        let mut state = many_personas_state(10);
        state.persona_form.sub_view = sub_view;
        let mut rt = Runtime::new(state, app_view, (880.0, 600.0), Env::new(false, 1.0));
        rt.frame(0.0);
        rt.frame(1.0 / 60.0);
        let page = rect_of(&rt, "persona");
        let x = page[0] + page[2] - 4.0;
        drag(&mut rt, (x, page[1] + 20.0), (x, page[1] + page[3]));
        let inner = rect_of(&rt, "persona-inner");
        assert!(
            rt.scroll_offset_f64("persona").unwrap().1 > 0.0
                && inner[1] + inner[3] <= page[1] + page[3] + 1.0,
            "page bottom must be reachable: inner={inner:?}, page={page:?}"
        );
    }
}

#[test]
fn persona_body_scroll_bar_reaches_the_end_of_long_text() {
    let mut state = many_personas_state(2);
    state.persona_form.sub_view = PersonaSubView::Detail;
    state.persona_form.body = rune::TextEdit::new("line\n".repeat(80));
    let mut rt = runtime(state);
    rt.frame(1.0 / 60.0);
    reveal_in(&mut rt, "persona", "persona-body");
    let body = rect_of(&rt, "persona-body");
    let x = body[0] + body[2] - 4.0;
    drag(&mut rt, (x, body[1] + 12.0), (x, body[1] + body[3]));
    let offset = rt.scroll_offset_f64("persona-body").unwrap().1;
    assert!(
        offset > 1000.0,
        "long persona text must scroll, got {offset}"
    );
}
