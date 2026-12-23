//! Credentials and danger-zone section of the account detail view.

use crate::actions;
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, El, TextEdit, Tx};

struct SecretLabels<'a> {
    replace: &'a str,
    cancel: &'a str,
    stored: &'a str,
    missing: &'a str,
    no_value: &'a str,
    placeholder: &'a str,
}

#[allow(clippy::too_many_arguments)]
fn secret_row<S: 'static>(
    p: &Palette,
    prefix: &str,
    name: &str,
    hint: &str,
    has_key: bool,
    replacing: bool,
    edit: &TextEdit,
    access: impl for<'a> Fn(&'a mut S) -> &'a mut TextEdit + 'static,
    on_replace: impl Fn(&mut S, &mut Tx) + 'static,
    on_cancel: impl Fn(&mut S, &mut Tx) + 'static,
    labels: &SecretLabels<'_>,
) -> El {
    let mut head = row()
        .key(format!("{prefix}-head"))
        .w_full()
        .center_y()
        .gap(SPACE_2)
        .child(text(name).key("name").font(theme::label()).color(p.text))
        .child(
            ui::badge(
                p,
                if has_key {
                    labels.stored
                } else {
                    labels.missing
                },
                if has_key {
                    BadgeTone::Success
                } else {
                    BadgeTone::Warn
                },
            )
            .key(format!("{prefix}-badge")),
        )
        .child(el().key("spacer").grow(1.0).shrink());
    if replacing {
        head = head.child(ui::button(
            p,
            &format!("{prefix}-cancel"),
            labels.cancel,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            on_cancel,
        ));
    } else {
        head = head.child(ui::button(
            p,
            &format!("{prefix}-replace"),
            labels.replace,
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            on_replace,
        ));
    }
    let mut body = col()
        .key(format!("{prefix}-row"))
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(p.surface)
        .border(1.0, p.border)
        .child(head);
    if replacing {
        body = body.child(
            ui::text_input_control::<S>(
                p,
                &format!("{prefix}-input"),
                edit,
                access,
                labels.placeholder,
                true,
                (),
            )
            .label(name),
        );
    } else {
        body = body.child(
            text(if has_key { hint } else { labels.no_value })
                .key(format!("{prefix}-hint"))
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    body
}

pub(super) fn credentials_section(s: &State, p: &Palette, account: &AccountItem) -> El {
    let replace_label = s.t("secretReplace");
    let cancel_label = s.t("secretCancelReplace");
    let stored_label = s.t("secretStored");
    let missing_label = s.t("secretMissing");
    let no_value_label = s.t("secretNoValueHint");
    let placeholder_label = s.t("secretNewPlaceholder");
    let labels = SecretLabels {
        replace: &replace_label,
        cancel: &cancel_label,
        stored: &stored_label,
        missing: &missing_label,
        no_value: &no_value_label,
        placeholder: &placeholder_label,
    };
    let account_key_row = secret_row::<State>(
        p,
        "detail-account-key",
        &s.t("accountKey"),
        &s.t("accountKeyHint"),
        account.has_account_key,
        s.detail.account_key_replacing,
        &s.detail.account_key,
        |s: &mut State| &mut s.detail.account_key,
        |s: &mut State, _: &mut Tx| {
            s.detail.account_key_replacing = true;
            s.detail.account_key.replace_text("");
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| {
            s.detail.account_key_replacing = false;
            s.detail.account_key.replace_text("");
        },
        &labels,
    );
    let llm_key_row = secret_row::<State>(
        p,
        "detail-llm-api-key",
        &s.t("llmApiKey"),
        &s.t("llmApiKeyHint"),
        account.has_llm_api_key,
        s.detail.llm_api_key_replacing,
        &s.detail.llm_api_key,
        |s: &mut State| &mut s.detail.llm_api_key,
        |s: &mut State, _: &mut Tx| {
            s.detail.llm_api_key_replacing = true;
            s.detail.llm_api_key.replace_text("");
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| {
            s.detail.llm_api_key_replacing = false;
            s.detail.llm_api_key.replace_text("");
        },
        &labels,
    );

    let confirm_message = s.tf("dangerRemoveConfirm", &[("label", &account.label)]);
    let danger_action = if s.detail.remove_confirm {
        ui::inline_confirm(
            p,
            &confirm_message,
            &s.t("dangerConfirmRemove"),
            &s.t("cancel"),
            true,
            s.detail.removing,
            |s: &mut State, _: &mut Tx| actions::remove_account(s),
            |s: &mut State, _: &mut Tx| {
                s.detail.remove_confirm = false;
                s.detail.remove_error.clear();
            },
        )
    } else {
        row()
            .key("detail-remove-actions")
            .w_full()
            .child(ui::button(
                p,
                "detail-remove-btn",
                &s.t("dangerRemove"),
                ButtonVariant::Danger,
                ButtonSize::Sm,
                true,
                |s: &mut State, _: &mut Tx| {
                    s.detail.remove_confirm = true;
                    s.detail.remove_error.clear();
                },
            ))
    };
    let mut danger_col = col()
        .key("detail-danger-zone")
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_4)
        .radius(RADIUS_MD)
        .fill(p.danger_soft)
        .border(1.0, p.danger_border)
        .child(
            text(s.t("dangerZoneTitle"))
                .key("detail-danger-title")
                .role("heading")
                .level(3)
                .font(theme::subheading())
                .color(p.danger),
        )
        .child(
            text(s.t("dangerZoneDesc"))
                .key("detail-danger-desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
        .child(danger_action);
    if !s.detail.remove_error.is_empty() {
        danger_col = danger_col.child(
            text(&s.detail.remove_error)
                .key("detail-remove-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    ui::card(
        p,
        "sec-credentials",
        Some(&s.t("detailSectionCredentials")),
        Some(&s.t("detailCredentialsDesc")),
        None,
        vec![account_key_row, llm_key_row, danger_col],
    )
}
