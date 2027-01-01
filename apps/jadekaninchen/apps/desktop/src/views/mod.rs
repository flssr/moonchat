//! View composition: chooses the active view, mounts overlays and modals.

pub mod account_detail;
mod account_detail_credentials;
mod account_detail_policy;
mod calls;
mod calls_ring;
mod calls_voice;
pub mod command_palette;
pub mod connection;
mod connection_error;
pub mod conversations;
mod guide;
mod harness_advanced;
mod harness_panel;
mod harness_sections;
pub mod logs;
pub mod memory;
pub mod mood;
pub mod onboarding;
mod onboarding_harness;
mod onboarding_quickcheck;
mod onboarding_steps;
pub mod overview;
mod overview_cards;
mod overview_checklist;
pub mod persona;
mod persona_detail;
pub mod presets;
pub mod settings;
mod settings_cost;
mod settings_panels;
mod settings_update;
pub mod shell;
mod shell_batch;
mod shell_rail;
mod video_call;

use crate::actions;
use crate::state::*;
use crate::theme;
use crate::ui;
use rune::{col, text, Cx, El};

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = s.theme_override.unwrap_or_else(|| cx.system_dark());
    let p = theme::palette(dark);
    let mut overlays: Vec<El> = Vec::new();

    let content = match s.view {
        ViewKey::Overview => {
            if s.overview_sub_view == OverviewSubView::Detail && s.current_account().is_some() {
                account_detail::account_detail_view(s, &p, &mut overlays)
            } else {
                overview::overview_view(s, &p, &mut overlays)
            }
        }
        ViewKey::Conversations => conversations::conversations_view(s, &p, &mut overlays),
        ViewKey::Persona => persona::persona_view(s, &p, &mut overlays),
        ViewKey::Presets => presets::presets_view(s, &p, &mut overlays),
        ViewKey::Settings => settings::settings_view(s, &p, &mut overlays),
        ViewKey::Calls => calls::calls_view(s, &p, &mut overlays),
    };

    if let Some(drawer) = connection::connection_drawer(s, &p) {
        overlays.push(drawer);
    }
    if let Some(drawer) = logs::logs_drawer(s, &p) {
        overlays.push(drawer);
    }
    if let Some(guide) = guide::guide_overlay(s, &p, cx) {
        overlays.push(guide);
    }
    if s.quick_add_open {
        let mut dialog_overlays = Vec::new();
        overlays.push(onboarding::quick_add_dialog(s, &p, &mut dialog_overlays));
        overlays.extend(dialog_overlays);
    }
    if s.pending_nav.is_some() {
        overlays.push(leave_confirm_modal(s, &p));
    }
    if let Some(palette) = command_palette::command_palette(s, &p) {
        overlays.push(palette);
    }
    if s.recovery.is_some() {
        overlays.push(recovery_modal(s, &p));
    }
    if s.close_confirm {
        overlays.push(close_confirm_modal(s, &p));
    }

    let root = shell::app_shell(s, &p, content, overlays);
    root.fill(p.bg)
}

fn recovery_modal(s: &State, p: &theme::Palette) -> El {
    let Some(recovery) = &s.recovery else {
        return col().key("recovery-empty");
    };
    let detail = col()
        .key("recovery-body")
        .w_full()
        .gap(8.0)
        .child(
            text(recovery.detail.clone())
                .font(theme::small())
                .color(p.text)
                .wrap(),
        )
        .child(
            text(recovery.log_path.clone())
                .font(theme::mono_small())
                .color(p.text_secondary)
                .wrap(),
        );
    let footer = rune::row()
        .key("recovery-actions")
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .child(ui::button(
            p,
            "recovery-retry",
            &s.t("recoveryRetry"),
            ui::ButtonVariant::Primary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut rune::Tx| actions::recovery_retry(s),
        ))
        .child(ui::button(
            p,
            "recovery-copy",
            &s.t("recoveryCopyDiag"),
            ui::ButtonVariant::Secondary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut rune::Tx| actions::recovery_copy_diag(s, tx),
        ))
        .child(ui::button(
            p,
            "recovery-open-log",
            &s.t("recoveryOpenLog"),
            ui::ButtonVariant::Secondary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut rune::Tx| actions::recovery_open_log(s),
        ))
        .child(ui::button(
            p,
            "recovery-quit",
            &s.t("recoveryQuit"),
            ui::ButtonVariant::Secondary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut rune::Tx| actions::recovery_quit(s, tx),
        ));
    ui::modal_blocking::<State>(
        p,
        "recovery-modal",
        true,
        &recovery.title,
        col()
            .key("recovery-content")
            .w_full()
            .gap(12.0)
            .child(
                text(recovery.message.clone())
                    .font(theme::body())
                    .color(p.text_secondary)
                    .wrap(),
            )
            .child(detail),
        Some(footer),
    )
}

