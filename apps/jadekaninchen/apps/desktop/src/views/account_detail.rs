//! Account detail page: basics, group & proactive policy, credentials and danger zone.

use super::account_detail_credentials::credentials_section;
use super::account_detail_policy::policy_section;
use crate::actions;
use crate::forms::DetailAnchor;
use crate::logic::account_detail::{account_detail_errors, DetailField, DetailFieldError};
use crate::logic::harness as harness_logic;
use crate::model::{default_api_base, AccountItem};
use crate::state::State;
use crate::theme::{
    self, Palette, RADIUS_FULL, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4, SPACE_5, SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Color, Cursor, El, ScrollSpec, Tx, TxHandler};

pub(super) fn field_error_text(
    s: &State,
    errors: &[DetailFieldError],
    field: DetailField,
) -> Option<String> {
    if !s.detail.show_errors {
        return None;
    }
    errors
        .iter()
        .find(|e| e.field == field)
        .map(|e| s.t(e.message_key))
}

fn anchor_slug(anchor: DetailAnchor) -> &'static str {
    match anchor {
        DetailAnchor::Base => "base",
        DetailAnchor::Policy => "policy",
        DetailAnchor::Credentials => "credentials",
    }
}

pub(crate) fn anchor_section_key(anchor: DetailAnchor) -> &'static str {
    match anchor {
        DetailAnchor::Base => "sec-base",
        DetailAnchor::Policy => "sec-policy",
        DetailAnchor::Credentials => "sec-credentials",
    }
}

/// Opens the active account's edit page scrolled to its keys, from any view.
pub(super) fn open_credentials(s: &mut State, tx: &mut Tx) {
    let id = s.active_account_id();
    actions::request_account_detail(s, &id);
    if s.pending_nav.is_some() {
        return;
    }
    s.detail_anchor = DetailAnchor::Credentials;
    tx.scroll_center_in_instant(
        "account-detail",
        anchor_section_key(DetailAnchor::Credentials),
    );
}

