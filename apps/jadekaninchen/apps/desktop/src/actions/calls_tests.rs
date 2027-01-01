//! What the calls page saves and opens.

use super::*;
use crate::model::ConversationItem;

fn chat(key: &str, at: &str) -> ConversationItem {
    ConversationItem {
        conversation_key: key.into(),
        last_activity_at: Some(at.into()),
        ..ConversationItem::default()
    }
}

#[test]
fn calls_are_for_the_latest_private_chat() {
    let mut s = State::default();
    assert_eq!(call_user(&s), None);
    s.memory_conversations = vec!["room:3".into(), "dm:7".into()];
    assert_eq!(call_user(&s).as_deref(), Some("7"));
    s.conversations = vec![
        chat("dm:1", "2026-12-01"),
        chat("room:2", "2026-12-09"),
        chat("dm:5", "2026-12-08"),
    ];
    assert_eq!(call_user(&s).as_deref(), Some("5"));
}

#[test]
fn the_call_program_can_ask_for_an_agent() {
    let mut s = State::default();
    crate::demo::apply_scene(&mut s, "overview");
    // Normal builds have none.
    s.calls.program = Some("host.ps1");
    show_calls_of(&mut s, "10240001");
    assert_eq!(s.view, ViewKey::Calls);
    assert_eq!(s.calls.agent, "10240001");
}

#[test]
fn a_change_shows_at_once_and_unknown_ones_do_nothing() {
    let mut s = State::default();
    crate::demo::apply_scene(&mut s, "calls");
    change_call(&mut s, "speaker", "doubao");
    change_call(&mut s, "greet", false);
    change_call(&mut s, "pace", 7);
    let settings = &s.calls.setup.as_ref().unwrap().settings;
    assert_eq!(settings.speaker, "doubao");
    assert!(!settings.greet);
    assert_eq!(settings.pace, "normal");
    assert_eq!(s.calls.pending_settings.len(), 2);
}
