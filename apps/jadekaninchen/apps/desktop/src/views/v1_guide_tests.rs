//! Headless coverage for the first-use guide.

use super::*;
use crate::actions::{self, GUIDE_STEPS};
use crate::i18n::Locale;
use crate::model::{AccountCreatedResponse, CreatedAccountId};

fn rect(rt: &Runtime<State>, key: &str) -> [f32; 4] {
    rt.elements()
        .into_iter()
        .find(|e| !e.exiting && e.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing key {key}"))
        .rect
}

fn guide_state() -> State {
    let mut state = scene_state("guide");
    if let Some(config) = state.config.clone() {
        let locale = state.locale.code().to_string();
        state.settings.load(&config, &locale, true);
    }
    state
}

#[test]
fn guide_walks_through_every_page_and_ends_on_the_overview() {
    let mut rt = runtime(guide_state());
    for (index, step) in GUIDE_STEPS.iter().enumerate() {
        rt.frame(0.0);
        // The lit place slides from entry to entry.
        rt.frame(2.0);
        rt.frame(2.0);
        assert_eq!(rt.state.guide_step, Some(index));
        assert_eq!(rt.state.view, step.view);
        assert_has(&rt, &[&format!("guide-card-{index}"), "guide-next"]);
        if let Some(anchor) = step.anchor {
            let [x, y, w, h] = rect(&rt, anchor);
            assert_eq!(rect(&rt, "guide-ring"), [x, y, w, h]);
            let (right, bottom) = (x + w, y + h);
            assert_eq!(rect(&rt, "guide-shade-top"), [0.0, 0.0, 1140.0, y]);
            assert_eq!(rect(&rt, "guide-shade-left"), [0.0, y, x, h]);
            assert_eq!(
                rect(&rt, "guide-shade-right"),
                [right, y, 1140.0 - right, h]
            );
            assert_eq!(
                rect(&rt, "guide-shade-bottom"),
                [0.0, bottom, 1140.0, 780.0 - bottom]
            );
        }
        assert_a11y(&rt);
        rt.click("guide-next");
    }
    rt.frame(0.0);
    assert_eq!(rt.state.guide_step, None);
    assert_eq!(rt.state.view, ViewKey::Overview);
    assert!(!has(&rt, "guide-overlay"));
}

#[test]
fn guide_keyboard_moves_and_skips() {
    let mut rt = runtime(guide_state());
    rt.click("guide-next");
    rt.frame(0.0);
    press_key(&mut rt, Key::Right);
    assert_eq!(rt.state.guide_step, Some(2));
    press_key(&mut rt, Key::Left);
    assert_eq!(rt.state.guide_step, Some(1));
    press_key(&mut rt, Key::Escape);
    assert_eq!(rt.state.guide_step, None);
}

#[test]
fn guide_fits_the_smallest_window_in_every_language() {
    for locale in Locale::ALL {
        for collapsed in [false, true] {
            let mut state = guide_state();
            state.locale = locale;
            state.rail_collapsed = collapsed;
            // The minimum window size in `app.rs`.
            let (width, height) = (880.0, 600.0);
            let mut rt = Runtime::new(state, app_view, (width, height), Env::new(false, 1.0));
            for index in 0..GUIDE_STEPS.len() {
                rt.frame(0.0);
                rt.frame(0.0);
                let [x, y, w, h] = rect(&rt, &format!("guide-card-{index}"));
                assert!(
                    x >= 0.0 && y >= 0.0 && x + w <= width && y + h <= height,
                    "{} page {index}: {x} {y} {w} {h}",
                    locale.code()
                );
                rt.click("guide-next");
            }
        }
    }
}

#[test]
fn guide_waits_for_an_account() {
    let rt = runtime(without_accounts(guide_state()));
    assert!(!has(&rt, "guide-overlay"));
    assert_has(&rt, &["onboarding"]);
}

#[test]
fn settings_reopen_the_guide_and_ask_about_unsaved_edits() {
    let mut state = guide_state();
    state.guide_step = None;
    state.view = ViewKey::Settings;
    state.settings.tab = SettingsTab::Desktop;
    let mut rt = runtime(state);
    reveal_in(&mut rt, "settings-view", "settings-guide-open");
    rt.click("settings-guide-open");
    rt.frame(0.0);
    assert_eq!(rt.state.guide_step, Some(0));

    rt.update(|s, _| {
        actions::close_guide(s);
        s.view = ViewKey::Settings;
        s.settings.timezone.replace_text("Asia/Tokyo");
    });
    rt.frame(0.0);
    reveal_in(&mut rt, "settings-view", "settings-guide-open");
    rt.click("settings-guide-open");
    rt.frame(0.0);
    assert_eq!(rt.state.guide_step, None);
    rt.click("leave-confirm-discard");
    rt.frame(0.0);
    assert_eq!(rt.state.guide_step, Some(0));
    assert_ne!(rt.state.settings.timezone.text, "Asia/Tokyo");
}

#[test]
fn only_the_first_account_starts_the_guide() {
    let created = || AccountCreatedResponse {
        account: CreatedAccountId {
            id: "acc-rabbit".into(),
        },
        ..AccountCreatedResponse::default()
    };
    let mut rt = runtime(overview_state());
    rt.update(move |s, _| actions::account_created(s, created(), false));
    rt.frame(0.0);
    assert!(!has(&rt, "guide-overlay"));

    let status = rt.state.status.clone();
    let mut rt = runtime(without_accounts(overview_state()));
    rt.update(move |s, _| actions::account_created(s, created(), true));
    rt.frame(0.0);
    assert!(!has(&rt, "guide-overlay"), "the account is not listed yet");
    rt.update(move |s, _| s.status = status);
    rt.frame(0.0);
    assert_has(&rt, &["guide-overlay", "guide-card-0"]);
}

#[test]
fn first_account_with_start_error_defers_guide_overlay() {
    let created_err = AccountCreatedResponse {
        account: CreatedAccountId {
            id: "acc-rabbit".into(),
        },
        start_error: Some(crate::model::HumanError {
            category: "auth".into(),
            code: Some("auth".into()),
            title: "Auth failed".into(),
            ..Default::default()
        }),
    };
    let status = overview_state().status.clone();
    let mut rt = runtime(without_accounts(overview_state()));
    rt.update(move |s, _| actions::account_created(s, created_err, true));
    rt.frame(0.0);
    rt.update(move |s, _| s.status = status);
    rt.frame(0.0);
    assert!(
        !has(&rt, "guide-overlay"),
        "guide must be deferred when account creation returned start_error"
    );
}