fn anchor_pill(p: &Palette, anchor: DetailAnchor, label: &str, active: bool) -> El {
    let (fill, border, ink) = if active {
        (p.accent_soft, p.accent.alpha(0.35), p.accent_text)
    } else {
        (Color::TRANSPARENT, p.border, p.text_secondary)
    };
    row()
        .key(format!("detail-anchor-{}", anchor_slug(anchor)))
        .role("button")
        .label(label)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .h(30.0)
        .px(SPACE_3)
        .center_y()
        .radius(RADIUS_FULL)
        .fill(fill)
        .border(1.0, border)
        .focus_ring(2.0, 2.0, p.focus)
        .hover_fill(if active { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .on_press(TxHandler::new(move |s: &mut State, tx: &mut Tx| {
            s.detail_anchor = anchor;
            tx.scroll_center_in_instant("account-detail", anchor_section_key(anchor));
        }))
        .child(
            text(label)
                .key("label")
                .font(theme::label())
                .color(ink)
                .a11y_hidden(),
        )
}

fn detail_header(s: &State, p: &Palette, account: &AccountItem, dirty: bool) -> El {
    let mut top_row = row()
        .key("detail-top-row")
        .w_full()
        .center_y()
        .gap(SPACE_3)
        .child(ui::button_with_icon(
            p,
            "detail-back",
            "arrow-left",
            &s.t("overviewBack"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _: &mut Tx| actions::request_detail_back(s),
        ))
        .child(el().key("detail-top-spacer").grow(1.0).shrink());
    if dirty {
        top_row = top_row.child(
            ui::badge(p, &s.t("settingsUnsaved"), BadgeTone::Warn).key("detail-dirty-badge"),
        );
    }
    let anchors = row()
        .key("detail-anchors")
        .role("navigation")
        .label(s.t("detailAnchorsLabel"))
        .w_full()
        .gap(SPACE_2)
        .children(DetailAnchor::ALL.into_iter().map(|anchor| {
            let label = s.t(anchor.label_key());
            anchor_pill(p, anchor, &label, s.detail_anchor == anchor)
        }));
    col()
        .key("detail-header")
        .w_full()
        .gap(SPACE_3)
        .child(top_row)
        .child(
            text(&account.label)
                .key("detail-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text)
                .wrap(),
        )
        .child(anchors)
}

fn read_only_field_value(
    p: &Palette,
    key: &str,
    value: &str,
    missing: bool,
    copy: Option<El>,
) -> El {
    let value_box = row()
        .key(format!("{key}-box"))
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(36.0)
        .px(SPACE_3)
        .center_y()
        .radius(RADIUS_MD)
        .fill(p.subtle)
        .border(1.0, p.border)
        .child(
            text(value)
                .key(format!("{key}-value"))
                .font(if missing {
                    theme::body()
                } else {
                    theme::mono()
                })
                .color(if missing {
                    p.text_tertiary
                } else {
                    p.code_text
                })
                .truncate(),
        );
    let mut result = row()
        .key(key)
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(value_box);
    if let Some(copy) = copy {
        result = result.child(copy);
    }
    result
}

fn base_section(
    s: &State,
    p: &Palette,
    account: &AccountItem,
    errors: &[DetailFieldError],
    overlays: &mut Vec<El>,
) -> El {
    let label_error = field_error_text(s, errors, DetailField::Label);
    let api_error = field_error_text(s, errors, DetailField::ApiBase);
    let label_field = ui::field(
        p,
        &s.t("accountName"),
        None,
        label_error.as_deref(),
        ui::text_input_control(
            p,
            "detail-label",
            &s.detail.label,
            |s: &mut State| &mut s.detail.label,
            &s.t("accountNamePlaceholder"),
            false,
            (),
        ),
    );

    let current_preset = s.detail.preset_id.trim().to_string();
    let mut preset_options: Vec<(String, String)> = s
        .presets
        .iter()
        .map(|preset| {
            let brand = harness_logic::normalize_brand(preset);
            let brand_name = harness_logic::brand_display_name(&brand);
            let base_label = if preset.name.eq_ignore_ascii_case(brand_name) {
                preset.name.clone()
            } else {
                format!("[{brand_name}] {}", preset.name)
            };
            let with_model = match preset
                .model
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty())
            {
                Some(model) => format!("{base_label} · {model}"),
                None => base_label,
            };
            let label = match s.harness_probes.get(&preset.id) {
                Some(probe) => {
                    let status = s.t(harness_logic::availability_label_key(
                        crate::logic::engine_status::probe_availability(probe),
                    ));
                    format!("{with_model} [{status}]")
                }
                None => with_model,
            };
            (preset.id.clone(), label)
        })
        .collect();
    if !current_preset.is_empty() && !preset_options.iter().any(|(id, _)| id == &current_preset) {
        preset_options.push((current_preset.clone(), current_preset.clone()));
    }
    let current_preset_label = preset_options
        .iter()
        .find(|(id, _)| id == &current_preset)
        .map(|(_, label)| label.clone())
        .unwrap_or_else(|| {
            if current_preset.is_empty() {
                s.t("none")
            } else {
                current_preset.clone()
            }
        });
    let preset_select = ui::select_field(
        p,
        "detail-preset-select",
        &current_preset_label,
        s.detail_preset_open,
        &preset_options,
        |s: &mut State, _: &mut Tx| s.detail_preset_open = !s.detail_preset_open,
        |s: &mut State, _: &mut Tx, id: &str| {
            s.detail.preset_id = id.to_string();
            s.detail.notice.clear();
        },
        |s: &mut State, _: &mut Tx| s.detail_preset_open = false,
        overlays,
    );
    let configure_target = current_preset.clone();
    let preset_row = row()
        .key("detail-preset-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(
            el().key("select-wrap")
                .grow(1.0)
                .min_w(0.0)
                .child(preset_select),
        )
        .child(ui::button(
            p,
            "detail-configure-harness",
            &s.t("detailConfigureHarness"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            !configure_target.is_empty(),
            move |s: &mut State, _: &mut Tx| {
                actions::open_harness_workbench(s, &configure_target);
            },
        ));
    let mut preset_block = col()
        .key("detail-preset-block")
        .w_full()
        .gap(SPACE_2)
        .child(ui::field(
            p,
            &s.t("accountPreset"),
            Some(&s.t("detailPresetHint")),
            None,
            preset_row,
        ));
    if account.runtime.running && current_preset != account.preset_id {
        preset_block = preset_block.child(
            row()
                .key("detail-hotswap-hint")
                .role("status")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .padding(SPACE_2)
                .radius(RADIUS_MD)
                .fill(p.warn_soft)
                .border(1.0, p.warn_border)
                .child(ui::icon_colored("info", 15.0, p.warn).key("icon"))
                .child(
                    text(s.t("detailHotSwapWarning"))
                        .key("text")
                        .font(theme::small())
                        .color(p.text)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                ),
        );
    }
    let preset_field = preset_block;

    let api_input = ui::text_input_control(
        p,
        "detail-api-base",
        &s.detail.api_base,
        |s: &mut State| &mut s.detail.api_base,
        default_api_base(),
        false,
        (),
    )
    .label(s.t("accountApiBase"));
    let api_row = row()
        .key("detail-api-base-row")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .child(api_input)
        .child(ui::copy_button(
            p,
            "detail-copy-api-base",
            &s.detail.api_base.text,
            &s.t("copy"),
            &s.t("copied"),
        ));
    let api_field = ui::field(
        p,
        &s.t("accountApiBase"),
        None,
        api_error.as_deref(),
        api_row,
    );

    let platform_id = account
        .runtime
        .platform_account_id
        .clone()
        .unwrap_or_default();
    let platform_missing = platform_id.is_empty();
    let platform_text = if platform_missing {
        s.t("detailPlatformMissing")
    } else {
        platform_id.clone()
    };
    let platform_copy = (!platform_missing).then(|| {
        ui::copy_button(
            p,
            "detail-copy-platform-id",
            &platform_id,
            &s.t("copy"),
            &s.t("copied"),
        )
    });
    let platform_field = ui::field(
        p,
        &s.t("platformId"),
        None,
        None,
        read_only_field_value(
            p,
            "detail-platform-id",
            &platform_text,
            platform_missing,
            platform_copy,
        ),
    );

    let preset_missing = account.preset_id.is_empty();
    let preset_id_value = if preset_missing {
        "—".to_string()
    } else {
        account.preset_id.clone()
    };
    let preset_id_field = ui::field(
        p,
        &s.t("detailPresetId"),
        None,
        None,
        read_only_field_value(
            p,
            "detail-preset-id",
            &preset_id_value,
            preset_missing,
            Some(ui::copy_button(
                p,
                "detail-copy-preset-id",
                &account.preset_id,
                &s.t("copy"),
                &s.t("copied"),
            )),
        ),
    );
    ui::card(
        p,
        "sec-base",
        Some(&s.t("detailSectionBase")),
        Some(&s.t("detailSectionBaseDesc")),
        Some(ui::state_badge(p, &account.runtime.sync_state)),
        vec![
            label_field,
            preset_field,
            api_field,
            platform_field,
            preset_id_field,
        ],
    )
}

fn save_bar(s: &State, p: &Palette) -> El {
    let busy_label = s.t("busy");
    let status_text = s.t("settingsUnsaved");
    let mut status = row()
        .key("detail-save-status")
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .center_y()
        .gap(SPACE_2)
        .child(
            el().key("dot")
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(p.warn)
                .a11y_hidden(),
        )
        .child(
            text(&status_text)
                .key("detail-unsaved-label")
                .font(theme::label())
                .color(p.text),
        );
    if !s.detail.notice.is_empty() {
        status = status.child(
            text(&s.detail.notice)
                .key("detail-save-bar-notice")
                .font(theme::small())
                .color(p.text_secondary)
                .grow(1.0)
                .shrink()
                .truncate(),
        );
    }
    let save_btn = if s.detail.saving {
        let spin =
            crate::ui::feedback::spinner_colored(14.0, p.text_inverse.alpha(0.35), p.text_inverse)
                .key("spinner");
        let label = text(&busy_label)
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden();
        ui::button_children(
            p,
            "detail-save",
            &busy_label,
            vec![spin, label],
            ButtonVariant::Primary,
            ButtonSize::Md,
            false,
            |s: &mut State, _: &mut Tx| actions::save_account_detail(s),
        )
    } else {
        ui::button(
            p,
            "detail-save",
            &s.t("save"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::save_account_detail(s),
        )
    };
    row()
        .key("detail-save-bar")
        .w_full()
        .h(56.0)
        .px(SPACE_4)
        .gap(SPACE_3)
        .center_y()
        .radius(RADIUS_LG)
        .fill(p.surface)
        .border(1.0, p.border)
        .shadow(0.0, 8.0, p.shadow)
        .sticky_bottom(0.0)
        .child(status)
        .child(ui::button(
            p,
            "detail-discard",
            &s.t("settingsDiscard"),
            ButtonVariant::Secondary,
            ButtonSize::Md,
            !s.detail.saving,
            |s: &mut State, _: &mut Tx| actions::discard_detail_draft(s),
        ))
        .child(save_btn)
}

pub fn account_detail_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let Some(account) = s.current_account() else {
        return col()
            .key("account-detail")
            .w_full()
            .h_full()
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .padding(SPACE_6)
            .child(
                text(s.t("viewEmptyNoAccount"))
                    .key("account-detail-empty")
                    .font(theme::body())
                    .color(p.text_secondary)
                    .wrap(),
            );
    };
    let proactive_cfg = s.proactive.as_ref().map(|resp| &resp.config);
    let drafts = s.detail.to_drafts(account, proactive_cfg);
    let errors = account_detail_errors(&drafts, proactive_cfg);
    let dirty = s.detail.is_dirty(account, proactive_cfg);

    let mut content = col()
        .key("account-detail-inner")
        .w_full()
        .max_w(900.0)
        .self_center()
        .padding(SPACE_6)
        .gap(SPACE_5)
        .child(detail_header(s, p, account, dirty));
    content = content
        .child(base_section(s, p, account, &errors, overlays))
        .child(policy_section(s, p, account, &errors))
        .child(credentials_section(s, p, account));

    if dirty || s.detail.saving {
        content = content.child(save_bar(s, p));
    } else if !s.detail.notice.is_empty() {
        content = content.child(
            text(&s.detail.notice)
                .key("detail-notice")
                .role("status")
                .font(theme::small())
                .color(p.success)
                .wrap(),
        );
    }
    if !s.detail.error.is_empty() {
        content = content.child(
            text(&s.detail.error)
                .key("detail-error")
                .role("alert")
                .font(theme::small())
                .color(p.danger)
                .wrap(),
        );
    }
    ui::scroll_bar_y(
        p,
        col()
            .key("account-detail")
            .role("region")
            .label(s.tf("detailPageLabel", &[("label", &account.label)]))
            .w_full()
            .h_full()
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .items_center()
            .child(content),
    )
}
