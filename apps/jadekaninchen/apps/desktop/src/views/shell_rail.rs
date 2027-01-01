//! Side navigation rail and account selector list for the application shell.

use super::shell::kbd_chip;
use crate::actions;
use crate::state::{State, ViewKey};
use crate::theme::{self, Palette, RADIUS_MD};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Current, Cursor, El, TextStyle, Tx};

pub(super) fn slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.') {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    if out.is_empty() {
        out.push_str("item");
    }
    out
}

// Immediate-mode view helper passes each primitive directly; a parameter struct would churn every call site.
#[allow(clippy::too_many_arguments)]
fn rail_item(
    p: &Palette,
    key: String,
    icon_name: &str,
    label: String,
    shortcut: Option<&str>,
    active: bool,
    collapsed: bool,
    on_press: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    let icon_color = if active { p.accent } else { p.text_secondary };
    let item = if collapsed {
        row()
            .key(key.clone())
            .role("button")
            .label(label.clone())
            .help(label)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .size(36.0, 36.0)
            .center()
            .radius(RADIUS_MD)
            .fill(if active {
                p.accent_soft
            } else {
                Color::TRANSPARENT
            })
            .hover_fill(p.hover)
            .press_fill(p.active)
            .focus_ring(2.0, 2.0, p.focus)
            .on_press(on_press)
            .child(ui::icon_colored(icon_name, 16.0, icon_color).key("icon"))
    } else {
        let font = if active {
            TextStyle::new(13.0, 600.0).lh(18.0)
        } else {
            theme::label()
        };
        let mut item = row()
            .key(key.clone())
            .role("button")
            .label(label.clone())
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .w_full()
            .h(34.0)
            .px(8.0)
            .gap(8.0)
            .center_y()
            .radius(RADIUS_MD)
            .fill(if active {
                p.accent_soft
            } else {
                Color::TRANSPARENT
            })
            .hover_fill(if active { p.accent_soft } else { p.hover })
            .press_fill(p.active)
            .focus_ring(2.0, 2.0, p.focus)
            .on_press(on_press)
            .child(ui::icon_colored(icon_name, 16.0, icon_color).key("icon"))
            .child(
                text(label.clone())
                    .key("label")
                    .font(font)
                    .color(if active { p.accent_text } else { p.text })
                    .grow(1.0)
                    .shrink()
                    .truncate()
                    .a11y_hidden(),
            );
        if let Some(shortcut) = shortcut {
            item = item.child(kbd_chip(p, shortcut).key("shortcut"));
        }
        item
    };
    let item = if active {
        item.current(Current::True)
    } else {
        item
    };
    if collapsed {
        row()
            .key(format!("{key}-wrap"))
            .w_full()
            .justify_center()
            .child(item)
    } else {
        item
    }
}

