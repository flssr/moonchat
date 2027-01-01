//! Activation checklist card for the account overview view.

use crate::actions;
use crate::format::{format_datetime, format_number};
use crate::logic::engine_status;
use crate::logic::harness as harness_logic;
use crate::logic::onboarding::{
    activation_complete, checklist_storage_key, derive_activation_checklist,
    derive_first_reply_stage, ActivationItemId, ActivationState, FirstReplyStage,
};
use crate::model::{AccountItem, HumanError};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_3};
use crate::ui::{self, ButtonSize, ButtonVariant};
use crate::views::account_detail::open_credentials;
use crate::views::connection::{
    localize_human_error, probe_remediation_error, remediation_actions,
};
use rune::{col, el, row, text, Color, Cursor, El, Tx};

fn item_slug(id: ActivationItemId) -> &'static str {
    match id {
        ActivationItemId::Key => "key",
        ActivationItemId::Harness => "harness",
        ActivationItemId::Connection => "connection",
        ActivationItemId::Message => "message",
    }
}

fn message_actions_row(s: &State, p: &Palette, account: &AccountItem) -> El {
    let test_preset = account.preset_id.clone();
    let target_preset = account.preset_id.clone();
    let testing = s.harness_testing.contains(&account.preset_id);
    let test_label = s.t(if testing { "busy" } else { "harnessTestBtn" });
    let mut test_children = Vec::new();
    if testing {
        test_children.push(ui::spinner(p, 13.0).key("spinner"));
    } else {
        test_children.push(ui::icon_colored("zap", 13.0, p.text).key("icon"));
    }
    test_children.push(
        text(&test_label)
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
    );
    row()
        .key("checklist-message-actions")
        .w_full()
        .gap(6.0)
        .flex_wrap()
        .child(ui::button_children(
            p,
            "checklist-message-test",
            &test_label,
            test_children,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !testing,
            move |s: &mut State, _tx: &mut Tx| {
                actions::test_harness(s, &test_preset, false, false);
            },
        ))
        .child(ui::button(
            p,
            "checklist-message-open-harness",
            &s.t("harnessOpenSettings"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                actions::open_harness_workbench(s, &target_preset);
            },
        ))
        .child(ui::button(
            p,
            "checklist-message-logs",
            &s.t("errorLogs"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
        ))
}

pub(super) fn checklist_card(s: &State, p: &Palette, account: &AccountItem) -> Option<El> {
    let storage_key = checklist_storage_key(&account.id);
    if s.checklist_dismissed.contains(&account.id)
        || actions::ui_state_get(&storage_key).as_deref() == Some("1")
    {
        return None;
    }
    let fallback: Option<HumanError> = s
        .created_start_error
        .as_ref()
        .filter(|(id, _)| id.as_str() == account.id.as_str())
        .map(|(_, human)| localize_human_error(s, human));
    let harness_probe = s.harness_probes.get(&account.preset_id);
    let items = derive_activation_checklist(
        account,
        s.conversations.len(),
        fallback.as_ref(),
        harness_probe,
    );
    let complete = activation_complete(&items);
    let done_count = items
        .iter()
        .filter(|item| item.state == ActivationState::Done)
        .count();
    let default_expanded = items
        .iter()
        .find(|item| item.state == ActivationState::Failed)
        .map(|item| item_slug(item.id).to_string())
        .unwrap_or_default();
    let expanded = s
        .checklist_expanded
        .clone()
        .unwrap_or_else(|| default_expanded.clone());
    let localized_runtime_error = account
        .runtime
        .human_error
        .as_ref()
        .map(|human| localize_human_error(s, human));
    let engine = engine_status::derive_engine_status(account, harness_probe, fallback.as_ref());
    let first_reply_stage = derive_first_reply_stage(account, fallback.as_ref(), harness_probe);
    let localized_probe_error: Option<HumanError> = harness_probe
        .and_then(|probe| probe.verification.as_ref())
        .and_then(|verification| verification.error.as_ref())
        .map(|error| localize_human_error(s, error));
    let localized_engine_error = engine
        .error
        .as_ref()
        .map(|error| localize_human_error(s, error));
    let harness_error_human: Option<HumanError> = localized_runtime_error
        .clone()
        .filter(|human| human.category == "harness" || human.brand.is_some())
        .or_else(|| {
            fallback
                .as_ref()
                .filter(|human| human.category == "harness" || human.brand.is_some())
                .cloned()
        })
        .or_else(|| localized_probe_error.clone())
        .or_else(|| localized_engine_error.clone())
        .or_else(|| harness_probe.and_then(|probe| probe_remediation_error(s, probe)));
    let key_error = account
        .runtime
        .human_error
        .as_ref()
        .or(fallback.as_ref())
        .is_some_and(|human| human.category == "auth");
    let account_id = account.id.clone();
    let dismiss_key = storage_key.clone();
    let dismiss_account = account.id.clone();

    let mut right = row().key("checklist-right").gap(8.0).center_y().child(
        text(s.tf(
            "checklistProgress",
            &[
                ("done", &done_count.to_string()),
                ("total", &items.len().to_string()),
            ],
        ))
        .key("checklist-progress")
        .font(theme::small())
        .color(p.text_secondary),
    );
    if complete {
        right = right.child(ui::button(
            p,
            "checklist-dismiss",
            &s.t("checklistDismiss"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                s.checklist_dismissed.insert(dismiss_account.clone());
                actions::ui_state_set(&dismiss_key, "1");
            },
        ));
    }

    let mut children = Vec::new();
    for item in &items {
        let id_slug = item_slug(item.id);
        let title = match item.id {
            ActivationItemId::Key => s.t("checklistKeyTitle"),
            ActivationItemId::Harness => s.t("checklistHarnessTitle"),
            ActivationItemId::Connection => s.t("checklistConnectionTitle"),
            ActivationItemId::Message => s.t("checklistMessageTitle"),
        };
        let state_label = if item.id == ActivationItemId::Message {
            match item.state {
                ActivationState::Done => s.t(if first_reply_stage == FirstReplyStage::Replied {
                    "checklistMessageStateReplied"
                } else {
                    "checklistStateDone"
                }),
                ActivationState::Failed => match first_reply_stage {
                    FirstReplyStage::Failed => s.t("checklistMessageStateFailed"),
                    FirstReplyStage::Silent => s.t("checklistMessageStateSilent"),
                    _ => s.t("checklistStateFailed"),
                },
                ActivationState::Pending => match first_reply_stage {
                    FirstReplyStage::Waiting => s.t("checklistMessageStateWaiting"),
                    FirstReplyStage::Received => s.t("checklistMessageStateReceived"),
                    FirstReplyStage::Processing => s.t("checklistMessageStateProcessing"),
                    _ => s.t("checklistStatePending"),
                },
            }
        } else {
            match item.state {
                ActivationState::Done => s.t("checklistStateDone"),
                ActivationState::Failed => s.t("checklistStateFailed"),
                ActivationState::Pending => s.t("checklistStatePending"),
            }
        };
        let state_color = match item.state {
            ActivationState::Done => p.success,
            ActivationState::Failed => p.danger,
            ActivationState::Pending => p.text_secondary,
        };
        let message_processing = item.id == ActivationItemId::Message
            && item.state == ActivationState::Pending
            && first_reply_stage == FirstReplyStage::Processing;
        let status_icon = if message_processing {
            ui::spinner(p, 14.0).key("status-icon")
        } else {
            match item.state {
                ActivationState::Done => {
                    ui::icon_colored("check-circle", 16.0, p.success).key("status-icon")
                }
                ActivationState::Failed => {
                    ui::icon_colored("alert", 16.0, p.danger).key("status-icon")
                }
                ActivationState::Pending => el()
                    .key("status-icon")
                    .size(14.0, 14.0)
                    .radius(7.0)
                    .border(1.5, p.border_strong)
                    .a11y_hidden(),
            }
        };
        let is_open = expanded == id_slug;
        let id_slug_owned = id_slug.to_string();
        let default_expanded_press = default_expanded.clone();
        let toggle_row = row()
            .key(format!("checklist-row-{id_slug}"))
            .role("button")
            .label(title.clone())
            .expanded(is_open)
            .focusable(true)
            .focus_on_press()
            .press_on_return()
            .cursor(Cursor::Pointer)
            .w_full()
            .h(34.0)
            .px(8.0)
            .gap(10.0)
            .center_y()
            .radius(RADIUS_MD)
            .fill(Color::TRANSPARENT)
            .hover_fill(p.hover)
            .press_fill(p.active)
            .focus_ring(2.0, 2.0, p.focus)
            .on_press(move |s: &mut State, _tx: &mut Tx| {
                let current = s
                    .checklist_expanded
                    .clone()
                    .unwrap_or_else(|| default_expanded_press.clone());
                s.checklist_expanded = Some(if current == id_slug_owned {
                    String::new()
                } else {
                    id_slug_owned.clone()
                });
            })
            .child(status_icon)
            .child(
                text(title)
                    .key("title")
                    .font(theme::label())
                    .color(p.text)
                    .grow(1.0)
                    .shrink()
                    .truncate()
                    .a11y_hidden(),
            )
            .child(
                text(state_label)
                    .key("state")
                    .font(theme::small())
                    .color(state_color)
                    .a11y_hidden(),
            )
            .child(
                ui::icon_colored(
                    if is_open {
                        "chevron-up"
                    } else {
                        "chevron-down"
                    },
                    14.0,
                    p.text_tertiary,
                )
                .key("chevron"),
            );

        let mut item_col = col()
            .key(format!("checklist-item-{id_slug}"))
            .w_full()
            .gap(0.0)
            .child(toggle_row);
        if is_open {
            let mut detail = col()
                .key(format!("checklist-detail-{id_slug}"))
                .w_full()
                .gap(8.0)
                .pl(34.0)
                .pr(8.0)
                .pb(8.0);
            match item.id {
                ActivationItemId::Key => {
                    detail = detail.child(
                        text(s.t("checklistKeyDetail"))
                            .key("key-detail")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .wrap(),
                    );
                    if item.state == ActivationState::Failed {
                        detail = detail.child(
                            text(s.t("checklistKeyMissing"))
                                .key("key-missing")
                                .role("alert")
                                .font(theme::small())
                                .color(p.danger)
                                .wrap(),
                        );
                    }
                }
                ActivationItemId::Harness => {
                    let avail = harness_probe
                        .map(engine_status::probe_availability)
                        .unwrap_or("unknown");
                    let detail_line = match item.state {
                        ActivationState::Done => {
                            if engine.observed_reply
                                && !engine_status::harness_probe_verified(harness_probe)
                            {
                                s.t("checklistHarnessObservedDetail")
                            } else {
                                s.t("checklistHarnessDetail")
                            }
                        }
                        ActivationState::Pending => s.t("checklistHarnessPending"),
                        ActivationState::Failed => {
                            let status_label = s.t(harness_logic::availability_label_key(avail));
                            s.tf("checklistHarnessFailed", &[("status", &status_label)])
                        }
                    };
                    detail = detail.child(
                        text(detail_line)
                            .key("harness-detail")
                            .font(theme::small())
                            .color(if item.state == ActivationState::Failed {
                                p.danger
                            } else {
                                p.text_secondary
                            })
                            .wrap(),
                    );
                    if item.state != ActivationState::Done {
                        if let Some(human) = harness_error_human.as_ref() {
                            if !human.title.trim().is_empty() {
                                detail = detail.child(
                                    text(human.title.clone())
                                        .key("harness-error-title")
                                        .font(theme::small())
                                        .color(p.danger)
                                        .wrap_anywhere(),
                                );
                            }
                            if !human.suggestion.trim().is_empty() {
                                detail = detail.child(
                                    text(human.suggestion.clone())
                                        .key("harness-error-suggestion")
                                        .font(theme::small())
                                        .color(p.text_secondary)
                                        .wrap_anywhere(),
                                );
                            }
                            if let Some(rem) = remediation_actions(
                                s,
                                p,
                                "checklist-error",
                                human,
                                &account.preset_id,
                            ) {
                                detail = detail.child(rem);
                            }
                        }
                        let target_preset = account.preset_id.clone();
                        let test_preset = account.preset_id.clone();
                        let testing = s.harness_testing.contains(&account.preset_id);
                        let test_label = s.t(if testing { "busy" } else { "harnessTestBtn" });
                        let mut test_children = Vec::new();
                        if testing {
                            test_children.push(ui::spinner(p, 13.0).key("spinner"));
                        } else {
                            test_children.push(ui::icon_colored("zap", 13.0, p.text).key("icon"));
                        }
                        test_children.push(
                            text(&test_label)
                                .key("label")
                                .font(theme::label())
                                .color(p.text)
                                .a11y_hidden(),
                        );
                        detail = detail.child(
                            row()
                                .key("checklist-harness-actions")
                                .w_full()
                                .gap(6.0)
                                .flex_wrap()
                                .child(ui::button_children(
                                    p,
                                    "checklist-harness-test",
                                    &test_label,
                                    test_children,
                                    ButtonVariant::Primary,
                                    ButtonSize::Sm,
                                    !testing,
                                    move |s: &mut State, _tx: &mut Tx| {
                                        actions::test_harness(s, &test_preset, false, false);
                                    },
                                ))
                                .child(ui::button(
                                    p,
                                    "checklist-open-harness",
                                    &s.t("harnessOpenSettings"),
                                    ButtonVariant::Secondary,
                                    ButtonSize::Sm,
                                    true,
                                    move |s: &mut State, _tx: &mut Tx| {
                                        actions::open_harness_workbench(s, &target_preset);
                                    },
                                )),
                        );
                    }
                }
                ActivationItemId::Connection => {
                    let sync_state = item.sync_state.clone().unwrap_or_default();
                    let display_title = localized_runtime_error
                        .as_ref()
                        .map(|human| human.title.clone())
                        .filter(|title| !title.trim().is_empty())
                        .or_else(|| {
                            item.error_title
                                .clone()
                                .filter(|title| !title.trim().is_empty())
                        })
                        .unwrap_or_default();
                    let status_line = if !display_title.is_empty() {
                        s.tf(
                            "checklistConnectionFailedDetail",
                            &[
                                ("label", &s.t("checklistConnectionFailed")),
                                ("detail", &display_title),
                            ],
                        )
                    } else if item.state == ActivationState::Done {
                        s.t("checklistConnectionDetail")
                    } else {
                        s.t("checklistConnectionPending")
                    };
                    let mut status_meta = row()
                        .key("checklist-connection-meta")
                        .gap(8.0)
                        .center_y()
                        .flex_wrap();
                    if !sync_state.trim().is_empty() {
                        status_meta = status_meta
                            .child(ui::state_badge(p, &sync_state).key("checklist-state-badge"));
                    }
                    status_meta = status_meta.child(
                        text(status_line)
                            .key("status")
                            .font(theme::small())
                            .color(p.text_secondary)
                            .wrap(),
                    );
                    detail = detail.child(status_meta);
                    if !display_title.is_empty() {
                        let raw = localized_runtime_error
                            .as_ref()
                            .map(|human| human.raw.clone())
                            .filter(|raw| !raw.trim().is_empty())
                            .or_else(|| item.error_raw.clone())
                            .unwrap_or_default();
                        let mut error_box = col()
                            .key("checklist-error")
                            .role("alert")
                            .w_full()
                            .gap(4.0)
                            .padding(SPACE_3)
                            .radius(RADIUS_MD)
                            .fill(p.danger_soft)
                            .border(1.0, p.danger_border)
                            .child(
                                text(display_title.clone())
                                    .key("error-title")
                                    .font(theme::subheading())
                                    .color(p.danger)
                                    .wrap_anywhere(),
                            );
                        if let Some(suggestion) = localized_runtime_error
                            .as_ref()
                            .map(|human| human.suggestion.clone())
                            .filter(|text| !text.trim().is_empty())
                        {
                            error_box = error_box.child(
                                text(suggestion)
                                    .key("error-suggestion")
                                    .font(theme::small())
                                    .color(p.text_secondary)
                                    .wrap_anywhere(),
                            );
                        }
                        if !raw.trim().is_empty() {
                            error_box = error_box.child(
                                text(raw)
                                    .key("error-raw")
                                    .font(theme::mono_small())
                                    .color(p.text_secondary)
                                    .wrap_anywhere(),
                            );
                        }
                        if let Some(human) = localized_runtime_error.as_ref().or(fallback.as_ref())
                        {
                            if let Some(rem) = remediation_actions(
                                s,
                                p,
                                "checklist-error",
                                human,
                                &account.preset_id,
                            ) {
                                error_box = error_box.child(rem);
                            }
                        }
                        detail = detail.child(error_box);
                    }
                    let retrying = s.connection_busy == "restart" || s.retry_busy;
                    let retry_id = account_id.clone();
                    let fg = p.text_inverse;
                    let mut retry_children = Vec::new();
                    if retrying {
                        retry_children.push(ui::spinner(p, 13.0).key("spinner"));
                    } else {
                        retry_children.push(ui::icon_colored("refresh", 13.0, fg).key("icon"));
                    }
                    retry_children.push(
                        text(s.t("errorRetry"))
                            .key("label")
                            .font(theme::label())
                            .color(fg)
                            .a11y_hidden(),
                    );
                    detail = detail.child(
                        row()
                            .key("checklist-actions")
                            .w_full()
                            .gap(6.0)
                            .flex_wrap()
                            .child(ui::button_children(
                                p,
                                "checklist-retry",
                                &s.t("errorRetry"),
                                retry_children,
                                ButtonVariant::Primary,
                                ButtonSize::Sm,
                                !retrying,
                                move |s: &mut State, _tx: &mut Tx| {
                                    if s.status.is_none() || s.api_error.is_some() {
                                        actions::refresh_all(s);
                                    } else {
                                        actions::start_connection_action(s, &retry_id, "restart");
                                    }
                                },
                            ))
                            .child(ui::button(
                                p,
                                "checklist-logs",
                                &s.t("errorLogs"),
                                ButtonVariant::Secondary,
                                ButtonSize::Sm,
                                true,
                                |s: &mut State, _tx: &mut Tx| actions::open_logs_for_error(s),
                            ))
                            .child(ui::button(
                                p,
                                "checklist-edit",
                                &s.t("checklistEdit"),
                                ButtonVariant::Secondary,
                                ButtonSize::Sm,
                                true,
                                move |s: &mut State, tx: &mut Tx| {
                                    if key_error {
                                        open_credentials(s, tx);
                                    } else {
                                        actions::open_detail(s, crate::forms::DetailAnchor::Base);
                                    }
                                },
                            )),
                    );
                }
                ActivationItemId::Message => {
                    let inbound = item.inbound_count.unwrap_or(0);
                    match first_reply_stage {
                        FirstReplyStage::Replied => {
                            let mut line = s.tf(
                                "checklistMessageDetail",
                                &[
                                    (
                                        "conversations",
                                        &format_number(
                                            item.conversation_count.unwrap_or(0) as f64,
                                            s.locale,
                                        ),
                                    ),
                                    (
                                        "messages",
                                        &format_number(
                                            item.message_count.unwrap_or(0) as f64,
                                            s.locale,
                                        ),
                                    ),
                                ],
                            );
                            if let Some(at) = account
                                .runtime
                                .first_reply_at
                                .as_deref()
                                .filter(|value| !value.trim().is_empty())
                            {
                                line = format!(
                                    "{line} · {}",
                                    s.tf(
                                        "checklistMessageRepliedAt",
                                        &[("time", &format_datetime(at, s.locale))],
                                    )
                                );
                            }
                            detail = detail.child(
                                text(line)
                                    .key("message-detail")
                                    .font(theme::small())
                                    .color(p.text_secondary)
                                    .wrap(),
                            );
                        }
                        FirstReplyStage::Waiting => {
                            detail = detail.child(
                                text(s.t("checklistMessagePending"))
                                    .key("message-detail")
                                    .font(theme::small())
                                    .color(p.text_secondary)
                                    .wrap(),
                            );
                            if inbound > 0 {
                                detail = detail.child(
                                    text(s.t("checklistMessageFilteredHint"))
                                        .key("message-filtered-hint")
                                        .font(theme::small())
                                        .color(p.text_tertiary)
                                        .wrap(),
                                );
                            }
                        }
                        FirstReplyStage::Received => {
                            detail = detail.child(
                                text(s.t("checklistMessageReceived"))
                                    .key("message-detail")
                                    .font(theme::small())
                                    .color(p.text_secondary)
                                    .wrap(),
                            );
                        }
                        FirstReplyStage::Processing => {
                            detail = detail.child(
                                row()
                                    .key("message-detail")
                                    .role("status")
                                    .w_full()
                                    .gap(6.0)
                                    .center_y()
                                    .child(ui::spinner(p, 14.0).key("spinner"))
                                    .child(
                                        text(s.t("checklistMessageProcessing"))
                                            .key("text")
                                            .font(theme::small())
                                            .color(p.text_secondary)
                                            .grow(1.0)
                                            .shrink()
                                            .wrap(),
                                    ),
                            );
                        }
                        FirstReplyStage::Silent => {
                            detail = detail.child(
                                text(s.t("checklistMessageSilent"))
                                    .key("message-detail")
                                    .font(theme::small())
                                    .color(p.danger)
                                    .wrap(),
                            );
                            detail = detail.child(message_actions_row(s, p, account));
                        }
                        FirstReplyStage::Failed => {
                            let human = localized_runtime_error
                                .clone()
                                .or_else(|| fallback.clone())
                                .or_else(|| localized_probe_error.clone())
                                .or_else(|| localized_engine_error.clone());
                            let mut error_box = col()
                                .key("checklist-message-error")
                                .role("alert")
                                .w_full()
                                .gap(4.0)
                                .padding(SPACE_3)
                                .radius(RADIUS_MD)
                                .fill(p.danger_soft)
                                .border(1.0, p.danger_border);
                            let title = human
                                .as_ref()
                                .map(|error| error.title.clone())
                                .filter(|title| !title.trim().is_empty())
                                .unwrap_or_else(|| s.t("checklistMessageFailedTitle"));
                            error_box = error_box.child(
                                text(title)
                                    .key("error-title")
                                    .font(theme::subheading())
                                    .color(p.danger)
                                    .wrap_anywhere(),
                            );
                            if let Some(error) = human.as_ref() {
                                if !error.suggestion.trim().is_empty() {
                                    error_box = error_box.child(
                                        text(error.suggestion.clone())
                                            .key("error-suggestion")
                                            .font(theme::small())
                                            .color(p.text_secondary)
                                            .wrap_anywhere(),
                                    );
                                }
                                if !error.raw.trim().is_empty() {
                                    error_box = error_box.child(
                                        text(error.raw.clone())
                                            .key("error-raw")
                                            .font(theme::mono_small())
                                            .color(p.text_secondary)
                                            .wrap_anywhere(),
                                    );
                                }
                                if let Some(rem) = remediation_actions(
                                    s,
                                    p,
                                    "checklist-message",
                                    error,
                                    &account.preset_id,
                                ) {
                                    error_box = error_box.child(rem);
                                }
                            }
                            detail = detail.child(error_box);
                            detail = detail.child(message_actions_row(s, p, account));
                        }
                    }
                }
            }
            item_col = item_col.child(detail);
        }
        children.push(item_col);
    }

    Some(ui::card(
        p,
        "checklist",
        Some(&s.t("checklistTitle")),
        None,
        Some(right),
        children,
    ))
}
