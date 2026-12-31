//! Non-modal bottom logs panel with live level/account/keyword filtering.

use crate::actions;
use crate::format::format_log_time;
use crate::forms::LogLevel;
use crate::logic::log_filter::{self, LogFilter, LogLevelFilter, LOG_FILTER_LEVELS, LOG_PAGE_SIZE};
use crate::state::{State, ToastTone};
use crate::theme::{self, Palette, RADIUS_MD, RADIUS_SM};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{
    col, el, row, text, Align, Color, Cursor, El, HasPopup, Key, KeyEvent, Mods, ScrollSpec,
    TextStyle, Tx,
};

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

fn to_filter(level: LogLevel) -> LogLevelFilter {
    match level {
        LogLevel::All => LogLevelFilter::All,
        LogLevel::Error => LogLevelFilter::Error,
        LogLevel::Warn => LogLevelFilter::Warn,
        LogLevel::Info => LogLevelFilter::Info,
        LogLevel::Debug => LogLevelFilter::Debug,
    }
}

fn from_filter(filter: LogLevelFilter) -> LogLevel {
    match filter {
        LogLevelFilter::All => LogLevel::All,
        LogLevelFilter::Error => LogLevel::Error,
        LogLevelFilter::Warn => LogLevel::Warn,
        LogLevelFilter::Info => LogLevel::Info,
        LogLevelFilter::Debug => LogLevel::Debug,
    }
}

fn count_for(counts: &log_filter::LogLevelCounts, filter: LogLevelFilter) -> usize {
    match filter {
        LogLevelFilter::All => counts.all,
        LogLevelFilter::Error => counts.error,
        LogLevelFilter::Warn => counts.warn,
        LogLevelFilter::Info => counts.info,
        LogLevelFilter::Debug => counts.debug,
    }
}

fn level_color(p: &Palette, level: &str) -> Color {
    match level {
        "error" => p.danger,
        "warn" => p.warn,
        "info" => p.accent,
        "debug" => p.text_tertiary,
        _ => p.text_secondary,
    }
}

fn level_segments(s: &State, p: &Palette, counts: &log_filter::LogLevelCounts) -> El {
    let mut segments = row()
        .key("logs-level")
        .role("radiogroup")
        .label(s.t("logLevelFilter"))
        .shrink()
        .gap(2.0)
        .padding(3.0)
        .radius(RADIUS_MD)
        .fill(p.subtle);
    for filter_level in LOG_FILTER_LEVELS {
        let level = from_filter(filter_level);
        let active = s.logs_form.level == level;
        let count = count_for(counts, filter_level);
        let disabled = filter_level != LogLevelFilter::All && count == 0;
        let label = s.t(level.label_key());
        let font = if active {
            TextStyle::new(13.0, 600.0).lh(18.0)
        } else {
            theme::label()
        };
        let mut seg = row()
            .key(format!("logs-level-{}", level.as_str()))
            .role("radio")
            .label(format!("{label} ({count})"))
            .checked(active)
            .focusable(!disabled)
            .disabled(disabled)
            .focus_on_press()
            .press_on_return()
            .h(26.0)
            .px(8.0)
            .gap(4.0)
            .center_y()
            .radius(RADIUS_SM)
            .fill(if active {
                p.surface
            } else {
                Color::TRANSPARENT
            })
            .hover_fill(if active { p.surface } else { p.hover })
            .press_fill(p.active)
            .focus_ring(2.0, 1.0, p.focus)
            .child(
                text(label)
                    .key("label")
                    .font(font)
                    .color(if active { p.text } else { p.text_secondary })
                    .a11y_hidden(),
            )
            .child(
                text(count.to_string())
                    .key("count")
                    .font(theme::mono_small())
                    .color(if disabled {
                        p.text_tertiary
                    } else {
                        p.text_secondary
                    })
                    .a11y_hidden(),
            );
        if active {
            seg = seg.border(1.0, p.border).shadow(1.0, 2.0, p.shadow);
        }
        if disabled {
            seg = seg.dim(0.55);
        } else {
            seg = seg
                .cursor(Cursor::Pointer)
                .on_press(move |s: &mut State, _tx: &mut Tx| {
                    s.logs_form.level = level;
                    s.logs_form.limit = 80;
                });
        }
        segments = segments.child(seg);
    }
    segments
}

