//! Searchable command palette (Ctrl/Cmd+K) with grouped, ranked commands.

use crate::actions;
use crate::i18n::Locale;
use crate::logic::shortcuts::{
    current_platform, filter_commands, format_shortcut_label, CommandLike,
};
use crate::state::{State, ViewKey};
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, RADIUS_SM};
use crate::ui;
use rune::{
    col, el, row, text, text_input, Align, Color, Cursor, El, Key, KeyEvent, Mods, ScrollSpec, Tx,
};

#[derive(Clone)]
struct PaletteCommand {
    id: String,
    label: String,
    group: Option<String>,
    keywords: Vec<String>,
    hint: Option<String>,
}

impl CommandLike for PaletteCommand {
    fn id(&self) -> &str {
        &self.id
    }

    fn label(&self) -> &str {
        &self.label
    }

    fn group(&self) -> Option<&str> {
        self.group.as_deref()
    }

    fn keywords(&self) -> &[String] {
        &self.keywords
    }
}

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

fn split_keywords(raw: &str) -> Vec<String> {
    raw.split_whitespace().map(str::to_string).collect()
}

fn kbd_chip(p: &Palette, key: &str, label: &str) -> El {
    row()
        .key(key)
        .h(20.0)
        .px(6.0)
        .center()
        .radius(RADIUS_SM)
        .fill(p.subtle)
        .border(1.0, p.border)
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .a11y_hidden(),
        )
}

fn run_command(s: &mut State, id: &str) {
    s.command_open = false;
    s.command_query.replace_text("");
    s.command_active = 0;
    if let Some(rest) = id.strip_prefix("account:") {
        actions::request_select_account(s, rest);
    } else if let Some(rest) = id.strip_prefix("view:") {
        if let Some(view) = ViewKey::from_code(rest) {
            actions::request_view(s, view);
        }
    } else if id == "action:add-account" {
        actions::request_add_account(s);
    } else if id == "action:refresh" {
        actions::refresh_all(s);
    } else if id == "action:logs" {
        let filter = s.logs_form.account_filter.clone();
        s.logs_form.open = true;
        s.poll_shared.set_logs(true, &filter);
        actions::refresh_logs_now(s);
    } else if let Some(code) = id.strip_prefix("action:language:") {
        if let Some(locale) = Locale::from_code(code) {
            actions::select_locale(s, locale);
        }
    }
}

fn build_commands(
    s: &State,
    platform: crate::logic::shortcuts::PlatformKind,
) -> Vec<PaletteCommand> {
    let mut commands = Vec::new();
    let active_account_id = s.active_account_id();
    for account in s.accounts() {
        let mut keywords = vec![account.label.clone(), account.id.clone()];
        keywords.extend(split_keywords(&s.t("commandKeywordsAccount")));
        commands.push(PaletteCommand {
            id: format!("account:{}", account.id),
            label: s.tf("commandSwitchAccount", &[("name", &account.label)]),
            group: Some(s.t("commandGroupAccounts")),
            keywords,
            hint: (account.id == active_account_id).then(|| s.t("commandCurrent")),
        });
    }
    let view_keyword_keys = [
        "commandKeywordsOverview",
        "commandKeywordsConversations",
        "commandKeywordsPersona",
        "commandKeywordsPresets",
        "commandKeywordsSettings",
    ];
    for (index, view) in ViewKey::ALL.iter().enumerate() {
        let view_label = s.t(view.label_key());
        let mut keywords = split_keywords(&s.t(view_keyword_keys[index]));
        keywords.push(view.as_str().to_string());
        keywords.push("view".to_string());
        keywords.push("goto".to_string());
        commands.push(PaletteCommand {
            id: format!("view:{}", view.as_str()),
            label: s.tf("commandGoView", &[("view", &view_label)]),
            group: Some(s.t("commandGroupNavigate")),
            keywords,
            hint: Some(format_shortcut_label(&(index + 1).to_string(), platform)),
        });
    }
    if s.calls.program.is_some() {
        commands.push(PaletteCommand {
            id: format!("view:{}", ViewKey::Calls.as_str()),
            label: s.tf("commandGoView", &[("view", &s.t("navCalls"))]),
            group: Some(s.t("commandGroupNavigate")),
            keywords: split_keywords(&s.t("commandKeywordsCalls")),
            hint: None,
        });
    }
    commands.push(PaletteCommand {
        id: "action:add-account".into(),
        label: s.t("commandAddAccount"),
        group: Some(s.t("commandGroupActions")),
        keywords: split_keywords(&s.t("commandKeywordsAddAccount")),
        hint: None,
    });
    commands.push(PaletteCommand {
        id: "action:refresh".into(),
        label: s.t("commandRefresh"),
        group: Some(s.t("commandGroupActions")),
        keywords: split_keywords(&s.t("commandKeywordsRefresh")),
        hint: None,
    });
    commands.push(PaletteCommand {
        id: "action:logs".into(),
        label: s.t("commandOpenLogs"),
        group: Some(s.t("commandGroupActions")),
        keywords: split_keywords(&s.t("commandKeywordsLogs")),
        hint: Some(format_shortcut_label("j", platform)),
    });
    for locale in Locale::ALL {
        let mut keywords = vec![locale.code().to_string(), locale.label().to_string()];
        keywords.extend(split_keywords(&s.t("commandKeywordsLanguage")));
        commands.push(PaletteCommand {
            id: format!("action:language:{}", locale.code()),
            label: s.tf("commandToggleLanguage", &[("language", locale.label())]),
            group: Some(s.t("commandGroupActions")),
            keywords,
            hint: (locale == s.locale).then(|| s.t("commandCurrent")),
        });
    }
    commands
}

