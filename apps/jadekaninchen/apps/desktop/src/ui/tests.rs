//! Headless Rune runtime tests for the shared UI primitives.

use rune::rune_json::Value;
use rune::{col, row, text, Cx, El, Env, Key, KeyEvent, LiveRegion, Mods, Runtime, TextEdit, Tx};

use crate::theme::{palette, SPACE_2, SPACE_3, SPACE_4};

use super::*;

fn a11y_find<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    if v["key"] == key {
        return Some(v);
    }
    v["children"]
        .as_array()?
        .iter()
        .find_map(|child| a11y_find(child, key))
}

fn has_state(v: &Value, state: &str) -> bool {
    v["states"]
        .as_array()
        .is_some_and(|states| states.iter().any(|s| s.as_str() == Some(state)))
}

fn press_key<S: 'static>(rt: &mut Runtime<S>, key: Key) {
    rt.key(KeyEvent {
        key,
        mods: Mods::default(),
    });
    rt.frame(0.0);
}

fn type_text<S: 'static>(rt: &mut Runtime<S>, chunk: &str) {
    press_key(rt, Key::Text(chunk.to_owned()));
}

fn element_by_key<S: 'static>(rt: &Runtime<S>, key: &str) -> rune::runtime::ElementInfo {
    rt.elements()
        .into_iter()
        .find(|e| e.key.as_deref() == Some(key))
        .unwrap_or_else(|| panic!("missing element keyed {key:?}"))
}

mod overlays;
mod select;
mod showcase;

