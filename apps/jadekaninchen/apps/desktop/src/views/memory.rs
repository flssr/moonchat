//! Memory file tabs: editable memory/summary markdown, read-only topics and archive,
//! and the FTS5 recall panel.

use crate::actions;
use crate::forms::MemoryTab;
use crate::model::MemoryFilesResponse;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, row, text, Cursor, El, ScrollSpec, Tx, TxHandler};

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

fn tab_id(tab: MemoryTab) -> &'static str {
    match tab {
        MemoryTab::Memory => "memory",
        MemoryTab::Summary => "summary",
        MemoryTab::Topics => "topics",
        MemoryTab::Recall => "recall",
    }
}

fn tab_from_id(id: &str) -> Option<MemoryTab> {
    match id {
        "memory" => Some(MemoryTab::Memory),
        "summary" => Some(MemoryTab::Summary),
        "topics" => Some(MemoryTab::Topics),
        "recall" => Some(MemoryTab::Recall),
        _ => None,
    }
}

/// Memory tab strip plus the active tab panel for the selected conversation.
pub fn memory_tabs(s: &State, p: &Palette) -> El {
    let Some(files) = &s.workbench.files else {
        return col().key("memory-tabs-root").w_full();
    };
    let topic_count = files.topics.len();
    let mut options: Vec<(String, String)> = Vec::with_capacity(MemoryTab::ALL.len());
    for tab in MemoryTab::ALL {
        let label = if tab == MemoryTab::Topics && topic_count > 0 {
            format!("{} ({topic_count})", s.t(tab.label_key()))
        } else {
            s.t(tab.label_key())
        };
        options.push((tab_id(tab).to_string(), label));
    }
    let tabs = ui::tabs(
        p,
        "memory-tabs",
        &options,
        tab_id(s.workbench.active_tab),
        |s: &mut State, _tx: &mut Tx, id: &str| {
            if let Some(tab) = tab_from_id(id) {
                s.workbench.active_tab = tab;
            }
        },
    )
    .label(s.t("memoryTabsLabel"));

    let panel = match s.workbench.active_tab {
        MemoryTab::Memory => editor_panel(
            s,
            p,
            "memory-panel",
            "memory-editor",
            "memoryFactsLabel",
            "memoryFactsPlaceholder",
            &s.workbench.memory_md,
            |s: &mut State| &mut s.workbench.memory_md,
        ),
        MemoryTab::Summary => editor_panel(
            s,
            p,
            "summary-panel",
            "summary-editor",
            "memorySummaryLabel",
            "memorySummaryPlaceholder",
            &s.workbench.summary_md,
            |s: &mut State| &mut s.workbench.summary_md,
        ),
        MemoryTab::Topics => topics_panel(s, p, files),
        MemoryTab::Recall => recall_panel(s, p),
    };

    let content = ui::scroll_bar_y(
        p,
        col()
            .key("memory-content")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .child(
                col()
                    .key("memory-content-inner")
                    .w_full()
                    .gap(SPACE_3)
                    .child(panel),
            ),
    );

    let mut root = col()
        .key("memory-tabs-root")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .gap(SPACE_3)
        .child(tabs)
        .child(content);

    if s.workbench.saving {
        root = root.child(
            row()
                .key("memory-saving")
                .role("status")
                .w_full()
                .shrink()
                .gap(6.0)
                .center_y()
                .child(ui::spinner(p, 12.0))
                .child(
                    text(s.t("busy"))
                        .font(theme::small())
                        .color(p.text_secondary),
                ),
        );
    }
    root
}

#[allow(clippy::too_many_arguments)]
fn editor_panel(
    s: &State,
    p: &Palette,
    panel_key: &str,
    editor_key: &str,
    label_key: &str,
    placeholder_key: &str,
    edit: &rune::TextEdit,
    access: impl for<'a> Fn(&'a mut State) -> &'a mut rune::TextEdit + 'static,
) -> El {
    let label = s.t(label_key);
    let placeholder = s.t(placeholder_key);
    let area = ui::textarea_control(
        p,
        editor_key,
        edit,
        access,
        &label,
        &placeholder,
        320.0,
        true,
        |s: &mut State, _tx: &mut Tx| actions::save_memory_files(s),
    )
    .max_h(560.0)
    .label(label.clone());
    col()
        .key(panel_key)
        .w_full()
        .gap(SPACE_2)
        .child(text(label).key("label").font(theme::label()).color(p.text))
        .child(area)
}