pub fn command_palette(s: &State, p: &Palette) -> Option<El> {
    if !s.command_open {
        return None;
    }
    let commands = build_commands(s, current_platform());
    let filtered = filter_commands(&commands, &s.command_query.text);
    let active = if filtered.is_empty() {
        0
    } else {
        s.command_active.min(filtered.len() - 1)
    };

    let input_ids: Vec<String> = filtered.iter().map(|command| command.id.clone()).collect();
    let input = text_input(&s.command_query, theme::body())
        .key("command-input")
        .label(s.t("commandOpen"))
        .placeholder(s.t("commandPlaceholder"), p.text_tertiary)
        .color(p.text)
        .caret(p.accent, p.accent.alpha(0.25))
        .single_line()
        .w_full()
        .h(44.0)
        .px(0.0)
        .fill(Color::TRANSPARENT)
        .border(0.0, Color::TRANSPARENT)
        .autofocus()
        .on_edit(|s: &mut State| &mut s.command_query)
        .on_input_change(|s: &mut State, _tx: &mut Tx| {
            s.command_active = 0;
        })
        .on_input_key(move |s: &mut State, ev: &KeyEvent, _tx: &mut Tx| -> bool {
            if ev.mods != Mods::default() {
                return false;
            }
            let len = input_ids.len();
            match &ev.key {
                Key::Down => {
                    if len > 0 {
                        let current = s.command_active.min(len - 1);
                        s.command_active = (current + 1) % len;
                    }
                    true
                }
                Key::Up => {
                    if len > 0 {
                        let current = s.command_active.min(len - 1);
                        s.command_active = (current + len - 1) % len;
                    }
                    true
                }
                Key::Enter => {
                    if len > 0 {
                        let current = s.command_active.min(len - 1);
                        let id = input_ids[current].clone();
                        run_command(s, &id);
                    }
                    true
                }
                Key::Escape => {
                    actions::close_command_palette(s);
                    true
                }
                _ => false,
            }
        });

    let search_row = row()
        .key("command-search")
        .w_full()
        .h(50.0)
        .px(14.0)
        .gap(10.0)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(ui::icon_colored("search", 16.0, p.text_tertiary).key("icon"))
        .child(
            el().key("command-input-wrap")
                .grow(1.0)
                .min_w(0.0)
                .child(input),
        )
        .child(kbd_chip(p, "command-esc-hint", "Esc"));

    let mut list = col()
        .key("command-list")
        .role("listbox")
        .label(s.t("commandOpen"))
        .w_full()
        .max_h(380.0)
        .min_h(0.0)
        .scroll(ScrollSpec::default())
        .padding(6.0)
        .gap(2.0);
    if filtered.is_empty() {
        list = list.child(
            col()
                .key("command-empty")
                .w_full()
                .center()
                .padding(24.0)
                .child(
                    text(s.t("commandEmpty"))
                        .key("message")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .align(Align::Center)
                        .wrap(),
                ),
        );
    } else {
        let mut last_group = String::new();
        let mut group_index = 0usize;
        for (index, command) in filtered.iter().enumerate() {
            if let Some(group) = &command.group {
                if *group != last_group {
                    last_group = group.clone();
                    group_index += 1;
                    list = list.child(
                        text(group.clone())
                            .key(format!("command-group-{group_index}"))
                            .role("presentation")
                            .font(theme::caption())
                            .color(p.text_tertiary)
                            .px(8.0)
                            .pt(6.0)
                            .pb(2.0),
                    );
                }
            }
            let is_active = index == active;
            let id_owned = command.id.clone();
            let mut item = row()
                .key(format!("command-item-{}", slug(&command.id)))
                .role("option")
                .label(command.label.clone())
                .checked(is_active)
                .focus_selected(is_active)
                .focusable(true)
                .focus_on_press()
                .press_on_return()
                .cursor(Cursor::Pointer)
                .w_full()
                .h(36.0)
                .px(10.0)
                .gap(8.0)
                .center_y()
                .radius(RADIUS_MD)
                .fill(if is_active {
                    p.accent_soft
                } else {
                    Color::TRANSPARENT
                })
                .hover_fill(if is_active { p.accent_soft } else { p.hover })
                .press_fill(p.active)
                .focus_ring(2.0, -2.0, p.focus)
                .on_press(move |s: &mut State, _tx: &mut Tx| {
                    run_command(s, &id_owned);
                })
                .child(
                    text(command.label.clone())
                        .key("label")
                        .font(theme::label())
                        .color(if is_active { p.accent_text } else { p.text })
                        .grow(1.0)
                        .shrink()
                        .truncate()
                        .a11y_hidden(),
                );
            if let Some(hint) = &command.hint {
                item = item.child(
                    text(hint.clone())
                        .key("hint")
                        .font(theme::mono_small())
                        .color(p.text_tertiary)
                        .a11y_hidden(),
                );
            }
            list = list.child(item);
        }
    }

    let footer = row()
        .key("command-footer")
        .w_full()
        .gap(6.0)
        .center_y()
        .px(14.0)
        .py(8.0)
        .fill(p.subtle)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
        .child(
            text(s.t("commandKeyHint"))
                .key("hint")
                .font(theme::small())
                .color(p.text_tertiary),
        )
        .child(kbd_chip(p, "kbd-up", "↑"))
        .child(kbd_chip(p, "kbd-down", "↓"))
        .child(
            text(s.t("commandKeyNavigate"))
                .key("nav-hint")
                .font(theme::small())
                .color(p.text_tertiary),
        )
        .child(kbd_chip(p, "kbd-enter", "Enter"))
        .child(
            text(s.t("commandKeyRun"))
                .key("run-hint")
                .font(theme::small())
                .color(p.text_tertiary),
        )
        .child(kbd_chip(p, "kbd-esc", "Esc"))
        .child(
            text(s.t("commandKeyClose"))
                .key("close-hint")
                .font(theme::small())
                .color(p.text_tertiary),
        );

    let dialog = col()
        .key("command-dialog")
        .role("dialog")
        .label(s.t("commandOpen"))
        .modal_tx(true, |s: &mut State, _tx: &mut Tx| {
            actions::close_command_palette(s);
        })
        .on_escape(|s: &mut State, _tx: &mut Tx| actions::close_command_palette(s))
        .focus_return("topbar-command")
        .w_full()
        .max_w(560.0)
        .max_h(520.0)
        .gap(0.0)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(16.0, 48.0, p.shadow_strong)
        .child(search_row)
        .child(list)
        .child(footer);

    Some(
        el().key("command-overlay")
            .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .child(
                el().key("command-scrim")
                    .absolute(0.0, 0.0)
                    .w_full()
                    .h_full()
                    .fill(p.backdrop)
                    .a11y_hidden()
                    .on_press(|s: &mut State, _tx: &mut Tx| {
                        actions::close_command_palette(s);
                    }),
            )
            .child(
                col()
                    .key("command-layer")
                    .absolute(0.0, 0.0)
                    .w_full()
                    .h_full()
                    .items_center()
                    .pt(96.0)
                    .px(16.0)
                    .child(dialog),
            ),
    )
}