pub(super) fn rail(p: &Palette, s: &State, logs_shortcut: &str) -> El {
    let collapsed = s.rail_collapsed;
    let mut accounts_section = col().key("rail-accounts").w_full().px(8.0).gap(2.0);
    if !collapsed {
        accounts_section = accounts_section.child(
            text(s.t("railAccounts"))
                .key("rail-accounts-label")
                .font(theme::caption())
                .color(p.text_tertiary)
                .px(8.0)
                .py(4.0),
        );
    }
    if s.status.is_none() {
        let width = if collapsed { 36.0 } else { 200.0 };
        let mut skeleton_col = col()
            .key("rail-skeleton")
            .role("status")
            .label(s.t("loadingWorkspace"))
            .w_full()
            .gap(6.0)
            .py(4.0)
            .items_center();
        for index in 0..3 {
            skeleton_col =
                skeleton_col.child(ui::skeleton(p, width, 32.0).key(format!("sk-{index}")));
        }
        accounts_section = accounts_section.child(skeleton_col);
    } else if s.accounts().is_empty() {
        if collapsed {
            accounts_section = accounts_section.child(
                row()
                    .key("rail-empty")
                    .w_full()
                    .justify_center()
                    .py(6.0)
                    .child(ui::icon_colored("user", 16.0, p.text_tertiary).key("rail-empty-icon")),
            );
        } else {
            accounts_section = accounts_section.child(
                text(s.t("noAccounts"))
                    .key("rail-empty")
                    .font(theme::small())
                    .color(p.text_tertiary)
                    .px(8.0)
                    .py(4.0)
                    .wrap(),
            );
        }
    } else {
        for account in s.accounts() {
            let id_slug = slug(&account.id);
            let current = s
                .current_account()
                .map(|active| active.id == account.id)
                .unwrap_or(false);
            let checked = s.checked_accounts.contains(&account.id);
            let dot_color = p.state_colors(&account.runtime.sync_state).fg;
            if collapsed {
                let initial = account
                    .label
                    .chars()
                    .next()
                    .map(|ch| ch.to_uppercase().to_string())
                    .unwrap_or_else(|| "?".to_string());
                let target = account.id.clone();
                let mut button = row()
                    .key(format!("rail-account-{id_slug}"))
                    .role("button")
                    .label(account.label.clone())
                    .help(account.label.clone())
                    .focusable(true)
                    .focus_on_press()
                    .press_on_return()
                    .cursor(Cursor::Pointer)
                    .size(36.0, 36.0)
                    .center()
                    .radius(RADIUS_MD)
                    .fill(if current {
                        p.accent_soft
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover_fill(p.hover)
                    .press_fill(p.active)
                    .focus_ring(2.0, 2.0, p.focus)
                    .on_press(move |s: &mut State, _tx: &mut Tx| {
                        actions::request_account_detail(s, &target)
                    })
                    .child(
                        text(initial)
                            .key("initial")
                            .font(theme::label())
                            .color(if current { p.accent_text } else { dot_color })
                            .a11y_hidden(),
                    );
                if current {
                    button = button.current(Current::True);
                }
                accounts_section = accounts_section.child(
                    row()
                        .key(format!("rail-account-wrap-{id_slug}"))
                        .w_full()
                        .justify_center()
                        .child(button),
                );
            } else {
                let check_id = account.id.clone();
                let check_label = s.tf("batchSelectAccount", &[("label", &account.label)]);
                let mut box_el = el()
                    .key("box")
                    .size(16.0, 16.0)
                    .center()
                    .radius(4.0)
                    .fill(if checked { p.accent } else { p.control })
                    .border(1.0, if checked { p.accent } else { p.border_strong })
                    .a11y_hidden();
                if checked {
                    box_el =
                        box_el.child(ui::icon_colored("check", 11.0, p.text_inverse).key("mark"));
                }
                let mut check = row()
                    .key(format!("rail-check-{id_slug}"))
                    .role("checkbox")
                    .label(check_label)
                    .checked(checked)
                    .focusable(!s.batch_running)
                    .disabled(s.batch_running)
                    .focus_on_press()
                    .press_on_return()
                    .size(24.0, 32.0)
                    .center()
                    .radius(4.0)
                    .fill(Color::TRANSPARENT)
                    .hover_fill(p.hover)
                    .press_fill(p.active)
                    .focus_ring(2.0, 2.0, p.focus)
                    .child(box_el);
                if s.batch_running {
                    check = check.dim(0.55);
                } else {
                    check = check.cursor(Cursor::Pointer).on_press(
                        move |s: &mut State, _tx: &mut Tx| {
                            if !s.batch_running {
                                actions::toggle_checked_account(s, &check_id);
                            }
                        },
                    );
                }
                let select_id = account.id.clone();
                let mut account_button = row()
                    .key(format!("rail-account-{id_slug}"))
                    .role("button")
                    .label(account.label.clone())
                    .focusable(true)
                    .focus_on_press()
                    .press_on_return()
                    .cursor(Cursor::Pointer)
                    .grow(1.0)
                    .min_w(0.0)
                    .h(32.0)
                    .px(6.0)
                    .gap(8.0)
                    .center_y()
                    .radius(RADIUS_MD)
                    .fill(if current {
                        p.accent_soft
                    } else {
                        Color::TRANSPARENT
                    })
                    .hover_fill(if current { p.accent_soft } else { p.hover })
                    .press_fill(p.active)
                    .focus_ring(2.0, 2.0, p.focus)
                    .on_press(move |s: &mut State, _tx: &mut Tx| {
                        actions::request_account_detail(s, &select_id)
                    })
                    .child(
                        el().key("dot")
                            .size(8.0, 8.0)
                            .radius(4.0)
                            .fill(dot_color)
                            .a11y_hidden(),
                    )
                    .child(
                        text(account.label.clone())
                            .key("label")
                            .font(theme::label())
                            .color(if current { p.accent_text } else { p.text })
                            .grow(1.0)
                            .shrink()
                            .truncate()
                            .a11y_hidden(),
                    );
                if current {
                    account_button = account_button.current(Current::True);
                }
                accounts_section = accounts_section.child(
                    row()
                        .key(format!("rail-account-row-{id_slug}"))
                        .w_full()
                        .gap(2.0)
                        .center_y()
                        .child(check)
                        .child(account_button),
                );
            }
        }
    }

    let add_account = if collapsed {
        row()
            .key("rail-add-wrap")
            .w_full()
            .px(8.0)
            .justify_center()
            .child(ui::icon_button(
                p,
                "rail-add-account",
                "plus",
                &s.t("railAddAccount"),
                true,
                |s: &mut State, _tx: &mut Tx| actions::request_add_account(s),
            ))
    } else {
        row()
            .key("rail-add-wrap")
            .w_full()
            .px(8.0)
            .child(ui::button_with_icon(
                p,
                "rail-add-account",
                "plus",
                &s.t("railAddAccount"),
                ButtonVariant::Ghost,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::request_add_account(s),
            ))
    };

    let mut nav = col()
        .key("rail-nav")
        .role("navigation")
        .label(s.t("railViews"))
        .w_full()
        .px(8.0)
        .gap(2.0);
    let calls = s.calls.program.map(|_| ViewKey::Calls);
    let views = ViewKey::ALL
        .into_iter()
        .flat_map(|view| [Some(view), calls.filter(|_| view == ViewKey::Persona)])
        .flatten();
    for view in views {
        let active = s.view == view;
        nav = nav.child(rail_item(
            p,
            format!("nav-{}", view.as_str()),
            view.as_str(),
            s.t(view.label_key()),
            None,
            active,
            collapsed,
            move |s: &mut State, _tx: &mut Tx| actions::request_view(s, view),
        ));
    }
    nav = nav.child(rail_item(
        p,
        "nav-logs".to_string(),
        "logs",
        s.t("navLogs"),
        Some(logs_shortcut),
        s.logs_form.open,
        collapsed,
        |s: &mut State, _tx: &mut Tx| actions::toggle_logs_drawer(s),
    ));

    let toggle_label = s.t(if collapsed {
        "railExpand"
    } else {
        "railCollapse"
    });
    let toggle = rail_item(
        p,
        "rail-toggle".to_string(),
        if collapsed {
            "chevron-right"
        } else {
            "chevron-left"
        },
        toggle_label,
        None,
        false,
        collapsed,
        |s: &mut State, _tx: &mut Tx| actions::toggle_rail(s),
    )
    .expanded(!collapsed);

    col()
        .key("rail")
        .role("complementary")
        .label(s.t("railAccounts"))
        .w(if collapsed { 56.0 } else { 232.0 })
        .h_full()
        .shrink()
        .fill(p.rail)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border)
        .py(12.0)
        .gap(6.0)
        .child(accounts_section)
        .child(add_account)
        .child(
            row().key("rail-divider-wrap").w_full().px(12.0).child(
                el().key("rail-divider")
                    .w_full()
                    .h(1.0)
                    .fill(p.border)
                    .a11y_hidden(),
            ),
        )
        .child(nav)
        .child(el().key("rail-spacer").grow(1.0))
        .child(
            col()
                .key("rail-footer")
                .w_full()
                .px(8.0)
                .gap(4.0)
                .child(toggle),
        )
}
