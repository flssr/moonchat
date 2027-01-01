//! Conversation workbench: merged conversation list and the memory file editor shell.

use crate::actions;
use crate::format;
use crate::logic::memory::{self as memory_logic, ConversationType, WorkbenchConversation};
use crate::state::{now_ms, State};
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_5};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Current, Cursor, El, ScrollSpec, Tx, TxHandler};

fn key_token(raw: &str) -> String {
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

/// Entry point for the conversations view.
pub fn conversations_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    if s.current_account().is_none() {
        return empty_account(s, p);
    }
    let merged = memory_logic::merge_conversations(&s.conversations, &s.memory_conversations);
    let selected = merged
        .iter()
        .find(|row| row.key == s.workbench.selected_key);
    let mut root = row().key("workbench").w_full().h_full().min_h(0.0).gap(0.0);
    if !s.workbench.list_collapsed {
        root = root.child(conversation_list(s, p, &merged));
    }
    root.child(detail_pane(s, p, selected, overlays))
}

fn empty_account(s: &State, p: &Palette) -> El {
    let message = text(s.t("viewEmptyNoAccount"))
        .key("conv-empty-message")
        .font(theme::body())
        .color(p.text_secondary)
        .wrap();
    let action = ui::button(
        p,
        "conv-go-connect",
        &s.t("goConnect"),
        ButtonVariant::Primary,
        ButtonSize::Sm,
        true,
        |s: &mut State, _tx: &mut Tx| actions::request_add_account(s),
    );
    let card = ui::card(
        p,
        "conv-empty-card",
        None,
        None,
        None,
        vec![message, action],
    )
    .max_w(420.0);
    col()
        .key("conv-empty-account")
        .w_full()
        .h_full()
        .min_h(0.0)
        .center()
        .padding(24.0)
        .child(card)
}

fn conversation_list(s: &State, p: &Palette, merged: &[WorkbenchConversation]) -> El {
    let count = format::format_number(merged.len() as f64, s.locale);
    let head = row()
        .key("conv-list-head")
        .w_full()
        .shrink()
        .gap(SPACE_2)
        .center_y()
        .px(SPACE_3)
        .py(10.0)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border)
        .child(
            text(s.t("convListTitle"))
                .key("conv-list-title")
                .font(theme::subheading())
                .color(p.text),
        )
        .child(ui::badge(p, &count, BadgeTone::Neutral).key("conv-count"))
        .child(el().key("spacer").grow(1.0))
        .child(ui::icon_button(
            p,
            "conv-refresh",
            "refresh",
            &s.t("refresh"),
            true,
            |s: &mut State, _tx: &mut Tx| actions::refresh_conversations(s),
        ))
        .child(ui::icon_button(
            p,
            "conv-collapse",
            "chevron-left",
            &s.t("convListCollapse"),
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.workbench.list_collapsed = true;
            },
        ));

    let body = if merged.is_empty() {
        col()
            .key("conv-list-empty")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .center()
            .gap(SPACE_2)
            .padding(16.0)
            .child(
                text(s.t("convListEmpty"))
                    .key("conv-list-empty-text")
                    .font(theme::small())
                    .color(p.text_secondary)
                    .wrap(),
            )
            .child(ui::button(
                p,
                "conv-list-empty-refresh",
                &s.t("refresh"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::refresh_conversations(s),
            ))
    } else {
        let mut rows = col()
            .key("conv-list-rows")
            .role("list")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .gap(2.0)
            .padding(SPACE_2);
        let now = now_ms();
        for item in merged {
            rows = rows.child(conversation_row(s, p, item, now));
        }
        ui::scroll_bar_y(p, rows)
    };

    let can_open = !s.workbench.custom_key.text.trim().is_empty();
    let custom_placeholder = s.t("convCustomPlaceholder");
    let custom_input = ui::text_input_control(
        p,
        "conv-custom-input",
        &s.workbench.custom_key,
        |s: &mut State| &mut s.workbench.custom_key,
        &custom_placeholder,
        false,
        |s: &mut State, _tx: &mut Tx| actions::submit_custom_conversation(s),
    )
    .label(custom_placeholder);
    let custom = col()
        .key("conv-custom")
        .w_full()
        .shrink()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .border_sides([1.0, 0.0, 0.0, 0.0], p.border)
        .child(
            row()
                .key("conv-custom-row")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    row()
                        .key("conv-custom-input-wrap")
                        .grow(1.0)
                        .min_w(0.0)
                        .child(custom_input),
                )
                .child(ui::button(
                    p,
                    "conv-custom-open",
                    &s.t("convCustomOpen"),
                    ButtonVariant::Secondary,
                    ButtonSize::Sm,
                    can_open,
                    |s: &mut State, _tx: &mut Tx| actions::submit_custom_conversation(s),
                )),
        );

    col()
        .key("conv-list")
        .w(300.0)
        .h_full()
        .min_h(0.0)
        .shrink()
        .fill(p.surface)
        .border_sides([0.0, 1.0, 0.0, 0.0], p.border)
        .child(head)
        .child(body)
        .child(custom)
}