fn account_select(s: &State, p: &Palette) -> El {
    let account_filter = s.logs_form.account_filter.clone();
    let current_label = if account_filter.is_empty() {
        s.t("logAllAccounts")
    } else {
        s.accounts()
            .iter()
            .find(|account| account.id == account_filter)
            .map(|account| account.label.clone())
            .unwrap_or_else(|| account_filter.clone())
    };
    let open = s.logs_account_select_open;
    let trigger = row()
        .key("logs-account")
        .role("combobox")
        .label(s.t("logAccountFilter"))
        .a11y_value(current_label.clone())
        .expanded(open)
        .has_popup(HasPopup::Listbox)
        .controls("logs-account-listbox")
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(30.0)
        .px(8.0)
        .gap(6.0)
        .center_y()
        .justify_between()
        .radius(RADIUS_MD)
        .fill(p.control)
        .border(1.0, if open { p.focus } else { p.border_strong })
        .hover_border(p.text_tertiary)
        .focus_ring(2.0, 1.0, p.focus.alpha(0.30))
        .on_press(|s: &mut State, _tx: &mut Tx| {
            s.logs_account_select_open = !s.logs_account_select_open;
        })
        .on_key(|s: &mut State, ev: &KeyEvent, _tx: &mut Tx| -> bool {
            if ev.mods != Mods::default() {
                return false;
            }
            match &ev.key {
                Key::Enter | Key::Down | Key::Up => {
                    s.logs_account_select_open = !s.logs_account_select_open;
                    true
                }
                Key::Text(chunk) if chunk == " " => {
                    s.logs_account_select_open = !s.logs_account_select_open;
                    true
                }
                Key::Escape if s.logs_account_select_open => {
                    s.logs_account_select_open = false;
                    true
                }
                _ => false,
            }
        })
        .child(
            text(current_label)
                .key("label")
                .font(theme::label())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            ui::icon_colored(
                if open { "chevron-up" } else { "chevron-down" },
                14.0,
                p.text_tertiary,
            )
            .key("chevron"),
        );
    let mut wrapper = el()
        .key("logs-account-wrap")
        .w(160.0)
        .shrink()
        .child(trigger);
    if open {
        let mut options: Vec<(String, String)> = vec![(String::new(), s.t("logAllAccounts"))];
        for account in s.accounts() {
            options.push((account.id.clone(), account.label.clone()));
        }
        let list_height = (options.len() as f32 * 32.0 + 8.0).min(220.0);
        let mut list = col()
            .key("logs-account-listbox")
            .role("listbox")
            .label(s.t("logAccountFilter"))
            .absolute(0.0, -(list_height + 6.0))
            .w(220.0)
            .h(list_height)
            .padding(4.0)
            .gap(2.0)
            .radius(RADIUS_MD)
            .fill(p.elevated)
            .border(1.0, p.border_strong)
            .shadow(6.0, 20.0, p.shadow_strong)
            .scroll(ScrollSpec::default())
            .raise();
        for (id, label) in options {
            let selected = id == account_filter;
            let id_owned = id.clone();
            let option_key = format!(
                "logs-account-option-{}",
                if id.is_empty() {
                    "all".to_string()
                } else {
                    slug(&id)
                }
            );
            let mut opt = row()
                .key(option_key)
                .role("option")
                .label(label.clone())
                .checked(selected)
                .focus_selected(selected)
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .w_full()
                .h(32.0)
                .px(8.0)
                .gap(6.0)
                .center_y()
                .radius(RADIUS_SM)
                .fill(if selected {
                    p.accent_soft
                } else {
                    Color::TRANSPARENT
                })
                .hover_fill(p.hover)
                .press_fill(p.active)
                .focus_ring(2.0, -2.0, p.focus)
                .on_press(move |s: &mut State, _tx: &mut Tx| {
                    let next = id_owned.clone();
                    s.logs_form.account_filter = next.clone();
                    s.logs_form.limit = 80;
                    s.logs_account_select_open = false;
                    s.poll_shared.set_logs(true, &next);
                    actions::refresh_logs_now(s);
                })
                .child(
                    text(label)
                        .key("label")
                        .font(theme::label())
                        .color(if selected { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .truncate()
                        .a11y_hidden(),
                );
            if selected {
                opt = opt.child(ui::icon_colored("check", 14.0, p.accent).key("check"));
            }
            list = list.child(opt);
        }
        wrapper = wrapper.child(list);
    }
    wrapper
}

fn log_row(s: &State, p: &Palette, item: &log_filter::KeyedLogEntry) -> El {
    let item_slug = slug(&item.key);
    let entry = &item.entry;
    let line = log_filter::format_log_line(entry);
    let expanded = s.logs_form.expanded.contains(&item.key);
    let toggle_key = item.key.clone();
    let scope_text = match entry.account_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => format!("{}:{id}", entry.scope),
        None => entry.scope.clone(),
    };
    let level_text = entry.level.to_uppercase();
    let color = level_color(p, entry.level.as_str());
    let line_button = row()
        .key(format!("log-line-{item_slug}"))
        .role("button")
        .label(line.clone())
        .expanded(expanded)
        .help(line.clone())
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(28.0)
        .px(12.0)
        .gap(8.0)
        .center_y()
        .fill(Color::TRANSPARENT)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(move |s: &mut State, _tx: &mut Tx| {
            if !s.logs_form.expanded.remove(&toggle_key) {
                s.logs_form.expanded.insert(toggle_key.clone());
            }
        })
        .child(
            text(format_log_time(&entry.ts))
                .key("log-time")
                .font(theme::mono_small())
                .color(p.text_tertiary)
                .w(92.0)
                .shrink()
                .a11y_hidden(),
        )
        .child(
            text(level_text)
                .key("log-level")
                .font(theme::caption())
                .color(color)
                .w(44.0)
                .shrink()
                .a11y_hidden(),
        )
        .child(
            text(scope_text)
                .key("log-scope")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .w(130.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            text(log_filter::redact_secrets(&entry.message))
                .key("log-message")
                .font(theme::code())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate()
                .a11y_hidden(),
        )
        .child(
            ui::icon_colored(
                if expanded {
                    "chevron-up"
                } else {
                    "chevron-down"
                },
                14.0,
                p.text_tertiary,
            )
            .key("chevron"),
        );
    let mut row_col = col()
        .key(format!("log-row-{item_slug}"))
        .w_full()
        .gap(0.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(line_button);
    if expanded {
        let copy_line = line.clone();
        row_col = row_col.child(
            col()
                .key(format!("log-raw-{item_slug}"))
                .w_full()
                .gap(6.0)
                .px(12.0)
                .py(8.0)
                .fill(p.code_bg)
                .child(
                    text(line)
                        .key("raw-line")
                        .font(theme::code())
                        .color(p.code_text)
                        .wrap_anywhere(),
                )
                .child(
                    row()
                        .key("log-detail-actions")
                        .w_full()
                        .justify_end()
                        .child(ui::button(
                            p,
                            &format!("log-copy-{item_slug}"),
                            &s.t("logCopyLine"),
                            ButtonVariant::Secondary,
                            ButtonSize::Sm,
                            true,
                            move |s: &mut State, tx: &mut Tx| {
                                tx.copy(copy_line.clone());
                                let message = s.t("logCopied");
                                s.push_toast(message, ToastTone::Info, None);
                            },
                        )),
                ),
        );
    }
    row_col
}

pub fn logs_drawer(s: &State, p: &Palette) -> Option<El> {
    if !s.logs_form.open {
        return None;
    }
    let entries = s.logs.as_deref().unwrap_or(&[]);
    let counts = log_filter::count_log_levels(entries);
    let keyed = log_filter::assign_log_keys(entries);
    let filter = LogFilter {
        level: to_filter(s.logs_form.level),
        keyword: s.logs_form.keyword.text.clone(),
    };
    let visible = log_filter::filter_keyed_logs(&keyed, &filter);
    let page = log_filter::page_log_entries(&visible, s.logs_form.limit);
    let has_logs = s.logs.is_some();

    let keyword_input = ui::text_input_control(
        p,
        "logs-keyword",
        &s.logs_form.keyword,
        |s: &mut State| &mut s.logs_form.keyword,
        &s.t("logSearchPlaceholder"),
        false,
        (),
    )
    .label(s.t("logSearchPlaceholder"))
    .on_input_change(|s: &mut State, _tx: &mut Tx| {
        s.logs_form.limit = 80;
    });

    let follow_label = s.t(if s.logs_form.following {
        "logFollowOn"
    } else {
        "logFollowOff"
    });
    let export_enabled = has_logs && !visible.is_empty();
    let mut toolbar = row()
        .key("logs-toolbar")
        .w_full()
        .shrink()
        .px(14.0)
        .py(8.0)
        .gap(8.0)
        .center_y()
        .flex_wrap()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(
            text(s.t("logTitle"))
                .key("logs-title")
                .role("heading")
                .level(2)
                .font(theme::heading())
                .color(p.text)
                .shrink(),
        )
        .child(level_segments(s, p, &counts))
        .child(account_select(s, p))
        .child(
            el().key("logs-keyword-wrap")
                .w(170.0)
                .shrink()
                .child(keyword_input),
        );
    toolbar = toolbar
        .child(el().key("logs-toolbar-spacer").grow(1.0))
        .child(ui::button(
            p,
            "logs-follow",
            &follow_label,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.logs_form.following = !s.logs_form.following;
            },
        ))
        .child(ui::button(
            p,
            "logs-export",
            &s.t("logExport"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            export_enabled,
            |s: &mut State, tx: &mut Tx| actions::export_visible_logs(s, tx),
        ))
        .child(ui::button(
            p,
            "logs-refresh",
            &s.t("refresh"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::refresh_logs_now(s),
        ))
        .child(ui::icon_button(
            p,
            "logs-close",
            "close",
            &s.t("closeDrawer"),
            true,
            |s: &mut State, _tx: &mut Tx| actions::close_logs_drawer(s),
        ));

    let list_body = if !s.logs_error.trim().is_empty() {
        col()
            .key("logs-error")
            .role("alert")
            .w_full()
            .center()
            .gap(8.0)
            .padding(24.0)
            .child(
                text(s.tf("logLoadFailed", &[("message", &s.logs_error)]))
                    .key("message")
                    .font(theme::small())
                    .color(p.danger)
                    .align(Align::Center)
                    .wrap(),
            )
            .child(ui::button(
                p,
                "logs-retry",
                &s.t("retry"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::refresh_logs_now(s),
            ))
    } else if !has_logs {
        let mut skeleton_col = col()
            .key("logs-loading")
            .role("status")
            .label(s.t("logLoading"))
            .w_full()
            .gap(6.0)
            .padding(14.0);
        for index in 0..5 {
            skeleton_col =
                skeleton_col.child(ui::skeleton(p, 720.0, 24.0).key(format!("sk-{index}")));
        }
        skeleton_col
    } else if visible.is_empty() {
        let message = if counts.all == 0 {
            s.t("logEmptyAll")
        } else {
            s.t("logEmptyFiltered")
        };
        let mut empty = col()
            .key("logs-empty")
            .w_full()
            .center()
            .gap(8.0)
            .padding(24.0)
            .child(
                text(message)
                    .key("message")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .align(Align::Center)
                    .wrap(),
            );
        if counts.all > 0 {
            empty = empty.child(ui::button(
                p,
                "logs-clear-filters",
                &s.t("logClearFilters"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| {
                    s.logs_account_select_open = false;
                    actions::set_logs_filter(s, LogLevel::All, String::new(), String::new());
                },
            ));
        }
        empty
    } else {
        let mut rows = col().key("logs-rows").w_full().gap(0.0);
        if page.hidden > 0 {
            rows = rows.child(
                row()
                    .key("logs-load-older-wrap")
                    .w_full()
                    .justify_center()
                    .py(6.0)
                    .child(ui::button(
                        p,
                        "logs-load-older",
                        &s.tf("logLoadOlder", &[("count", &page.hidden.to_string())]),
                        ButtonVariant::Ghost,
                        ButtonSize::Sm,
                        true,
                        |s: &mut State, _tx: &mut Tx| {
                            s.logs_form.limit = s.logs_form.limit.saturating_add(LOG_PAGE_SIZE);
                        },
                    )),
            );
        }
        for item in &page.shown {
            rows = rows.child(log_row(s, p, item));
        }
        rows
    };

    let list = ui::scroll_bar_y(
        p,
        col()
            .key("logs-list")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec {
                stick_bottom: s.logs_form.following,
            })
            .child(list_body),
    );

    let panel = col()
        .key("logs-drawer")
        .role("dialog")
        .label(s.t("logTitle"))
        .pin(Some(0.0), None, Some(0.0), Some(0.0))
        .w_full()
        .h(360.0)
        .fill(p.elevated)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border_strong)
        .shadow(-8.0, 24.0, p.shadow_strong)
        .focusable(true)
        .on_escape(|s: &mut State, _tx: &mut Tx| actions::close_logs_drawer(s))
        .on_key(|s: &mut State, ev: &KeyEvent, tx: &mut Tx| -> bool {
            if ev.mods != Mods::default() {
                return false;
            }
            match &ev.key {
                Key::Escape => {
                    actions::close_logs_drawer(s);
                    true
                }
                Key::Text(chunk) if chunk == "/" => {
                    tx.focus("logs-keyword", true);
                    true
                }
                _ => false,
            }
        })
        .child(toolbar)
        .child(list);

    if s.logs_account_select_open {
        Some(
            el().key("logs-layer")
                .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
                .child(
                    el().key("logs-account-scrim")
                        .absolute(0.0, 0.0)
                        .w_full()
                        .h_full()
                        .fill(Color::TRANSPARENT)
                        .a11y_hidden()
                        .on_press(|s: &mut State, _tx: &mut Tx| {
                            s.logs_account_select_open = false;
                        }),
                )
                .child(panel),
        )
    } else {
        Some(panel)
    }
}