/// Shown as a dialog because an inline prompt at the top of a scrolled page is easy to miss.
fn leave_confirm_modal(s: &State, p: &theme::Palette) -> El {
    let (message, stay, discard) = match s.view {
        // Changes to calls are saved at once, so there is never anything to discard.
        ViewKey::Settings | ViewKey::Calls => (
            "settingsLeaveConfirm",
            "settingsLeaveStay",
            "settingsLeaveDiscard",
        ),
        ViewKey::Conversations => ("workbenchDirtyConfirm", "workbenchStay", "workbenchDiscard"),
        ViewKey::Persona => (
            "personaLeaveConfirm",
            "personaLeaveStay",
            "personaLeaveDiscard",
        ),
        ViewKey::Presets => (
            "presetDiscardConfirm",
            "presetDiscardStay",
            "presetDiscardLeave",
        ),
        ViewKey::Overview => (
            "detailLeaveConfirm",
            "detailLeaveStay",
            "detailLeaveDiscard",
        ),
    };
    let footer = rune::row()
        .key("leave-confirm-actions")
        .gap(8.0)
        .child(ui::button(
            p,
            "leave-confirm-discard",
            &s.t(discard),
            ui::ButtonVariant::Secondary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut rune::Tx| actions::resolve_pending(s, true),
        ))
        .child(ui::button(
            p,
            "leave-confirm-stay",
            &s.t(stay),
            ui::ButtonVariant::Primary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut rune::Tx| actions::resolve_pending(s, false),
        ));
    ui::modal(
        p,
        "leave-confirm-modal",
        true,
        &s.t("settingsUnsaved"),
        &s.t("closeDrawer"),
        |s: &mut State, _tx: &mut rune::Tx| actions::resolve_pending(s, false),
        text(s.t(message))
            .key("leave-confirm-message")
            .font(theme::body())
            .color(p.text)
            .wrap(),
        Some(footer),
    )
}

fn close_confirm_modal(s: &State, p: &theme::Palette) -> El {
    let body = col()
        .key("close-confirm-body")
        .w_full()
        .gap(10.0)
        .child(
            text(s.t("closeConfirmMessage"))
                .font(theme::body())
                .color(p.text)
                .wrap(),
        )
        .child(
            text(s.t("closeConfirmDetail"))
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    let footer = rune::row()
        .key("close-confirm-actions")
        .w_full()
        .gap(8.0)
        .justify_end()
        .child(ui::button(
            p,
            "close-confirm-quit",
            &s.t("closeConfirmQuit"),
            ui::ButtonVariant::Secondary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut rune::Tx| actions::confirm_close_quit(s, tx),
        ))
        .child(ui::button(
            p,
            "close-confirm-minimize",
            &s.t("closeConfirmMinimize"),
            ui::ButtonVariant::Primary,
            ui::ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut rune::Tx| actions::confirm_close_minimize(s),
        ));
    ui::modal(
        p,
        "close-confirm-modal",
        true,
        &s.t("closeConfirmTitle"),
        &s.t("closeDrawer"),
        |s: &mut State, _tx: &mut rune::Tx| {
            s.close_confirm = false;
        },
        body,
        Some(footer),
    )
}