fn read_only_box(p: &Palette, key: &str, content: &str, height: f32) -> El {
    let body = text(content.to_string())
        .key("text")
        .font(theme::code())
        .color(p.code_text)
        .selectable(true)
        .wrap();
    ui::scroll_bar_y(
        p,
        col()
            .key(key)
            .w_full()
            .h(height)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .padding(SPACE_3)
            .radius(RADIUS_MD)
            .fill(p.code_bg)
            .border(1.0, p.border)
            .child(body),
    )
}

fn topic_row(
    p: &Palette,
    key: &str,
    label: &str,
    open: bool,
    trailing: Option<El>,
    on_toggle: impl Fn(&mut State, &mut Tx) + 'static,
) -> El {
    let mut row_el = row()
        .key(key)
        .role("button")
        .label(label.to_string())
        .expanded(open)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .h(36.0)
        .gap(SPACE_2)
        .center_y()
        .px(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .hover_fill(p.hover)
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(on_toggle))
        .child(
            ui::icon(
                p,
                if open {
                    "chevron-down"
                } else {
                    "chevron-right"
                },
            )
            .key("chevron"),
        )
        .child(
            text(label.to_string())
                .key("label")
                .font(theme::mono())
                .color(p.text)
                .grow(1.0)
                .shrink()
                .truncate(),
        );
    if let Some(trailing) = trailing {
        row_el = row_el.child(trailing);
    }
    row_el
}

fn topics_panel(s: &State, p: &Palette, files: &MemoryFilesResponse) -> El {
    let archive = files.archive_md.trim();
    let mut list = col().key("topics-list").w_full().gap(SPACE_2);
    if files.topics.is_empty() && archive.is_empty() {
        return list.child(
            col()
                .key("topics-empty")
                .w_full()
                .padding(SPACE_3)
                .center()
                .child(
                    text(s.t("topicsEmpty"))
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                ),
        );
    }
    for (name, content) in &files.topics {
        let open = s.workbench.open_topic.as_deref() == Some(name.as_str());
        let token = key_token(name);
        let label = format!("topics/{name}");
        let name_owned = name.clone();
        let toggle = topic_row(
            p,
            &format!("topic-row-{token}"),
            &label,
            open,
            None,
            move |s: &mut State, _tx: &mut Tx| {
                let next = if s.workbench.open_topic.as_deref() == Some(name_owned.as_str()) {
                    None
                } else {
                    Some(name_owned.clone())
                };
                s.workbench.open_topic = next;
            },
        );
        let mut item = col()
            .key(format!("topic-{token}"))
            .w_full()
            .gap(6.0)
            .child(toggle);
        if open {
            item = item.child(read_only_box(
                p,
                &format!("topic-content-{token}"),
                content,
                180.0,
            ));
        }
        list = list.child(item);
    }
    if !archive.is_empty() {
        let open = s.workbench.archive_open;
        let readonly = ui::badge(p, &s.t("readOnly"), BadgeTone::Neutral)
            .key("readonly")
            .a11y_hidden();
        let toggle = topic_row(
            p,
            "topic-archive-row",
            "archive.md",
            open,
            Some(readonly),
            |s: &mut State, _tx: &mut Tx| {
                s.workbench.archive_open = !s.workbench.archive_open;
            },
        );
        let mut item = col().key("topic-archive").w_full().gap(6.0).child(toggle);
        if open {
            item = item.child(read_only_box(
                p,
                "topic-archive-content",
                &files.archive_md,
                200.0,
            ));
        }
        list = list.child(item);
    }
    list
}

