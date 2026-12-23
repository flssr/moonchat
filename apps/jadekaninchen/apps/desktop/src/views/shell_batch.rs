//! Bottom batch-action dock for checked accounts in the application shell.

use super::shell::first_line;
use super::shell_rail::slug;
use crate::actions;
use crate::state::State;
use crate::theme::{self, Palette};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, row, spacer, text, El, Tx};

pub(super) fn batch_dock(s: &State, p: &Palette) -> Option<El> {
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
