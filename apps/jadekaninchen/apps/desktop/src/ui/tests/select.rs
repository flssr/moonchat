use super::*;

#[test]
fn select_opens_chooses_escape_and_outside_click() {
    struct State {
        open: bool,
        selected: String,
        closes: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        let mut overlays = Vec::new();
        let trigger = select_field(
            &p,
            "preset-select",
            &s.selected,
            s.open,
            &[("Alpha", "Alpha"), ("Beta", "Beta"), ("Gamma", "Gamma")],
            |s: &mut State, _: &mut Tx| s.open = !s.open,
            |s: &mut State, _: &mut Tx, id: &str| s.selected = id.to_owned(),
            |s: &mut State, _: &mut Tx| {
                s.open = false;
                s.closes += 1;
            },
            &mut overlays,
        );
        col()
            .key("root")
            .size(640.0, 520.0)
            .padding(SPACE_4)
            .gap(SPACE_2)
            .child(field(&p, "Preset", None, None, trigger))
            .children(overlays)
    }

    let mut rt = Runtime::new(
        State {
            open: false,
            selected: "Alpha".to_owned(),
            closes: 0,
        },
        view,
        (640.0, 520.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    // Trigger exposes combobox semantics and the field label.
    let tree = rt.accessibility_json();
    let trigger = a11y_find(&tree, "preset-select").expect("select trigger");
    assert_eq!(trigger["role"], "combo-box");
    assert_eq!(trigger["name"], "Preset");
    assert!(has_state(trigger, "collapsed"));
    assert!(a11y_find(&tree, "preset-select-listbox").is_none());

    rt.click("preset-select");
    rt.frame(0.0);
    assert!(rt.state.open, "clicking the trigger opens the listbox");
    assert_eq!(
        rt.state.selected, "Alpha",
        "opening must not choose an option"
    );
    let tree = rt.accessibility_json();
    let listbox = a11y_find(&tree, "preset-select-listbox").expect("listbox open");
    assert_eq!(listbox["role"], "list-box");
    let alpha = a11y_find(&tree, "preset-select-option-Alpha").unwrap();
    assert_eq!(alpha["role"], "list-box-option");
    assert!(has_state(alpha, "selected"));

    rt.click("preset-select-option-Beta");
    rt.frame(0.0);
    assert_eq!(rt.state.selected, "Beta");
    assert!(!rt.state.open, "choosing closes the listbox");
    assert_eq!(
        element_by_key(&rt, "preset-select").label.as_deref(),
        Some("Preset")
    );
    assert!(
        rt.find("preset-select-listbox").is_none(),
        "listbox unmounts after choosing"
    );
    assert!(
        a11y_find(&rt.accessibility_json(), "preset-select-listbox").is_none(),
        "closed listbox leaves the accessibility tree"
    );

    // Focus returned to the trigger: Enter opens, Down moves and selects the next option.
    rt.frame(0.0);
    press_key(&mut rt, Key::Enter);
    rt.frame(0.0);
    assert!(rt.state.open, "Enter opens the listbox");
    press_key(&mut rt, Key::Down);
    rt.frame(0.0);
    assert_eq!(rt.state.selected, "Gamma", "Down selects the next option");
    assert!(!rt.state.open, "keyboard selection closes the listbox");

    // Reopen and dismiss with Escape.
    rt.click("preset-select");
    rt.frame(0.0);
    assert!(rt.state.open);
    let closes_before = rt.state.closes;
    press_key(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(!rt.state.open, "Escape closes the listbox");
    assert_eq!(
        rt.state.closes,
        closes_before + 1,
        "Escape closes exactly once"
    );

    // Reopen and dismiss by clicking outside (modal outside-press dismissal).
    rt.click("preset-select");
    rt.frame(0.0);
    assert!(rt.state.open);
    rt.pointer_move(8.0, 8.0);
    rt.pointer_down(8.0, 8.0);
    rt.pointer_up(8.0, 8.0);
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(!rt.state.open, "outside click closes the listbox");
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn radio_group_selects_option() {
    struct State {
        level: String,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(420.0, 280.0)
            .padding(SPACE_4)
            .child(field(
                &p,
                "Log level",
                None,
                None,
                radio_group(
                    &p,
                    "level",
                    &[("info", "Info"), ("warn", "Warning"), ("error", "Error")],
                    &s.level,
                    |s: &mut State, _: &mut Tx, id: &str| s.level = id.to_owned(),
                ),
            ))
    }

    let mut rt = Runtime::new(
        State {
            level: "info".to_owned(),
        },
        view,
        (420.0, 280.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let group = a11y_find(&tree, "level").expect("radiogroup");
    assert_eq!(group["role"], "radio-group");
    assert_eq!(group["name"], "Log level");
    assert!(has_state(
        a11y_find(&tree, "level-option-info").unwrap(),
        "checked"
    ));

    rt.click("level-option-error");
    rt.frame(0.0);
    assert_eq!(rt.state.level, "error");
    let tree = rt.accessibility_json();
    assert!(has_state(
        a11y_find(&tree, "level-option-error").unwrap(),
        "checked"
    ));
    assert!(has_state(
        a11y_find(&tree, "level-option-info").unwrap(),
        "unchecked"
    ));
}