fn recall_panel(s: &State, p: &Palette) -> El {
    let can_run = !s.workbench.recall_query.text.trim().is_empty() && !s.workbench.recalling;
    let recall_placeholder = s.t("memoryRecallPlaceholder");
    let input = ui::text_input_control(
        p,
        "recall-input",
        &s.workbench.recall_query,
        |s: &mut State| &mut s.workbench.recall_query,
        &recall_placeholder,
        false,
        |s: &mut State, _tx: &mut Tx| actions::run_recall(s, None),
    )
    .label(recall_placeholder);
    let run_label = s.t("memoryRecallBtn");
    let run_button = if s.workbench.recalling {
        let spinner = ui::spinner(p, 12.0).key("spinner");
        let label = text(run_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "recall-run",
            &run_label,
            vec![spinner, label],
            ButtonVariant::Primary,
            ButtonSize::Sm,
            can_run,
            |s: &mut State, _tx: &mut Tx| actions::run_recall(s, None),
        )
    } else {
        ui::button(
            p,
            "recall-run",
            &run_label,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            can_run,
            |s: &mut State, _tx: &mut Tx| actions::run_recall(s, None),
        )
    };
    let bar = row()
        .key("recall-bar")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(
            row()
                .key("recall-input-wrap")
                .grow(1.0)
                .min_w(0.0)
                .child(input),
        )
        .child(run_button);
    let mut panel = col().key("recall-panel").w_full().gap(SPACE_3).child(bar);
    if !s.workbench.recall_error.is_empty() {
        panel = panel.child(
            text(s.workbench.recall_error.clone())
                .key("recall-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    match &s.workbench.recall_results {
        None => panel.child(recall_empty(s, p, "recall-idle", &s.t("recallIdle"))),
        Some(results) if results.is_empty() => {
            panel.child(recall_empty(s, p, "recall-empty", &s.t("recallNoResults")))
        }
        Some(results) => {
            let mut list = col().key("recall-results").w_full().gap(SPACE_2);
            for (index, snippet) in results.iter().enumerate() {
                let tone = if snippet.source == "summary" {
                    BadgeTone::Accent
                } else {
                    BadgeTone::Neutral
                };
                let mut item = row()
                    .key(format!("recall-row-{index}"))
                    .w_full()
                    .gap(10.0)
                    .items_start()
                    .padding(10.0)
                    .radius(RADIUS_MD)
                    .fill(p.subtle)
                    .border(1.0, p.border)
                    .child(ui::badge(p, &snippet.source, tone).key("source"))
                    .child(
                        text(snippet.text.clone())
                            .key("text")
                            .font(theme::small())
                            .color(p.text)
                            .grow(1.0)
                            .shrink()
                            .wrap(),
                    );
                if let Some(score) = snippet.score {
                    item = item.child(
                        text(format!("{score:.3}"))
                            .key("score")
                            .font(theme::mono_small())
                            .color(p.text_secondary)
                            .shrink(),
                    );
                }
                list = list.child(item);
            }
            panel.child(list)
        }
    }
}

fn recall_empty(s: &State, p: &Palette, key: &str, message: &str) -> El {
    col()
        .key(key)
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_3)
        .center()
        .child(
            text(message.to_string())
                .key("message")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(recall_examples(s, p))
}

fn recall_examples(s: &State, p: &Palette) -> El {
    let coffee = s.t("recallExampleCoffee");
    let work = s.t("recallExampleWork");
    let birthday = s.t("recallExampleBirthday");
    let coffee_q = coffee.clone();
    let work_q = work.clone();
    let birthday_q = birthday.clone();
    row()
        .key("recall-examples")
        .gap(SPACE_2)
        .flex_wrap()
        .justify_center()
        .child(ui::button(
            p,
            "recall-example-coffee",
            &coffee,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| actions::run_recall(s, Some(coffee_q.as_str())),
        ))
        .child(ui::button(
            p,
            "recall-example-work",
            &work,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| actions::run_recall(s, Some(work_q.as_str())),
        ))
        .child(ui::button(
            p,
            "recall-example-birthday",
            &birthday,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| actions::run_recall(s, Some(birthday_q.as_str())),
        ))
}
