//! Application chrome: top bar, error banner, account rail, content frame, batch dock and toasts.

use super::shell_batch::batch_dock;
use super::shell_rail::rail;
use crate::actions;
use crate::format;
use crate::i18n::Locale;
use crate::logic::engine_status::{self, EngineReadiness};
use crate::logic::shortcuts::{current_platform, format_shortcut_label};
use crate::state::{State, ToastActionKind, ToastTone as StateToastTone};
use crate::theme::{self, Palette, RADIUS_FULL};
use crate::ui::{self, ButtonSize, ButtonVariant};
use crate::views::connection::localize_human_error;
use rune::{col, el, row, spacer, text, Cursor, El, Tx};

pub(super) fn first_line(raw: &str) -> String {
    raw.lines().next().unwrap_or(raw).to_string()
}

pub(super) fn kbd_chip(p: &Palette, label: &str) -> El {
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
        let fallback = s
            .created_start_error
            .as_ref()
            .filter(|(id, _)| id == &account.id)
            .map(|(_, error)| error);
        let status = engine_status::derive_engine_status(
            account,
            s.harness_probes.get(&account.preset_id),
            fallback,
        );
        if engine_status::is_connected(&account.runtime.sync_state)
            && status.readiness != EngineReadiness::Verified
        {
            let unverified = status.readiness == EngineReadiness::Unverified;
            let (detail, tone, color) = if unverified {
                (
                    s.t("engineStatusUnverifiedTopbar"),
                    ui::BadgeTone::Warn,
                    p.warn,
                )
            } else {
                (
                    s.t("engineStatusNotReadyTopbar"),
                    ui::BadgeTone::Danger,
                    p.danger,
                )
            };
            let short = s.t(if unverified {
                "engineWarningUnverifiedShort"
            } else {
                "engineWarningNotReadyShort"
            });
            let accessible_label = format!("{short} — {detail}");
            let target = account.preset_id.clone();
            bar = bar.child(
                row()
                    .key("topbar-engine-warning")
                    .role("button")
                    .label(accessible_label)
                    .help(detail)
                    .focusable(true)
                    .focus_on_press()
                    .press_on_return()
                    .cursor(Cursor::Pointer)
                    .radius(RADIUS_FULL)
                    .padding(2.0)
                    .hover_fill(p.hover)
                    .press_fill(p.active)
                    .focus_ring(2.0, 1.0, p.focus)
                    .on_press(move |s: &mut State, _tx: &mut Tx| {
                        actions::open_harness_workbench(s, &target);
                    })
                    .child(
                        row()
                            .gap(4.0)
                            .center_y()
                            .child(ui::icon_colored("alert", 12.0, color).key("icon"))
                            .child(ui::badge(p, &short, tone).key("label")),
                    ),
            );
        }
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
    let mut key_error = false;
    let mut harness_error_profile: Option<String> = None;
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
            key_error = human.category == "auth";
            if human.category == "harness" || human.brand.is_some() {
                let target = if !account.preset_id.trim().is_empty() {
                    account.preset_id.clone()
                } else {
                    human.brand.clone().unwrap_or_default()
                };
                harness_error_profile = Some(target);
            }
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
            key_error = human.category == "auth";
            if human.category == "harness" || human.brand.is_some() {
                let target = if !account.preset_id.trim().is_empty() {
                    account.preset_id.clone()
                } else {
                    human.brand.clone().unwrap_or_default()
                };
                harness_error_profile = Some(target);
            }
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

    let mut banner = row()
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
        );
    // Retrying cannot fix a rejected key or local CLI issue, so lead with the direct fix.
    if let Some(profile_id) = harness_error_profile.clone() {
        banner = banner.child(ui::button(
            p,
            "error-banner-harness",
            &s.t("harnessOpenSettings"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| actions::open_harness_workbench(s, &profile_id),
        ));
    } else if key_error {
        banner = banner.child(ui::button(
            p,
            "error-banner-key",
            &s.t("errorFixKey"),
            ButtonVariant::Primary,
            ButtonSize::Sm,
            true,
            crate::views::account_detail::open_credentials,
        ));
    }
    banner = banner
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
        ));
    if harness_error_profile.is_none() {
        banner = banner.child(ui::button_children(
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
        ));
    }
    Some(banner)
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