fn conversation_row(s: &State, p: &Palette, item: &WorkbenchConversation, now: i64) -> El {
    let active = item.key == s.workbench.selected_key;
    let is_room = item.r#type == ConversationType::Room;
    let type_label = if is_room {
        s.t("convTypeRoom")
    } else {
        s.t("convTypeDm")
    };
    let type_tone = if is_room {
        BadgeTone::Accent
    } else {
        BadgeTone::Neutral
    };
    let relative = format::format_relative_time(item.last_activity_at.as_deref(), s.locale, now);
    let key = item.key.clone();
    let key_for_press = key.clone();
    let row_key = format!("conv-row-{}", key_token(&item.key));
    let visible_key = memory_logic::ellipsize_key(&key);
    let display_name = item
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let primary_label = display_name.unwrap_or(&visible_key);
    let mut label_parts = vec![
        type_label.clone(),
        primary_label.to_string(),
        relative.clone(),
    ];
    if item.unread_count > 0 {
        label_parts.push(format::format_number(item.unread_count as f64, s.locale));
    }
    if item.in_flight {
        label_parts.push(s.t("convInFlightShort"));
    }
    if item.is_backlog {
        label_parts.push(s.t("convBacklogShort"));
    }
    let mut item_el = col()
        .key(row_key)
        .role("button")
        .label(label_parts.join(" "))
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .gap(4.0)
        .padding(SPACE_2)
        .radius(RADIUS_MD)
        .fill(if active {
            p.accent_soft
        } else {
            Color::TRANSPARENT
        })
        .hover_fill(if active { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .border(
            1.0,
            if active {
                p.accent.alpha(0.35)
            } else {
                Color::TRANSPARENT
            },
        )
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(move |s: &mut State, _tx: &mut Tx| {
            actions::request_conversation_switch(s, &key_for_press);
        }));
    if active {
        item_el = item_el.current(Current::True);
    }
    let mut title_block = col()
        .key("title-col")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gap(1.0)
        .child(
            text(primary_label.to_string())
                .key("key")
                .font(if display_name.is_some() {
                    theme::label()
                } else {
                    theme::mono()
                })
                .color(p.text)
                .truncate(),
        );
    if display_name.is_some() {
        title_block = title_block.child(
            text(visible_key)
                .key("raw-key")
                .font(theme::mono_small())
                .color(p.text_tertiary)
                .truncate(),
        );
    }
    item_el = item_el
        .child(
            row()
                .key("top")
                .w_full()
                .gap(6.0)
                .center_y()
                .child(ui::badge(p, &type_label, type_tone).key("type"))
                .child(title_block),
        )
        .child(
            row()
                .key("bottom")
                .w_full()
                .gap(6.0)
                .center_y()
                .child(
                    text(relative)
                        .key("time")
                        .font(theme::small())
                        .color(p.text_tertiary)
                        .grow(1.0)
                        .shrink(),
                )
                .child(row_badges(s, p, item)),
        );
    item_el
}

fn row_badges(s: &State, p: &Palette, item: &WorkbenchConversation) -> El {
    let mut badges = row().key("badges").gap(4.0).center_y().shrink();
    if item.unread_count > 0 {
        let count = format::format_number(item.unread_count as f64, s.locale);
        let label = s.tf("convUnread", &[("count", &count)]);
        badges = badges.child(
            ui::badge(p, &count, BadgeTone::Accent)
                .key("unread")
                .help(label),
        );
    }
    if item.in_flight {
        badges = badges
            .child(ui::badge(p, &s.t("convInFlightShort"), BadgeTone::Success).key("in-flight"));
    }
    if item.is_backlog {
        badges =
            badges.child(ui::badge(p, &s.t("convBacklogShort"), BadgeTone::Warn).key("backlog"));
    }
    badges
}

fn detail_pane(
    s: &State,
    p: &Palette,
    selected: Option<&WorkbenchConversation>,
    overlays: &mut Vec<El>,
) -> El {
    overlays.push(crate::views::mood::mood_popover(s, p));
    let mut detail = col()
        .key("conv-detail")
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .min_h(0.0)
        .gap(0.0)
        .fill(p.surface)
        .child(detail_head(s, p, selected));

    if s.workbench.pending_switch.is_some() {
        let confirm = ui::inline_confirm(
            p,
            &s.t("workbenchDirtyConfirm"),
            &s.t("workbenchDiscard"),
            &s.t("workbenchStay"),
            false,
            false,
            |s: &mut State, _tx: &mut Tx| actions::confirm_workbench_discard(s),
            |s: &mut State, _tx: &mut Tx| actions::cancel_workbench_switch(s),
        );
        detail = detail.child(confirm_strip(confirm));
    }

    if !s.workbench.save_error.is_empty() {
        let alert = text(s.workbench.save_error.clone())
            .key("conv-save-error")
            .role("alert")
            .font(theme::small())
            .color(p.danger)
            .wrap();
        detail = detail.child(
            row()
                .key("conv-save-error-wrap")
                .w_full()
                .px(16.0)
                .pt(SPACE_2)
                .child(alert),
        );
    }

    detail.child(detail_body(s, p))
}

fn confirm_strip(confirm: El) -> El {
    row()
        .key("conv-confirm-wrap")
        .w_full()
        .px(16.0)
        .pt(SPACE_3)
        .child(confirm)
}

fn detail_head(s: &State, p: &Palette, selected: Option<&WorkbenchConversation>) -> El {
    let selected_key = s.workbench.selected_key.clone();
    let raw_count = s
        .workbench
        .files
        .as_ref()
        .map(|files| files.raw_count)
        .unwrap_or_else(|| selected.map(|row| row.raw_count).unwrap_or(0));
    let mut head = row()
        .key("conv-detail-head")
        .w_full()
        .shrink()
        .gap(10.0)
        .center_y()
        .flex_wrap()
        .px(16.0)
        .py(SPACE_3)
        .border_sides([0.0, 0.0, 1.0, 0.0], p.border);

    if s.workbench.list_collapsed {
        head = head.child(ui::icon_button(
            p,
            "conv-expand",
            "chevron-right",
            &s.t("convListExpand"),
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.workbench.list_collapsed = false;
            },
        ));
    }

    let key_display = if selected_key.is_empty() {
        "—".to_string()
    } else {
        selected_key.clone()
    };
    let selected_display_name = selected
        .and_then(|item| item.display_name.as_deref())
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if let Some(name) = selected_display_name {
        head = head
            .child(
                text(name.to_string())
                    .key("conv-detail-name")
                    .font(theme::subheading())
                    .color(p.text)
                    .max_w(240.0)
                    .shrink()
                    .truncate(),
            )
            .child(
                text(key_display)
                    .key("conv-detail-key")
                    .font(theme::mono_small())
                    .color(p.text_tertiary)
                    .max_w(180.0)
                    .shrink()
                    .truncate(),
            );
    } else {
        head = head.child(
            text(key_display)
                .key("conv-detail-key")
                .font(theme::mono())
                .color(p.text)
                .max_w(280.0)
                .shrink()
                .truncate(),
        );
    }

    if let Some(item) = selected {
        let raw = raw_count.to_string();
        let meta = s.tf(
            "convSeqMeta",
            &[
                ("read", &item.last_read_seq),
                ("latest", &item.latest_seq),
                ("raw", &raw),
            ],
        );
        head = head.child(
            text(meta)
                .key("conv-seq-meta")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .shrink(),
        );
    } else if raw_count > 0 {
        let raw = raw_count.to_string();
        let meta = s.tf("convSeqMetaRaw", &[("raw", &raw)]);
        head = head.child(
            text(meta)
                .key("conv-seq-meta")
                .font(theme::mono_small())
                .color(p.text_secondary)
                .shrink(),
        );
    }

    if let Some(session) = selected.and_then(|item| item.acp_session_id.as_deref()) {
        let session_label = s.t("convSessionCopy");
        let copy = ui::copy_button(p, "conv-copy-session", session, "", &s.t("copied"))
            .label(session_label.clone())
            .help(session_label);
        head = head.child(copy);
    }

    head = head.child(el().key("spacer").grow(1.0));

    let mut actions_row = row().key("conv-head-actions").gap(SPACE_2).center_y();
    if let Some(call) =
        crate::views::video_call::video_call_button(s, p, crate::model::VIDEO_CALL_PROGRAM)
    {
        actions_row = actions_row.child(call);
    }
    actions_row = actions_row.child(crate::views::mood::mood_chip(s, p));

    if s.workbench.is_dirty() {
        actions_row = actions_row.child(
            el().key("conv-dirty-dot")
                .role("status")
                .label(s.t("settingsUnsaved"))
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.warn),
        );
    }

    let save_label = s.t("memorySave");
    let can_save = !s.workbench.selected_key.is_empty()
        && s.workbench.is_dirty()
        && !s.workbench.saving
        && !s.workbench.loading;
    let save_button = if s.workbench.saving {
        let spinner = ui::spinner(p, 12.0).key("spinner");
        let label = text(save_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "conv-save-memory",
            &save_label,
            vec![spinner, label],
            ButtonVariant::Primary,
            ButtonSize::Sm,
            can_save,
            |s: &mut State, _tx: &mut Tx| actions::save_memory_files(s),
        )
    } else {
        ui::button(
            p,
            "conv-save-memory",
            &save_label,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            can_save,
            |s: &mut State, _tx: &mut Tx| actions::save_memory_files(s),
        )
    };
    actions_row = actions_row.child(save_button);
    head.child(actions_row)
}

