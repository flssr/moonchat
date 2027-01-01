use super::*;

#[test]
fn card_badges_and_icons_render() {
    fn view(_: &(), _: &mut Cx<()>) -> El {
        let p = palette(false);
        col()
            .key("root")
            .size(620.0, 520.0)
            .padding(SPACE_4)
            .gap(SPACE_3)
            .child(card(
                &p,
                "summary-card",
                Some("Account summary"),
                Some("Runtime state and quick facts"),
                Some(badge(&p, "New", BadgeTone::Accent)),
                vec![
                    row()
                        .key("badge-row")
                        .gap(SPACE_2)
                        .child(badge(&p, "Neutral", BadgeTone::Neutral))
                        .child(badge(&p, "Healthy", BadgeTone::Success))
                        .child(state_badge(&p, "SYNCING"))
                        .child(state_badge(&p, "live")),
                    row().key("icon-row").gap(SPACE_2).children(
                        [
                            "overview",
                            "conversations",
                            "presets",
                            "settings",
                            "logs",
                            "search",
                            "plus",
                            "chevron",
                        ]
                        .into_iter()
                        .enumerate()
                        .map(|(i, name)| icon(&p, name).key(format!("icon-{i}"))),
                    ),
                ],
            ))
            .child(skeleton(&p, 180.0, 14.0).key("skel"))
            .child(spinner(&p, 20.0).key("spin"))
    }

    let mut rt = Runtime::new((), view, (620.0, 520.0), Env::new(false, 1.0));
    rt.frame(0.0);
    let tree = rt.accessibility_json();
    let heading = a11y_find(&tree, "summary-card-title").expect("card title");
    assert_eq!(heading["role"], "heading");
    assert_eq!(heading["name"], "Account summary");
    let syncing = a11y_find(&tree, "state-badge-syncing").expect("state badge");
    assert_eq!(syncing["role"], "status");
    assert_eq!(syncing["name"], "SYNCING");
    let live = a11y_find(&tree, "state-badge-live").expect("live state badge");
    assert_eq!(live["name"], "LIVE");
    let icon0 = element_by_key(&rt, "icon-0");
    assert!(icon0.rect[2] > 0.0 && icon0.rect[3] > 0.0);
    assert!(element_by_key(&rt, "skel").rect[2] >= 170.0);
    let spin = element_by_key(&rt, "spin");
    assert_eq!(spin.role, "progressbar");
    assert!(
        rt.a11y_audit().is_empty(),
        "unexpected a11y issues: {:?}",
        rt.a11y_audit()
    );
}

