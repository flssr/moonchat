//! Application chrome: top bar, error banner, account rail, content frame, batch dock and toasts.

use crate::actions;
use crate::format;
use crate::i18n::Locale;
use crate::logic::shortcuts::{current_platform, format_shortcut_label};
use crate::state::{State, ToastActionKind, ToastTone as StateToastTone, ViewKey};
use crate::theme::{self, Palette, RADIUS_FULL, RADIUS_MD};
use crate::ui::{self, ButtonSize, ButtonVariant};
use crate::views::connection::localize_human_error;
use rune::{col, el, row, spacer, text, Color, Current, Cursor, El, TextStyle, Tx};

fn slug(raw: &str) -> String {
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

fn first_line(raw: &str) -> String {
    raw.lines().next().unwrap_or(raw).to_string()
}

fn kbd_chip(p: &Palette, label: &str) -> El {
    row()
        .key("kbd")
        .h(18.0)
        .px(5.0)
        .center()
        .radius(4.0)
        .fill(p.subtle)
        .border(1.0, p.border)
        .a11y_hidden()
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .a11y_hidden(),
        )
}

fn topbar(s: &State, p: &Palette, command_shortcut: &str, overlays: &mut Vec<El>) -> El {
    let brand = row()
        .key("brand")
        .gap(8.0)
        .center_y()
        .shrink()
        .child(
            el().key("brand-mark")
                .size(26.0, 26.0)
                .center()
                .radius(7.0)
                .fill(p.accent)
                .child(ui::icon_colored("conversations", 15.0, p.text_inverse).key("brand-icon")),
        )
        .child(
            text(s.t("title"))
                .key("brand-title")
                .font(theme::heading())
                .color(p.text),
        );

    let account_options: Vec<(String, String)> = s
        .accounts()
        .iter()
        .map(|account| (account.id.clone(), account.label.clone()))
        .collect();
    let account_label = s
        .current_account()
        .map(|account| account.label.clone())
        .unwrap_or_else(|| s.t("selectAccount"));
    let account_select = ui::select_field(
        p,
        "account-select",
        &account_label,
        s.account_select_open,
        &account_options,
        |s: &mut State, _tx: &mut Tx| {
            if !s.accounts().is_empty() {
                s.account_select_open = !s.account_select_open;
            }
        },
        |s: &mut State, _tx: &mut Tx, id: &str| {
            s.account_select_open = false;
            actions::request_select_account(s, id);
        },
        |s: &mut State, _tx: &mut Tx| {
            s.account_select_open = false;
        },
        overlays,
    )
    .label(format!("{}: {account_label}", s.t("accountPicker")));

    let mut bar = row()
        .key("topbar")
        .w_full()
        .h(48.0)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .fill(p.surface)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(brand)
        .child(
            el().key("account-select-wrap")
                .w(190.0)
                .shrink()
                .child(account_select),
        );

    if let Some(account) = s.current_account() {
        let badge = ui::state_badge(p, &account.runtime.sync_state).key("topbar-state-badge");
        bar = bar.child(
            row()
                .key("topbar-connection")
                .role("button")
                .label(s.t("connectionDetails"))
                .help(s.t("connectionDetails"))
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .radius(RADIUS_FULL)
                .padding(2.0)
                .hover_fill(p.hover)
                .press_fill(p.active)
                .focus_ring(2.0, 1.0, p.focus)
                .on_press(|s: &mut State, _tx: &mut Tx| actions::open_connection_drawer(s))
                .child(badge),
        );
    }

    let updated = match s.last_updated_at {
        Some(ts) => s.tf("updatedAt", &[("time", &format::format_clock_time(ts))]),
        None => s.t("updatedNever"),
    };
    bar = bar
        .child(
            text(updated)
                .key("topbar-updated")
                .font(theme::small())
                .color(p.text_secondary)
                .shrink(),
        )
        .child(spacer());

    let command_label = s.t("commandOpen");
    let command_children = vec![
        ui::icon_colored("search", 14.0, p.text_secondary).key("icon"),
        text(command_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
        kbd_chip(p, command_shortcut),
    ];
    bar = bar.child(ui::button_children(
        p,
        "topbar-command",
        &format!("{command_label} ({command_shortcut})"),
        command_children,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        |s: &mut State, _tx: &mut Tx| actions::toggle_command_palette(s),
    ));

    let refresh_label = s.t("refresh");
    let refresh_children = if s.refreshing {
        vec![
            ui::spinner(p, 14.0).key("spinner"),
            text(refresh_label.clone())
                .key("label")
                .font(theme::label())
                .color(p.text)
                .a11y_hidden(),
        ]
    } else {
        vec![
            ui::icon_colored("refresh", 14.0, p.text_secondary).key("icon"),
            text(refresh_label.clone())
                .key("label")
                .font(theme::label())
                .color(p.text)
                .a11y_hidden(),
        ]
    };
    bar = bar.child(ui::button_children(
        p,
        "topbar-refresh",
        &refresh_label,
        refresh_children,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        !s.refreshing,
        |s: &mut State, _tx: &mut Tx| actions::refresh_all(s),
    ));

    let locale_options: Vec<(String, String)> = Locale::ALL
        .iter()
        .map(|locale| (locale.code().to_string(), locale.label().to_string()))
        .collect();
    let locale_select = ui::select_field(
        p,
        "locale-select",
        s.locale.label(),
        s.locale_open,
        &locale_options,
        |s: &mut State, _tx: &mut Tx| {
            s.locale_open = !s.locale_open;
        },
        |s: &mut State, _tx: &mut Tx, code: &str| {
            s.locale_open = false;
            if let Some(locale) = Locale::from_code(code) {
                actions::select_locale(s, locale);
            }
        },
        |s: &mut State, _tx: &mut Tx| {
            s.locale_open = false;
        },
        overlays,
    )
    .label(format!("{}: {}", s.t("languagePicker"), s.locale.label()));
    bar.child(
        el().key("locale-select-wrap")
            .w(108.0)
            .shrink()
            .child(locale_select),
    )
}

fn error_banner(s: &State, p: &Palette) -> Option<El> {
    let (title, detail, global, account_id) = if let Some(global) = s
        .api_error
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        (
            s.tf("daemonUnreachable", &[("message", &first_line(global))]),
            global.to_string(),
            true,
            String::new(),
        )
    } else {
        let account = s.current_account()?;
        let runtime = &account.runtime;
        if let Some(human) = &runtime.human_error {
            let localized = localize_human_error(s, human);
            let detail = if !localized.raw.trim().is_empty() {
                localized.raw.clone()
            } else {
                runtime.last_error.clone().unwrap_or_default()
            };
            (localized.title, detail, false, account.id.clone())
        } else if let Some((_, human)) = s
            .created_start_error
            .as_ref()
            .filter(|(id, _)| id.as_str() == account.id.as_str())
        {
            let localized = localize_human_error(s, human);
            let detail = if !localized.raw.trim().is_empty() {
                localized.raw.clone()
            } else {
                runtime.last_error.clone().unwrap_or_default()
            };
            (localized.title, detail, false, account.id.clone())
        } else {
            let last = runtime
                .last_error
                .as_deref()
                .filter(|text| !text.trim().is_empty())?;
            (
                first_line(last),
                last.to_string(),
                false,
                account.id.clone(),
            )
        }
    };

    let busy = s.retry_busy || s.connection_busy == "restart";
    let retry_label = s.t("errorRetry");
    let mut retry_children = Vec::new();
    if busy {
        retry_children.push(ui::spinner(p, 13.0).key("spinner"));
    } else {
        retry_children.push(ui::icon_colored("refresh", 13.0, p.text).key("icon"));
    }
    retry_children.push(
        text(retry_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
    );

    Some(
        row()
            .key("error-banner")
            .role("alert")
            .w_full()
            .h(36.0)
            .px(12.0)
            .gap(8.0)
            .center_y()
            .fill(p.danger_soft)
            .border_sides([0.0, 0.0, 1.0, 0.0], p.danger_border)
            .child(
                el().key("error-banner-dot")
                    .size(6.0, 6.0)
                    .radius(3.0)
                    .fill(p.danger)
                    .a11y_hidden(),
            )
            .child(
                text(title)
                    .key("error-banner-title")
                    .font(theme::label())
                    .color(p.danger)
                    .grow(1.0)
                    .shrink()
                    .truncate()
                    .help(detail),
            )
            .child(ui::button(
                p,
                "error-banner-details",
                &s.t("errorDetails"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::open_connection_drawer(s),
            ))
            .child(ui::button(
                p,
                "error-banner-logs",
                &s.t("errorLogs"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
            ))
            .child(ui::button_children(
                p,
                "error-banner-retry",
                &retry_label,
                retry_children,
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !busy,
                move |s: &mut State, _tx: &mut Tx| {
                    if global || account_id.is_empty() {
                        actions::refresh_all(s);
                    } else {
                        actions::start_connection_action(s, &account_id, "restart");
                    }
                },
            )),
    )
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

fn rail(p: &Palette, s: &State, logs_shortcut: &str) -> El {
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
                        actions::request_select_account(s, &target)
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
                        actions::request_select_account(s, &select_id)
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
    for view in ViewKey::ALL {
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

fn batch_dock(s: &State, p: &Palette) -> Option<El> {
    let count = s.checked_accounts.len();
    if count == 0 {
        return None;
    }
    let mut dock = col().key("batch-dock").w_full().shrink().gap(0.0);
    if let Some(progress) = &s.batch_progress {
        if !progress.failures.is_empty() {
            let title = s.tf(
                "batchFailuresTitle",
                &[("count", &progress.failures.len().to_string())],
            );
            let mut header = row()
                .key("batch-failures-head")
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text(title.clone())
                        .key("batch-failures-title")
                        .font(theme::subheading())
                        .color(p.danger)
                        .grow(1.0)
                        .shrink(),
                );
            if !s.batch_running {
                header = header
                    .child(ui::button(
                        p,
                        "batch-failures-logs",
                        &s.t("errorLogs"),
                        ButtonVariant::Secondary,
                        ButtonSize::Sm,
                        true,
                        |s: &mut State, _tx: &mut Tx| actions::open_logs_for_all_errors(s),
                    ))
                    .child(ui::button(
                        p,
                        "batch-failures-dismiss",
                        &s.t("batchCloseFailures"),
                        ButtonVariant::Secondary,
                        ButtonSize::Sm,
                        true,
                        |s: &mut State, _tx: &mut Tx| {
                            s.batch_progress = None;
                        },
                    ));
            }
            let mut list = col()
                .key("batch-failure-list")
                .w_full()
                .max_h(120.0)
                .min_h(0.0)
                .scroll(rune::ScrollSpec::default())
                .gap(4.0);
            for (id, label, error) in &progress.failures {
                let first = first_line(error);
                let mut item = col()
                    .key(format!("batch-failure-{}", slug(id)))
                    .w_full()
                    .gap(2.0)
                    .child(
                        row()
                            .key("summary")
                            .w_full()
                            .gap(8.0)
                            .items_start()
                            .child(
                                text(label.clone())
                                    .key("label")
                                    .font(theme::label())
                                    .color(p.text)
                                    .shrink(),
                            )
                            .child(
                                text(first.clone())
                                    .key("error")
                                    .font(theme::small())
                                    .color(p.danger)
                                    .grow(1.0)
                                    .shrink()
                                    .wrap(),
                            ),
                    );
                if error.trim() != first.trim() {
                    item = item.child(
                        text(error.clone())
                            .key("raw")
                            .font(theme::mono_small())
                            .color(p.text_secondary)
                            .wrap_anywhere(),
                    );
                }
                list = list.child(item);
            }
            dock = dock.child(
                col()
                    .key("batch-failures")
                    .role("alert")
                    .label(title)
                    .w_full()
                    .px(16.0)
                    .py(10.0)
                    .gap(6.0)
                    .fill(p.danger_soft)
                    .border_sides([1.0, 0.0, 0.0, 0.0], p.danger_border)
                    .child(header)
                    .child(list),
            );
        }
    }

    let mut bar = row()
        .key("batch-bar")
        .role("region")
        .label(s.t("batchBarLabel"))
        .w_full()
        .h(52.0)
        .px(16.0)
        .gap(10.0)
        .center_y()
        .fill(p.surface)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
        .child(
            text(s.tf("batchSelected", &[("count", &count.to_string())]))
                .key("batch-count")
                .font(theme::label())
                .color(p.text)
                .shrink(),
        );
    if let Some(progress) = &s.batch_progress {
        let label = if s.batch_running {
            let key = if progress.action == "start" {
                "batchStarting"
            } else {
                "batchStopping"
            };
            s.tf(
                key,
                &[
                    ("done", &progress.done.to_string()),
                    ("total", &progress.total.to_string()),
                ],
            )
        } else {
            s.tf(
                "batchDone",
                &[
                    ("done", &progress.done.to_string()),
                    ("total", &progress.total.to_string()),
                ],
            )
        };
        let mut progress_row = row().key("batch-progress").gap(6.0).center_y();
        if s.batch_running {
            progress_row = progress_row.child(ui::spinner(p, 13.0).key("spinner"));
        }
        progress_row = progress_row.child(
            text(label)
                .key("label")
                .font(theme::small())
                .color(p.text_secondary),
        );
        bar = bar.child(progress_row);
    }
    bar = bar
        .child(spacer())
        .child(ui::button(
            p,
            "batch-start",
            &s.tf("batchStart", &[("count", &count.to_string())]),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !s.batch_running && count > 0,
            |s: &mut State, _tx: &mut Tx| actions::run_batch_action(s, "start"),
        ))
        .child(ui::button(
            p,
            "batch-stop",
            &s.tf("batchStop", &[("count", &count.to_string())]),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !s.batch_running && count > 0,
            |s: &mut State, _tx: &mut Tx| actions::run_batch_action(s, "stop"),
        ))
        .child(ui::button(
            p,
            "batch-cancel",
            &s.t("batchCancel"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !s.batch_running,
            |s: &mut State, _tx: &mut Tx| actions::clear_checked_accounts(s),
        ));
    dock = dock.child(bar);
    Some(dock)
}

fn toast_action_code(kind: ToastActionKind) -> &'static str {
    match kind {
        ToastActionKind::OpenLogsForError => "open-logs-for-error",
        ToastActionKind::RestartCurrentAccount => "restart-current-account",
        ToastActionKind::Refresh => "refresh",
        ToastActionKind::None => "none",
    }
}

fn toast_action_from_code(code: &str) -> ToastActionKind {
    match code {
        "open-logs-for-error" => ToastActionKind::OpenLogsForError,
        "restart-current-account" => ToastActionKind::RestartCurrentAccount,
        "refresh" => ToastActionKind::Refresh,
        _ => ToastActionKind::None,
    }
}

fn toast_items(s: &State) -> Vec<ui::ToastItem> {
    s.toasts
        .iter()
        .map(|toast| {
            let tone = match toast.tone {
                StateToastTone::Info => ui::ToastTone::Info,
                StateToastTone::Error => ui::ToastTone::Error,
            };
            let mut item = ui::ToastItem::new(toast.id.to_string(), toast.message.clone(), tone);
            if let Some(action) = &toast.action {
                let code = toast_action_code(action.kind);
                let action_code = match action.account_id.as_deref() {
                    Some(id) if !id.trim().is_empty() => format!("{code}|{id}"),
                    _ => code.to_string(),
                };
                item = item.with_action(action_code, action.label.clone());
            }
            item
        })
        .collect()
}

pub fn app_shell(s: &State, p: &Palette, content: El, overlays: Vec<El>) -> El {
    let mut overlays = overlays;
    let platform = current_platform();
    let command_shortcut = format_shortcut_label("k", platform);
    let logs_shortcut = format_shortcut_label("j", platform);

    let topbar_el = topbar(s, p, &command_shortcut, &mut overlays);
    let mut main_col = col()
        .key("shell-main")
        .grow(1.0)
        .min_h(0.0)
        .min_w(0.0)
        .child(
            col()
                .key("main")
                .grow(1.0)
                .min_h(0.0)
                .min_w(0.0)
                .child(content),
        );
    if let Some(dock) = batch_dock(s, p) {
        main_col = main_col.child(dock);
    }
    let body = row()
        .key("shell-body")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .fill(p.bg)
        .child(rail(p, s, &logs_shortcut))
        .child(main_col);

    let toasts = toast_items(s);
    let toast_host = ui::toast_host_with_actions(
        p,
        &toasts,
        |s: &mut State, _tx: &mut Tx, id: &str| {
            if let Ok(id) = id.parse::<u64>() {
                s.dismiss_toast(id);
            }
        },
        |s: &mut State, tx: &mut Tx, toast_id: &str, action_id: &str| {
            if let Ok(id) = toast_id.parse::<u64>() {
                s.dismiss_toast(id);
            }
            let (code, target) = match action_id.split_once('|') {
                Some((code, target)) => (code, Some(target)),
                None => (action_id, None),
            };
            actions::handle_toast_action(s, tx, toast_action_from_code(code), target);
        },
    );

    let mut root = col()
        .key("app-root")
        .w_full()
        .h_full()
        .fill(p.bg)
        .child(topbar_el);
    if let Some(banner) = error_banner(s, p) {
        root = root.child(banner);
    }
    root = root.child(body).children(overlays).child(toast_host);
    root
}

#[cfg(test)]
#[path = "v1_tests.rs"]
mod tests;
