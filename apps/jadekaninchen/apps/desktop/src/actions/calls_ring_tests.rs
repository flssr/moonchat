//! Settings and tests of calls by the agent.

use super::*;

#[test]
fn a_change_shows_at_once_and_unknown_ones_do_nothing() {
    let mut s = State::default();
    crate::demo::apply_scene(&mut s, "calls");
    change_ring(&mut s, "enabled", false);
    change_ring(&mut s, "maxPerDay", 3);
    change_ring(&mut s, "maxPerDay", "many");
    let config = &s.calls.ring.as_ref().unwrap().config;
    assert!(!config.enabled);
    assert_eq!(config.max_per_day, 3);
    assert_eq!(s.calls.pending_ring.len(), 2);
}

#[test]
fn only_a_ring_that_did_not_show_needs_a_word() {
    assert_eq!(ring_problem("ringing"), None);
    assert_eq!(ring_problem("full-screen"), Some("callsRingFullScreen"));
    assert_eq!(ring_problem("failed"), Some("callsRingNotNow"));
}