#[test]
fn button_press_announce_and_disabled_state() {
    struct State {
        clicks: usize,
        enabled: bool,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(420.0, 240.0)
            .padding(SPACE_4)
            .gap(SPACE_2)
            .child(button(
                &p,
                "save-btn",
                "Save",
                ButtonVariant::Primary,
                ButtonSize::Md,
                s.enabled,
                |s: &mut State, tx: &mut Tx| {
                    s.clicks += 1;
                    tx.announce("Saved", LiveRegion::Polite);
                },
            ))
            .child(button(
                &p,
                "disabled-btn",
                "Disabled",
                ButtonVariant::Secondary,
                ButtonSize::Md,
                false,
                |s: &mut State, _: &mut Tx| s.clicks += 100,
            ))
    }

    let mut rt = Runtime::new(
        State {
            clicks: 0,
            enabled: true,
        },
        view,
        (420.0, 240.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    let tree = rt.accessibility_json();
    let node = a11y_find(&tree, "save-btn").expect("save button in a11y tree");
    assert_eq!(node["role"], "button");
    assert_eq!(node["name"], "Save");

    rt.click("save-btn");
    rt.frame(0.0);
    assert_eq!(rt.state.clicks, 1);
    assert_eq!(
        rt.take_announcements(),
        vec![("Saved".to_owned(), LiveRegion::Polite)]
    );

    let disabled = element_by_key(&rt, "disabled-btn");
    assert!(disabled.disabled, "disabled button reports disabled");
    rt.click("disabled-btn");
    rt.frame(0.0);
    assert_eq!(rt.state.clicks, 1, "disabled button ignores presses");

    rt.update(|s, _| s.enabled = false);
    rt.frame(0.0);
    rt.click("save-btn");
    rt.frame(0.0);
    assert_eq!(rt.state.clicks, 1, "disabling removes the press handler");
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn icon_link_and_copy_buttons() {
    struct State {
        links: usize,
    }
    fn view(_s: &State, _: &mut Cx<State>) -> El {
        let p = palette(true);
        col()
            .key("root")
            .size(460.0, 220.0)
            .padding(SPACE_4)
            .gap(SPACE_2)
            .child(icon_button(
                &p,
                "refresh-btn",
                "refresh",
                "Refresh",
                true,
                |s: &mut State, _: &mut Tx| s.links += 10,
            ))
            .child(link_button(
                &p,
                "docs-link",
                "Open docs",
                true,
                |s: &mut State, _: &mut Tx| s.links += 1,
            ))
            .child(copy_button(&p, "copy-btn", "token-123", "Copy", "Copied"))
    }

    let mut rt = Runtime::new(
        State { links: 0 },
        view,
        (460.0, 220.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);

    let tree = rt.accessibility_json();
    assert_eq!(a11y_find(&tree, "refresh-btn").unwrap()["name"], "Refresh");
    assert_eq!(a11y_find(&tree, "docs-link").unwrap()["role"], "link");
    assert_eq!(a11y_find(&tree, "docs-link").unwrap()["name"], "Open docs");
    assert_eq!(a11y_find(&tree, "copy-btn").unwrap()["name"], "Copy");

    rt.click("refresh-btn");
    rt.frame(0.0);
    rt.click("docs-link");
    rt.frame(0.0);
    assert_eq!(rt.state.links, 11);

    rt.click("copy-btn");
    rt.frame(0.0);
    assert_eq!(
        rt.take_announcements(),
        vec![("Copied".to_owned(), LiveRegion::Polite)]
    );
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn switch_toggles_and_exposes_checked_state() {
    struct State {
        on: bool,
        toggles: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(420.0, 240.0)
            .padding(SPACE_4)
            .gap(SPACE_2)
            .child(switch_control(
                &p,
                "notify-switch",
                s.on,
                "Enable notifications",
                true,
                |s: &mut State, _: &mut Tx| {
                    s.on = !s.on;
                    s.toggles += 1;
                },
            ))
            .child(switch_setting_row(
                &p,
                "auto-row",
                "Auto start",
                Some("Launch with the system"),
                s.on,
                true,
                |s: &mut State, _: &mut Tx| {
                    s.on = !s.on;
                    s.toggles += 1;
                },
            ))
            .child(switch_control(
                &p,
                "locked-switch",
                false,
                "Locked",
                false,
                |s: &mut State, _: &mut Tx| s.toggles += 100,
            ))
    }

    let mut rt = Runtime::new(
        State {
            on: false,
            toggles: 0,
        },
        view,
        (420.0, 240.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    let tree = rt.accessibility_json();
    let sw = a11y_find(&tree, "notify-switch").expect("switch node");
    assert_eq!(sw["role"], "switch");
    assert_eq!(sw["name"], "Enable notifications");
    assert!(!has_state(sw, "checked"));
    assert!(has_state(sw, "unchecked"));

    rt.click("notify-switch");
    rt.frame(0.0);
    assert!(rt.state.on);
    assert_eq!(rt.state.toggles, 1);
    let tree = rt.accessibility_json();
    let sw = a11y_find(&tree, "notify-switch").expect("switch node");
    assert!(has_state(sw, "checked"));

    // Whole-row switch: clicking the row label toggles and the row is the single switch node.
    assert!(rt.find_by_role("switch", "Auto start").is_ok());
    rt.click("auto-row");
    rt.frame(0.0);
    assert!(!rt.state.on);
    assert_eq!(rt.state.toggles, 2);

    // Locked switch does not change state.
    rt.click("locked-switch");
    rt.frame(0.0);
    assert_eq!(rt.state.toggles, 2);
    assert!(element_by_key(&rt, "locked-switch").disabled);
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn tabs_and_segmented_control_change_selection() {
    struct State {
        tab: String,
        segment: String,
        tab_changes: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(560.0, 300.0)
            .padding(SPACE_4)
            .gap(SPACE_4)
            .child(tabs(
                &p,
                "main-tabs",
                &[
                    ("overview", "Overview"),
                    ("logs", "Logs"),
                    ("settings", "Settings"),
                ],
                &s.tab,
                |s: &mut State, _: &mut Tx, id: &str| {
                    s.tab = id.to_owned();
                    s.tab_changes += 1;
                },
            ))
            .child(segmented_control(
                &p,
                "density",
                &[("light", "Light"), ("dark", "Dark")],
                &s.segment,
                |s: &mut State, _: &mut Tx, id: &str| s.segment = id.to_owned(),
            ))
    }

    let mut rt = Runtime::new(
        State {
            tab: "overview".to_owned(),
            segment: "light".to_owned(),
            tab_changes: 0,
        },
        view,
        (560.0, 300.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    let tree = rt.accessibility_json();
    let overview = a11y_find(&tree, "main-tabs-tab-overview").unwrap();
    assert_eq!(overview["role"], "tab");
    assert_eq!(overview["name"], "Overview");
    assert!(has_state(overview, "selected"));
    let logs = a11y_find(&tree, "main-tabs-tab-logs").unwrap();
    assert!(has_state(logs, "unselected"));

    rt.click("main-tabs-tab-logs");
    rt.frame(0.0);
    assert_eq!(rt.state.tab, "logs");
    assert_eq!(rt.state.tab_changes, 1);
    let tree = rt.accessibility_json();
    assert!(has_state(
        a11y_find(&tree, "main-tabs-tab-logs").unwrap(),
        "selected"
    ));
    assert!(has_state(
        a11y_find(&tree, "main-tabs-tab-overview").unwrap(),
        "unselected"
    ));

    // Arrow-key roving focus moves and activates the next tab.
    rt.click("main-tabs-tab-overview");
    rt.frame(0.0);
    press_key(&mut rt, Key::Right);
    rt.frame(0.0);
    assert_eq!(rt.state.tab, "logs");
    assert!(rt.state.tab_changes >= 2);

    let tree = rt.accessibility_json();
    let seg_light = a11y_find(&tree, "density-segment-light").unwrap();
    assert_eq!(seg_light["role"], "radio-button");
    assert!(has_state(seg_light, "checked"));
    rt.click("density-segment-dark");
    rt.frame(0.0);
    assert_eq!(rt.state.segment, "dark");
    let tree = rt.accessibility_json();
    assert!(has_state(
        a11y_find(&tree, "density-segment-dark").unwrap(),
        "checked"
    ));
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn text_input_edits_submits_and_reports_errors() {
    struct State {
        name: TextEdit,
        other: TextEdit,
        secret: TextEdit,
        submits: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(520.0, 420.0)
            .padding(SPACE_4)
            .gap(SPACE_4)
            .child(field(
                &p,
                "Display name",
                Some("Shown to other members"),
                None,
                text_input_control(
                    &p,
                    "name-input",
                    &s.name,
                    |s: &mut State| &mut s.name,
                    "Type a name",
                    false,
                    |s: &mut State, _: &mut Tx| s.submits += 1,
                ),
            ))
            .child(field(
                &p,
                "API token",
                None,
                None,
                text_input_control(
                    &p,
                    "token-input",
                    &s.secret,
                    |s: &mut State| &mut s.secret,
                    "Paste token",
                    true,
                    (),
                ),
            ))
            .child(field(
                &p,
                "Required key",
                None,
                Some("This field is required"),
                text_input_control(
                    &p,
                    "error-input",
                    &s.other,
                    |s: &mut State| &mut s.other,
                    "",
                    false,
                    (),
                ),
            ))
    }

    let mut rt = Runtime::new(
        State {
            name: TextEdit::default(),
            other: TextEdit::default(),
            secret: TextEdit::default(),
            submits: 0,
        },
        view,
        (520.0, 420.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    let info = element_by_key(&rt, "name-input");
    assert_eq!(info.label.as_deref(), Some("Display name"));
    let tree = rt.accessibility_json();
    let name_node = a11y_find(&tree, "name-input").expect("name field node");
    assert_eq!(name_node["description"], "Shown to other members");
    let err_node = a11y_find(&tree, "error-input").expect("error field node");
    assert_eq!(err_node["description"], "This field is required");
    assert!(
        has_state(err_node, "invalid") || element_by_key(&rt, "error-input").role == "text-input"
    );
    assert!(element_by_key(&rt, "field-error").role == "alert");

    rt.click("name-input");
    type_text(&mut rt, "Ada");
    assert_eq!(rt.state.name.text, "Ada");
    press_key(&mut rt, Key::Enter);
    assert_eq!(rt.state.submits, 1, "Return submits a single-line field");

    // Secure input receives text but never exposes its value in the a11y tree.
    rt.click("token-input");
    type_text(&mut rt, "s3cret");
    rt.frame(0.0);
    assert_eq!(rt.state.secret.text, "s3cret");
    let secure_path = element_by_key(&rt, "token-input").path;
    assert!(rt.element_is_secure(&secure_path));
    let tree = rt.accessibility_json();
    let secure_node = a11y_find(&tree, "token-input").expect("secure field node");
    assert_eq!(secure_node["role"], "password-input");
    assert!(
        secure_node["value"].is_null(),
        "secure value is not exposed"
    );
    assert!(!rt.a11y_json().contains("s3cret"));
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn textarea_return_inserts_newline_option() {
    struct State {
        note: TextEdit,
        note2: TextEdit,
        submits: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(520.0, 360.0)
            .padding(SPACE_4)
            .gap(SPACE_4)
            .child(field(
                &p,
                "Multiline note",
                None,
                None,
                textarea_control(
                    &p,
                    "note-area",
                    &s.note,
                    |s: &mut State| &mut s.note,
                    "Multiline note",
                    "Write a note",
                    120.0,
                    true,
                    |s: &mut State, _: &mut Tx| s.submits += 1,
                ),
            ))
            .child(field(
                &p,
                "Submit on enter",
                None,
                None,
                textarea_control(
                    &p,
                    "enter-area",
                    &s.note2,
                    |s: &mut State| &mut s.note2,
                    "Submit on enter",
                    "",
                    96.0,
                    false,
                    |s: &mut State, _: &mut Tx| s.submits += 1,
                ),
            ))
    }

    let mut rt = Runtime::new(
        State {
            note: TextEdit::default(),
            note2: TextEdit::default(),
            submits: 0,
        },
        view,
        (520.0, 360.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let info = element_by_key(&rt, "note-area");
    assert!(
        info.rect[3] >= 100.0,
        "minimum height honored: {:?}",
        info.rect
    );

    rt.click("note-area");
    type_text(&mut rt, "line1");
    press_key(&mut rt, Key::Enter);
    assert_eq!(
        rt.state.note.text, "line1\n",
        "Enter inserts a newline when configured"
    );
    assert_eq!(rt.state.submits, 0);

    rt.click("enter-area");
    press_key(&mut rt, Key::Enter);
    assert_eq!(
        rt.state.submits, 1,
        "Enter submits when newline insertion is off"
    );
}

#[test]
fn textarea_scrolls_long_content_inside_its_viewport() {
    struct State {
        note: TextEdit,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(520.0, 360.0)
            .padding(SPACE_4)
            .child(field(
                &p,
                "Note",
                None,
                None,
                textarea_control(
                    &p,
                    "long-note",
                    &s.note,
                    |s: &mut State| &mut s.note,
                    "Note",
                    "",
                    120.0,
                    true,
                    (),
                ),
            ))
    }

    let long = (1..=40)
        .map(|line| format!("line {line}"))
        .collect::<Vec<_>>()
        .join("\n");
    let mut rt = Runtime::new(
        State {
            note: TextEdit::new(&long),
        },
        view,
        (520.0, 360.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let info = element_by_key(&rt, "long-note");
    assert!(
        info.rect[3] >= 100.0 && info.rect[3] <= 321.0,
        "long content must stay within the capped viewport: {:?}",
        info.rect
    );
    assert!(
        info.clips && info.scroll_axes[1],
        "overflowing textarea must clip and scroll internally: clips={} axes={:?}",
        info.clips,
        info.scroll_axes
    );
}

#[test]
fn checkbox_toggles() {
    struct State {
        checked: bool,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(360.0, 160.0)
            .padding(SPACE_4)
            .child(checkbox(
                &p,
                "agree",
                s.checked,
                "I agree",
                true,
                |s: &mut State, _: &mut Tx| s.checked = !s.checked,
            ))
    }
    let mut rt = Runtime::new(
        State { checked: false },
        view,
        (360.0, 160.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let node = a11y_find(&tree, "agree").unwrap();
    assert_eq!(node["role"], "check-box");
    assert_eq!(node["name"], "I agree");
    assert!(has_state(node, "unchecked"));
    rt.click("agree");
    rt.frame(0.0);
    assert!(rt.state.checked);
    let tree = rt.accessibility_json();
    assert!(has_state(a11y_find(&tree, "agree").unwrap(), "checked"));
}

#[test]
fn inline_confirm_respects_busy_and_callbacks() {
    struct State {
        busy: bool,
        confirms: usize,
        cancels: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(560.0, 200.0)
            .padding(SPACE_4)
            .child(inline_confirm(
                &p,
                "Delete this preset?",
                "Delete",
                "Cancel",
                true,
                s.busy,
                |s: &mut State, _: &mut Tx| s.confirms += 1,
                |s: &mut State, _: &mut Tx| s.cancels += 1,
            ))
    }
    let mut rt = Runtime::new(
        State {
            busy: false,
            confirms: 0,
            cancels: 0,
        },
        view,
        (560.0, 200.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let dialog = a11y_find(&tree, "inline-confirm").unwrap();
    assert_eq!(dialog["role"], "alert-dialog");
    assert_eq!(dialog["name"], "Delete this preset?");

    rt.click("inline-confirm-no");
    rt.frame(0.0);
    rt.click("inline-confirm-yes");
    rt.frame(0.0);
    assert_eq!(rt.state.cancels, 1);
    assert_eq!(rt.state.confirms, 1);

    rt.update(|s, _| s.busy = true);
    rt.frame(0.0);
    assert!(element_by_key(&rt, "inline-confirm-yes").disabled);
    rt.click("inline-confirm-yes");
    rt.frame(0.0);
    assert_eq!(rt.state.confirms, 1, "busy confirm ignores presses");
    assert!(
        rt.elements().iter().any(|e| e.role == "progressbar"),
        "busy state shows a spinner"
    );
}