fn detail_body(s: &State, p: &Palette) -> El {
    let body = col()
        .key("conv-detail-body")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .gap(12.0);
    if s.workbench.loading {
        let mut loading = col()
            .key("conv-loading")
            .role("status")
            .label(s.t("workbenchLoading"))
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .gap(10.0)
            .padding(SPACE_5);
        for (width, height) in [
            (0.38, 16.0),
            (0.96, 14.0),
            (0.88, 14.0),
            (0.93, 14.0),
            (0.72, 14.0),
            (0.84, 14.0),
        ] {
            loading = loading.child(ui::skeleton(p, 10.0, height).w_frac(width));
        }
        return body.child(loading);
    }
    if !s.workbench.load_error.is_empty() {
        let message = s.tf(
            "workbenchLoadFailed",
            &[("message", &s.workbench.load_error)],
        );
        let error = col()
            .key("conv-load-error")
            .role("alert")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .center()
            .gap(10.0)
            .padding(SPACE_5)
            .child(text(message).font(theme::small()).color(p.danger).wrap())
            .child(ui::button(
                p,
                "conv-load-retry",
                &s.t("retry"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                true,
                |s: &mut State, _tx: &mut Tx| actions::reload_memory_files(s),
            ));
        return body.child(error);
    }
    if s.workbench.files.is_some() {
        return body
            .padding(SPACE_5)
            .child(crate::views::memory::memory_tabs(s, p));
    }
    let empty = col()
        .key("conv-no-selection")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .center()
        .padding(24.0)
        .child(
            text(s.t("workbenchNoSelection"))
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
        );
    body.child(empty)
}