#[test]
fn combined_showcase_has_no_a11y_audit_issues() {
    struct State {
        enabled: bool,
        on: bool,
        tab: String,
        value: TextEdit,
    }
    fn view(s: &State, _: &mut Cx<State>) -> El {
        let p = palette(false);
        let right = badge(&p, "LIVE", BadgeTone::Success);
        let _ = s;
        col()
            .key("root")
            .size(760.0, 720.0)
            .padding(SPACE_4)
            .gap(SPACE_3)
            .child(card(
                &p,
                "showcase-card",
                Some("Primitives"),
                Some("All shared controls in one view"),
                Some(right),
                vec![
                    row()
                        .key("actions")
                        .gap(SPACE_2)
                        .child(button(
                            &p,
                            "primary",
                            "Primary",
                            ButtonVariant::Primary,
                            ButtonSize::Md,
                            s.enabled,
                            |s: &mut State, _: &mut Tx| s.enabled = !s.enabled,
                        ))
                        .child(button(
                            &p,
                            "secondary",
                            "Secondary",
                            ButtonVariant::Secondary,
                            ButtonSize::Sm,
                            true,
                            |_: &mut State, _: &mut Tx| {},
                        ))
                        .child(button(
                            &p,
                            "ghost",
                            "Ghost",
                            ButtonVariant::Ghost,
                            ButtonSize::Sm,
                            true,
                            |_: &mut State, _: &mut Tx| {},
                        ))
                        .child(button(
                            &p,
                            "danger",
                            "Delete",
                            ButtonVariant::Danger,
                            ButtonSize::Sm,
                            true,
                            |_: &mut State, _: &mut Tx| {},
                        ))
                        .child(icon_button(
                            &p,
                            "showcase-refresh",
                            "refresh",
                            "Refresh data",
                            true,
                            |_: &mut State, _: &mut Tx| {},
                        )),
                    switch_setting_row(
                        &p,
                        "showcase-switch",
                        "Notifications",
                        Some("Toast when a sync finishes"),
                        s.on,
                        true,
                        |s: &mut State, _: &mut Tx| s.on = !s.on,
                    ),
                    checkbox(
                        &p,
                        "showcase-check",
                        s.on,
                        "Remember this device",
                        true,
                        |s: &mut State, _: &mut Tx| s.on = !s.on,
                    ),
                    tabs(
                        &p,
                        "showcase-tabs",
                        &[("one", "One"), ("two", "Two")],
                        &s.tab,
                        |s: &mut State, _: &mut Tx, id: &str| s.tab = id.to_owned(),
                    ),
                    segmented_control(
                        &p,
                        "showcase-segments",
                        &[("a", "A"), ("b", "B")],
                        &s.tab,
                        |s: &mut State, _: &mut Tx, id: &str| s.tab = id.to_owned(),
                    ),
                    field(
                        &p,
                        "Name",
                        Some("Helper text"),
                        None,
                        text_input_control(
                            &p,
                            "showcase-input",
                            &s.value,
                            |s: &mut State| &mut s.value,
                            "Placeholder",
                            false,
                            (),
                        ),
                    ),
                    switch_control(
                        &p,
                        "showcase-toggle",
                        s.on,
                        "Inline switch",
                        true,
                        |s: &mut State, _: &mut Tx| s.on = !s.on,
                    ),
                    copy_button(&p, "showcase-copy", "abc", "Copy", "Copied"),
                    skeleton(&p, 140.0, 12.0),
                ],
            ))
            .child(popover(
                &p,
                "showcase-popover",
                "showcase-refresh",
                false,
                |_: &mut State, _: &mut Tx| {},
                text("Hidden").font(crate::theme::body()).color(p.text),
            ))
            .child(modal(
                &p,
                "showcase-modal",
                false,
                "Hidden modal",
                "Close",
                |_: &mut State, _: &mut Tx| {},
                text("Hidden").font(crate::theme::body()).color(p.text),
                None,
            ))
    }

    let mut rt = Runtime::new(
        State {
            enabled: true,
            on: false,
            tab: "one".to_owned(),
            value: TextEdit::default(),
        },
        view,
        (760.0, 720.0),
        Env::new(false, 1.0),
    );
    rt.frame(0.0);
    let issues = rt.a11y_audit();
    assert!(issues.is_empty(), "unexpected a11y issues: {issues:#?}");
}

#[test]
fn every_icon_path_parses_and_renders() {
    const NAMES: &[&str] = &[
        "overview",
        "grid",
        "dashboard",
        "conversations",
        "chat",
        "message",
        "presets",
        "layers",
        "stack",
        "settings",
        "gear",
        "sliders",
        "logs",
        "file-text",
        "document",
        "search",
        "magnify",
        "plus",
        "add",
        "minus",
        "chevron",
        "chevron-down",
        "chevron-up",
        "chevron-right",
        "chevron-left",
        "close",
        "x",
        "check",
        "copy",
        "refresh",
        "reload",
        "trash",
        "delete",
        "alert",
        "warning",
        "info",
        "check-circle",
        "play",
        "stop",
        "power",
        "user",
        "key",
        "moon",
        "sun",
        "arrow-left",
        "arrow-right",
        "menu",
        "more",
        "eye",
        "eye-off",
        "download",
        "upload",
        "external",
        "external-link",
        "link",
        "filter",
        "send",
        "shield",
        "clock",
        "terminal",
        "activity",
        "lock",
        "edit",
        "pencil",
        "wifi",
        "database",
        "server",
        "zap",
        "brand-opencode",
        "brand-dsh",
        "brand-codex",
        "brand-claude",
        "brand-antigravity",
        "brand-custom",
        "dot",
        "unknown-icon-name",
    ];
    fn view(_: &(), _: &mut Cx<()>) -> El {
        let p = palette(true);
        col()
            .key("root")
            .size(640.0, 360.0)
            .gap(2.0)
            .flex_wrap()
            .children(
                NAMES
                    .iter()
                    .enumerate()
                    .map(|(i, name)| icon(&p, name).key(format!("i{i}"))),
            )
    }
    let mut rt = Runtime::new((), view, (640.0, 360.0), Env::new(true, 1.0));
    rt.frame(0.0);
    for (i, name) in NAMES.iter().enumerate() {
        let info = element_by_key(&rt, &format!("i{i}"));
        assert!(
            info.rect[2] > 0.0 && info.rect[3] > 0.0,
            "icon {} rendered",
            name
        );
    }
}
