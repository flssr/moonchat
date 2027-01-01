//! Engine readiness warning banner shown on the account overview.

use crate::actions;
use crate::logic::engine_status::{self, EngineReadiness, EngineStatus};
use crate::model::AccountItem;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_MD, SPACE_2, SPACE_3};
use crate::ui::{self, ButtonSize, ButtonVariant};
use crate::views::connection::{
    localize_human_error, probe_remediation_error, remediation_actions,
};
use rune::{col, row, text, El, Tx};

pub(super) fn engine_warning_card(
    s: &State,
    p: &Palette,
    account: &AccountItem,
    status: &EngineStatus,
) -> El {
    let probe = s.harness_probes.get(&account.preset_id);
    let danger = status.readiness == EngineReadiness::Failed;
    let (bg, border, fg) = if danger {
        (p.danger_soft, p.danger_border, p.danger)
    } else {
        (p.warn_soft, p.warn_border, p.warn)
    };
    let localized_error = status
        .error
        .as_ref()
        .map(|error| localize_human_error(s, error));
    let title_key = match status.readiness {
        EngineReadiness::Unverified => "engineWarningUnverifiedTitle",
        EngineReadiness::Failed => "engineWarningFailedTitle",
        _ => "engineWarningNotReadyTitle",
    };
    let body = match status.readiness {
        EngineReadiness::Unverified => s.t("engineWarningUnverifiedBody"),
        EngineReadiness::Failed => localized_error
            .as_ref()
            .map(|error| {
                if error.suggestion.trim().is_empty() {
                    error.title.clone()
                } else {
                    format!("{} — {}", error.title, error.suggestion)
                }
            })
            .filter(|text| !text.trim().is_empty())
            .unwrap_or_else(|| s.t("engineWarningFailedBody")),
        _ => s.tf(
            "engineWarningNotReadyBody",
            &[("status", &s.t(engine_status::readiness_label_key(status)))],
        ),
    };
    let remediation_human =
        localized_error.or_else(|| probe.and_then(|report| probe_remediation_error(s, report)));
    let preset_id = account.preset_id.clone();
    let test_id = account.preset_id.clone();
    let testing = s.harness_testing.contains(&account.preset_id);
    let test_label = s.t(if testing { "busy" } else { "harnessTestBtn" });
    let mut tests_children = Vec::new();
    if testing {
        tests_children.push(ui::spinner(p, 13.0).key("spinner"));
    } else {
        tests_children.push(ui::icon_colored("zap", 13.0, p.text).key("icon"));
    }
    tests_children.push(
        text(test_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text)
            .a11y_hidden(),
    );
    let mut col_box = col()
        .key("overview-engine-warning")
        .role("status")
        .w_full()
        .gap(SPACE_2)
        .padding(SPACE_3)
        .radius(RADIUS_MD)
        .fill(bg)
        .border(1.0, border)
        .child(
            row()
                .w_full()
                .gap(SPACE_2)
                .items_start()
                .child(ui::icon_colored("alert", 16.0, fg).key("icon"))
                .child(
                    col()
                        .grow(1.0)
                        .shrink()
                        .gap(2.0)
                        .child(
                            text(s.t(title_key))
                                .key("title")
                                .font(theme::label())
                                .color(p.text)
                                .wrap(),
                        )
                        .child(
                            text(body)
                                .key("body")
                                .font(theme::small())
                                .color(p.text_secondary)
                                .wrap(),
                        ),
                ),
        );
    if let Some(human) = remediation_human.as_ref() {
        if let Some(rem) = remediation_actions(s, p, "overview-engine", human, &account.preset_id) {
            col_box = col_box.child(rem);
        }
    }
    let mut action_row = row()
        .key("overview-engine-actions")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .child(ui::button_children(
            p,
            "overview-engine-test",
            &test_label,
            tests_children,
            ButtonVariant::Primary,
            ButtonSize::Sm,
            !testing,
            move |s: &mut State, _tx: &mut Tx| {
                actions::test_harness(s, &test_id, false, false);
            },
        ));
    if remediation_human.is_none() {
        action_row = action_row.child(ui::button(
            p,
            "overview-engine-open-harness",
            &s.t("harnessOpenSettings"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            move |s: &mut State, _tx: &mut Tx| {
                actions::open_harness_workbench(s, &preset_id);
            },
        ));
    }
    col_box.child(action_row)
}
