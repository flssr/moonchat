//! Where the video call button appears.

use super::*;
use crate::theme;

fn shown(key: &str, program: Option<&'static str>) -> bool {
    let mut s = State::default();
    crate::demo::apply_scene(&mut s, "conversations");
    s.workbench.selected_key = key.into();
    video_call_button(&s, &theme::palette(false), program).is_some()
}

#[test]
fn shown_only_in_private_chats_of_builds_with_the_program() {
    assert!(shown("dm:100000001", Some("host.ps1")));
    assert!(!shown("room:2", Some("host.ps1")));
    assert!(!shown("", Some("host.ps1")));
    assert!(!shown("dm:100000001", None));
}
