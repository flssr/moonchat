//! Headless coverage of the calls page.

use super::*;
use rune::{Env, Runtime};

fn page(change: impl FnOnce(&mut State)) -> Runtime<State> {
    let mut s = State::default();
    crate::demo::apply_scene(&mut s, "calls");
    change(&mut s);
    let mut rt = Runtime::new(
        s,
        |s: &State, cx: &mut rune::Cx<State>| crate::views::view(s, cx),
        (1140.0, 2600.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    rt
}

fn has(rt: &Runtime<State>, key: &str) -> bool {
    rt.elements()
        .into_iter()
        .any(|e| !e.exiting && e.key.as_deref() == Some(key))
}

fn settings(rt: &Runtime<State>) -> &crate::model::CallSettings {
    &rt.state.calls.setup.as_ref().unwrap().settings
}

#[test]
fn shows_what_the_call_type_has() {
    let mut rt = page(|_| {});
    for key in [
        "calls-key-openai",
        "calls-key-speech",
        "calls-open-voice-test",
        "calls-eagerness",
    ] {
        assert!(has(&rt, key), "{key}");
    }
    assert!(!has(&rt, "calls-pace") && !has(&rt, "calls-open-design"));
    rt.click("calls-type-doubao");
    rt.frame(0.0);
    assert_eq!(settings(&rt).speaker, "doubao");
    assert!(has(&rt, "calls-key-doubao") && has(&rt, "calls-pace"));
    assert!(!has(&rt, "calls-key-openai") && !has(&rt, "calls-eagerness"));
    rt.click("calls-type-openai");
    rt.frame(0.0);
    assert!(has(&rt, "calls-open-design") && has(&rt, "calls-open-rvc"));
}

#[test]
fn says_what_is_missing() {
    let s = page(|_| {}).state;
    let mut setup = s.calls.setup.clone().unwrap();
    assert_eq!(missing(&s, &setup).as_deref(), Some("还没有火山引擎 Key"));
    setup.settings.speaker = "doubao".into();
    assert_eq!(missing(&s, &setup), None);
    setup.keys.get_mut("doubao").unwrap().chosen.clear();
    assert_eq!(
        missing(&s, &setup).as_deref(),
        Some("还没有选好用哪个火山引擎 Key")
    );
}

#[test]
fn choices_change_the_settings() {
    let mut rt = page(|_| {});
    rt.click("calls-greet");
    rt.frame(0.0);
    assert!(!settings(&rt).greet);
    rt.click("calls-type-doubao");
    rt.frame(0.0);
    rt.click("calls-key-doubao");
    rt.frame(0.0);
    rt.click("calls-key-doubao-option-1");
    rt.frame(0.0);
    assert_eq!(
        rt.state.calls.setup.as_ref().unwrap().keys["doubao"].chosen,
        "1"
    );
    assert_eq!(rt.state.calls.pending_keys["doubao"], "1");
    assert_eq!(rt.state.calls.open_select, None);
}

#[test]
fn calls_by_the_agent_have_their_own_settings() {
    let mut rt = page(|_| {});
    let config = |rt: &Runtime<State>| rt.state.calls.ring.as_ref().unwrap().config.clone();
    rt.click("calls-ring-from");
    rt.frame(0.0);
    rt.click("calls-ring-from-option-05-00");
    rt.frame(0.0);
    assert_eq!(config(&rt).quiet_hours, "23:00-05:00");
    rt.click("calls-ring-enabled");
    rt.frame(0.0);
    assert!(!config(&rt).enabled);
    assert!(!has(&rt, "calls-ring-hours") && has(&rt, "calls-ring-test"));
    let without = page(|s| s.calls.ring = None);
    assert!(!has(&without, "calls-ring-card"));
}

#[test]
fn a_custom_voice_id_stays_visible() {
    let rt = page(|s| {
        s.calls.setup.as_mut().unwrap().settings.volcano_voice = "S_mine".into();
    });
    let shown = rt
        .elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some("calls-voice"))
        .and_then(|e| e.label);
    assert!(shown.is_some());
    assert_eq!(settings(&rt).volcano_voice, "S_mine");
}

#[test]
fn only_builds_with_the_call_program_have_the_page() {
    let shown = |program| {
        let rt = page(|s| {
            s.view = ViewKey::Overview;
            s.calls.program = program;
        });
        has(&rt, "nav-calls")
    };
    assert!(shown(Some("host.ps1")));
    assert!(!shown(None));
}

#[test]
fn an_agent_that_never_connected_has_no_calls_yet() {
    let rt = page(|s| {
        s.calls.agent.clear();
        s.calls.setup = None;
    });
    assert!(has(&rt, "calls-no-agent") && !has(&rt, "calls-type-card"));
}

#[test]
fn every_control_has_a_name_in_each_language() {
    for locale in crate::i18n::Locale::ALL {
        for speaker in ["openai", "volcano", "doubao"] {
            let rt = page(|s| {
                s.locale = locale;
                s.calls.setup.as_mut().unwrap().settings.speaker = speaker.into();
            });
            let issues = rt.a11y_audit();
            assert!(issues.is_empty(), "{locale:?} {speaker}: {issues:#?}");
        }
    }
}

#[test]
fn leads_to_mondchat_for_the_sounds() {
    for has_ring in [true, false] {
        let rt = page(|s| {
            if !has_ring {
                s.calls.ring = None;
            }
        });
        assert!(has(&rt, "calls-sounds-about"));
    }
}
