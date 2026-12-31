use super::*;

#[test]
fn modal_fulfills_dialog_semantics_and_closes_once() {
    struct State {
        open: bool,
        closes: usize,
        actions: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        let footer = row()
            .key("dialog-actions")
            .gap(SPACE_2)
            .child(button(
                &p,
                "modal-cancel",
                "Cancel",
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| {
                    s.open = false;
                    s.closes += 1;
                },
            ))
            .child(button(
                &p,
                "modal-confirm",
                "Confirm",
                ButtonVariant::Primary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| s.actions += 1,
            ));
        col()
            .key("root")
            .size(720.0, 540.0)
            .padding(SPACE_4)
            .child(button(
                &p,
                "open-dialog",
                "Open",
                ButtonVariant::Primary,
                ButtonSize::Md,
                true,
                |s: &mut State, _: &mut Tx| s.open = true,
            ))
            .child(modal(
                &p,
                "confirm-dialog",
                s.open,
                "Delete preset?",
                "Close",
                |s: &mut State, _: &mut Tx| {
                    s.open = false;
                    s.closes += 1;
                },
                text("This cannot be undone.")
                    .font(crate::theme::body())
                    .color(p.text_secondary),
                Some(footer),
            ))
    }

    let mut rt = Runtime::new(
        State {
            open: true,
            closes: 0,
            actions: 0,
        },
        view,
        (720.0, 540.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);

    let tree = rt.accessibility_json();
    let dialog = a11y_find(&tree, "confirm-dialog").expect("dialog node");
    assert_eq!(dialog["role"], "dialog");
    assert_eq!(dialog["name"], "Delete preset?");
    assert!(has_state(dialog, "modal"));
    assert!(
        a11y_find(&tree, "open-dialog").is_none(),
        "background is inert while modal is open"
    );
    assert!(a11y_find(&tree, "confirm-dialog-title").is_some());

    // Footer action inside the modal is reachable.
    rt.click("modal-confirm");
    rt.frame(0.0);
    assert_eq!(rt.state.actions, 1);
    assert!(rt.state.open, "confirm handler left dialog open");

    // Escape closes exactly once.
    press_key(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(!rt.state.open);
    assert_eq!(rt.state.closes, 1, "Escape runs the close callback once");
    assert!(a11y_find(&rt.accessibility_json(), "confirm-dialog").is_none());

    // Reopen via the background button; scrim/backdrop click closes.
    rt.click("open-dialog");
    rt.frame(0.0);
    assert!(rt.state.open);
    rt.pointer_move(8.0, 8.0);
    rt.pointer_down(8.0, 8.0);
    rt.pointer_up(8.0, 8.0);
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(!rt.state.open, "backdrop click closes the dialog");
    assert_eq!(
        rt.state.closes, 2,
        "backdrop click runs the close callback once"
    );

    // Header close button closes.
    rt.click("open-dialog");
    rt.frame(0.0);
    rt.click("confirm-dialog-close");
    rt.frame(0.0);
    assert!(!rt.state.open);
    assert_eq!(rt.state.closes, 3);
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn drawer_renders_right_aligned_and_dismisses() {
    struct State {
        open: bool,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(true);
        let body = col()
            .key("drawer-content")
            .w_full()
            .gap(SPACE_2)
            .child(text("Drawer body").font(crate::theme::body()).color(p.text));
        let footer = button(
            &p,
            "drawer-done",
            "Done",
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| s.open = false,
        );
        let mut root = col().key("root").size(800.0, 560.0).padding(SPACE_4);
        if s.open {
            root = root.child(drawer(
                &p,
                "logs-drawer",
                "Logs",
                "Close",
                |s: &mut State, _: &mut Tx| s.open = false,
                380.0,
                body,
                Some(footer),
            ));
        }
        root
    }

    let mut rt = Runtime::new(
        State { open: true },
        view,
        (800.0, 560.0),
        Env::new(true, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let dialog = a11y_find(&tree, "logs-drawer").expect("drawer dialog");
    assert_eq!(dialog["role"], "dialog");
    assert_eq!(dialog["name"], "Logs");
    assert!(has_state(dialog, "modal"));
    let info = element_by_key(&rt, "logs-drawer");
    assert!(
        (info.rect[2] - 380.0).abs() < 1.0,
        "drawer width honored: {:?}",
        info.rect
    );
    assert!(
        info.rect[0] > 390.0,
        "drawer sits on the right side: {:?}",
        info.rect
    );

    rt.click("drawer-done");
    rt.frame(0.0);
    assert!(!rt.state.open);
    assert!(rt.find("logs-drawer").is_none());

    // Reopen and close with Escape.
    rt.update(|s, _| s.open = true);
    rt.frame(0.0);
    assert!(rt.find("logs-drawer").is_some());
    press_key(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(!rt.state.open);
    assert!(rt.find("logs-drawer").is_none());
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn popover_anchors_and_dismisses() {
    struct State {
        open: bool,
        actions: usize,
        closes: usize,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        let content = col()
            .key("mood-content")
            .gap(SPACE_2)
            .child(
                text("How are you feeling?")
                    .font(crate::theme::small())
                    .color(p.text_secondary),
            )
            .child(button(
                &p,
                "pop-action",
                "Boost mood",
                ButtonVariant::Primary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| s.actions += 1,
            ));
        col()
            .key("root")
            .size(720.0, 520.0)
            .padding(SPACE_4)
            .child(button(
                &p,
                "mood-trigger",
                "Mood",
                ButtonVariant::Secondary,
                ButtonSize::Md,
                true,
                |s: &mut State, _: &mut Tx| s.open = !s.open,
            ))
            .child(popover(
                &p,
                "mood-popover",
                "mood-trigger",
                s.open,
                |s: &mut State, _: &mut Tx| {
                    s.open = false;
                    s.closes += 1;
                },
                content,
            ))
    }

    let mut rt = Runtime::new(
        State {
            open: false,
            actions: 0,
            closes: 0,
        },
        view,
        (720.0, 520.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    assert!(
        rt.try_click("mood-popover").is_err(),
        "closed popover is not clickable"
    );
    assert!(a11y_find(&rt.accessibility_json(), "mood-popover").is_none());

    rt.click("mood-trigger");
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(rt.state.open);
    let tree = rt.accessibility_json();
    let pop = a11y_find(&tree, "mood-popover").expect("popover panel");
    assert_eq!(pop["role"], "dialog");
    rt.click("pop-action");
    rt.frame(0.0);
    assert_eq!(rt.state.actions, 1);

    press_key(&mut rt, Key::Escape);
    rt.frame(0.0);
    assert!(!rt.state.open);
    assert_eq!(rt.state.closes, 1);
    assert!(
        rt.try_click("mood-popover").is_err(),
        "closed popover is not clickable"
    );
    assert!(a11y_find(&rt.accessibility_json(), "mood-popover").is_none());

    // Reopen then dismiss via outside press.
    rt.click("mood-trigger");
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(rt.state.open);
    rt.pointer_move(6.0, 6.0);
    rt.pointer_down(6.0, 6.0);
    rt.pointer_up(6.0, 6.0);
    rt.frame(0.0);
    rt.frame(0.0);
    assert!(!rt.state.open, "outside press closes the popover");
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn toast_host_dismiss_and_actions() {
    struct State {
        dismissed: Vec<String>,
        acted: Vec<(String, String)>,
    }
    fn view(_s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        let toasts = vec![
            ToastItem::error("t1", "Connection failed").with_action("logs", "Open logs"),
            ToastItem::info("t2", "Settings saved"),
        ];
        col()
            .key("root")
            .size(720.0, 520.0)
            .padding(SPACE_4)
            .child(text("Content").font(crate::theme::body()).color(p.text))
            .child(toast_host_with_actions(
                &p,
                &toasts,
                |s: &mut State, _: &mut Tx, id: &str| s.dismissed.push(id.to_owned()),
                |s: &mut State, _: &mut Tx, toast: &str, action: &str| {
                    s.acted.push((toast.to_owned(), action.to_owned()))
                },
            ))
    }
    let mut rt = Runtime::new(
        State {
            dismissed: Vec::new(),
            acted: Vec::new(),
        },
        view,
        (720.0, 520.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let error_toast = a11y_find(&tree, "toast-t1").unwrap();
    assert_eq!(error_toast["role"], "alert");
    let info_toast = a11y_find(&tree, "toast-t2").unwrap();
    assert_eq!(info_toast["role"], "status");

    rt.click("toast-t1-action");
    rt.frame(0.0);
    assert_eq!(rt.state.acted, vec![("t1".to_owned(), "logs".to_owned())]);
    rt.click("toast-t1-dismiss");
    rt.frame(0.0);
    rt.click("toast-t2-dismiss");
    rt.frame(0.0);
    assert_eq!(rt.state.dismissed, vec!["t1".to_owned(), "t2".to_owned()]);

    // The simple host treats an action press as dismissal.
    let p = palette(false);
    let item = ToastItem::warn("t3", "Stale data").with_action("retry", "Retry");
    let _ = toast_host(&p, &[item], |s: &mut State, _: &mut Tx, id: &str| {
        s.dismissed.push(id.to_owned())
    });
}
