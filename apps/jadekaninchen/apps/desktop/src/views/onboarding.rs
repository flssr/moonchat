//! First-run onboarding page and the add-account dialog.

use super::onboarding_steps::{credentials_step, review_step, runtime_step};
use crate::actions;
use crate::i18n::Locale;
use crate::logic::onboarding::credential_errors;
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, El, Key, KeyEvent, ScrollSpec, Tx};

fn step_meta(s: &State, step: u8) -> (String, String) {
    match step {
        1 => (s.t("onboardingStep1Title"), s.t("onboardingStep1Desc")),
        2 => (s.t("onboardingStep2Title"), s.t("onboardingStep2Desc")),
        _ => (s.t("onboardingStep3Title"), s.t("onboardingStep3Desc")),
    }
}

fn step_rail(p: &Palette, s: &State, step_count: u8, step: u8) -> El {
    let mut rail = col()
        .key("onboarding-rail")
        .w(216.0)
        .shrink()
        .padding(SPACE_4)
        .gap(SPACE_4)
        .fill(p.surface)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.border);
    for number in 1..=step_count {
        let (title, desc) = step_meta(s, number);
        let done = number < step;
        let current = number == step;
        let circle = if done {
            el().key("index")
                .size(24.0, 24.0)
                .center()
                .radius(12.0)
                .fill(p.accent_soft)
                .border(1.0, p.accent.alpha(0.4))
                .child(ui::icon_colored("check", 12.0, p.accent).key("check"))
        } else {
            el().key("index")
                .size(24.0, 24.0)
                .center()
                .radius(12.0)
                .fill(if current { p.accent } else { p.surface })
                .border(1.0, if current { p.accent } else { p.border_strong })
                .child(
                    text(number.to_string())
                        .key("number")
                        .font(theme::caption())
                        .color(if current {
                            p.text_inverse
                        } else {
                            p.text_tertiary
                        })
                        .a11y_hidden(),
                )
        };
        let item = row()
            .key(format!("onboarding-step-{number}"))
            .role("listitem")
            .label(format!("{title}: {desc}"))
            .w_full()
            .gap(10.0)
            .items_start()
            .child(circle)
            .child(
                col()
                    .key("text")
                    .grow(1.0)
                    .shrink()
                    .gap(2.0)
                    .child(
                        text(title)
                            .key("title")
                            .font(if current {
                                theme::subheading()
                            } else {
                                theme::label()
                            })
                            .color(if current || done {
                                p.text
                            } else {
                                p.text_secondary
                            })
                            .wrap()
                            .a11y_hidden(),
                    )
                    .child(
                        text(desc)
                            .key("desc")
                            .font(theme::small())
                            .color(p.text_tertiary)
                            .wrap()
                            .a11y_hidden(),
                    ),
            );
        rail = rail.child(item);
    }
    rail
}

fn step_heading(s: &State) -> (String, String) {
    if s.onboarding.is_review() {
        (s.t("onboardingReviewTitle"), s.t("onboardingReviewDesc"))
    } else if s.onboarding.step == 1 {
        (
            s.t("onboardingCredentialsTitle"),
            s.t("onboardingCredentialsDesc"),
        )
    } else {
        (s.t("onboardingRuntimeTitle"), s.t("onboardingRuntimeDesc"))
    }
}

fn step_body(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    if s.onboarding.step == 1 {
        credentials_step(s, p, &credential_errors(&s.onboarding.to_draft()))
    } else if s.onboarding.is_review() {
        review_step(s, p)
    } else {
        runtime_step(s, p, overlays)
    }
}

fn submit_error(s: &State, p: &Palette) -> Option<El> {
    if s.onboarding.submit_error.trim().is_empty() {
        return None;
    }
    Some(
        row()
            .key("onboarding-submit-error")
            .role("alert")
            .w_full()
            .gap(8.0)
            .items_start()
            .padding(SPACE_3)
            .radius(RADIUS_MD)
            .fill(p.danger_soft)
            .border(1.0, p.danger_border)
            .child(ui::icon_colored("alert", 16.0, p.danger).key("icon"))
            .child(
                text(s.onboarding.submit_error.clone())
                    .key("message")
                    .font(theme::small())
                    .color(p.danger)
                    .grow(1.0)
                    .shrink()
                    .wrap_anywhere(),
            ),
    )
}

fn unready_harness_confirm(s: &State, p: &Palette) -> El {
    let selected_id = actions::selected_onboarding_preset_id(s);
    let brand_name = s
        .presets
        .iter()
        .find(|p| p.id == selected_id)
        .map(|p| {
            if !p.name.trim().is_empty() {
                p.name.clone()
            } else {
                crate::logic::harness::brand_display_name(&crate::logic::harness::normalize_brand(
                    p,
                ))
                .to_string()
            }
        })
        .unwrap_or(selected_id);
    ui::inline_confirm(
        p,
        &s.tf("onboardingUnreadyConfirm", &[("brand", &brand_name)]),
        &s.t("onboardingUnreadyProceed"),
        &s.t("onboardingUnreadyFix"),
        false,
        s.onboarding.submitting,
        |s: &mut State, _tx: &mut Tx| actions::onboarding_submit_confirmed(s),
        |s: &mut State, tx: &mut Tx| {
            s.onboarding.confirm_unready_harness = false;
            if s.onboarding.is_review() {
                actions::onboarding_back(s);
            } else {
                tx.scroll_center_in_instant("quick-add-scroll", "onboarding-quick-check");
            }
        },
    )
}

fn wizard_footer(s: &State, p: &Palette) -> El {
    if s.onboarding.confirm_unready_harness && s.onboarding.is_submit_step() {
        return unready_harness_confirm(s, p);
    }
    let submitting = s.onboarding.submitting;
    let is_submit = s.onboarding.is_submit_step();
    let back = if s.quick_add_open && s.onboarding.step == 1 {
        ui::button(
            p,
            "quick-add-cancel",
            &s.t("cancel"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::request_close_quick_add(s),
        )
    } else {
        ui::button_with_icon(
            p,
            "onboarding-back",
            "arrow-left",
            &s.t("onboardingPrev"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            s.onboarding.step > 1 && !submitting,
            |s: &mut State, _tx: &mut Tx| actions::onboarding_back(s),
        )
    };
    let primary_label = s.t(if is_submit {
        "onboardingFinish"
    } else {
        "onboardingNext"
    });
    let mut primary_children = Vec::new();
    if submitting {
        primary_children.push(ui::spinner(p, 14.0).key("spinner"));
    }
    primary_children.push(
        text(primary_label.clone())
            .key("label")
            .font(theme::label())
            .color(p.text_inverse)
            .a11y_hidden(),
    );
    let primary = ui::button_children(
        p,
        "onboarding-primary",
        &primary_label,
        primary_children,
        ButtonVariant::Primary,
        ButtonSize::Sm,
        !submitting,
        move |s: &mut State, _tx: &mut Tx| {
            if is_submit {
                actions::onboarding_submit(s);
            } else {
                let _ = actions::onboarding_next(s);
            }
        },
    );
    row()
        .key("onboarding-footer")
        .w_full()
        .gap(SPACE_2)
        .justify_between()
        .items_center()
        .child(back)
        .child(primary)
}

fn heading_block(p: &Palette, title: String, desc: String, level: u32) -> El {
    col()
        .key("onboarding-heading")
        .grow(1.0)
        .shrink()
        .gap(4.0)
        .child(
            text(title)
                .key("title")
                .role("heading")
                .level(level)
                .font(if level == 2 {
                    theme::title()
                } else {
                    theme::subheading()
                })
                .color(p.text)
                .wrap(),
        )
        .child(
            text(desc)
                .key("desc")
                .font(theme::small())
                .color(p.text_secondary)
                .wrap(),
        )
}

/// Add-account dialog: the wizard's credential and run-mode steps over the current view.
pub fn quick_add_dialog(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let (heading, subheading) = step_heading(s);
    let progress = format!("{}/{}", s.onboarding.step, s.onboarding.step_count());
    let mut body = col()
        .key("quick-add-body")
        .w_full()
        .gap(SPACE_4)
        .child(
            row()
                .key("quick-add-step")
                .w_full()
                .gap(SPACE_3)
                .items_start()
                .child(heading_block(p, heading, subheading, 3))
                .child(ui::badge(p, &progress, ui::BadgeTone::Neutral).key("quick-add-progress")),
        )
        .child(step_body(s, p, overlays));
    if let Some(error) = submit_error(s, p) {
        body = body.child(error);
    }
    let footer = if s.onboarding.confirm_close {
        ui::inline_confirm(
            p,
            &s.t("quickAddDiscardConfirm"),
            &s.t("presetDiscardLeave"),
            &s.t("presetDiscardStay"),
            false,
            false,
            |s: &mut State, _tx: &mut Tx| actions::close_quick_add(s),
            |s: &mut State, _tx: &mut Tx| s.onboarding.confirm_close = false,
        )
    } else {
        wizard_footer(s, p)
    };
    ui::form_modal(
        p,
        "quick-add",
        &s.t("quickAddTitle"),
        &s.t("closeDrawer"),
        560.0,
        |s: &mut State, _tx: &mut Tx| actions::request_close_quick_add(s),
        body,
        footer,
    )
}

/// Full-page first-run wizard, shown while no account exists.
pub fn onboarding_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let (heading, subheading) = step_heading(s);
    let locale_options: Vec<(String, String)> = Locale::ALL
        .iter()
        .map(|locale| (locale.code().to_string(), locale.label().to_string()))
        .collect();
    let locale_select = ui::select_field(
        p,
        "onboarding-locale",
        s.locale.label(),
        s.onboarding_locale_open,
        &locale_options,
        |s: &mut State, _tx: &mut Tx| {
            s.onboarding_locale_open = !s.onboarding_locale_open;
        },
        |s: &mut State, _tx: &mut Tx, code: &str| {
            s.onboarding_locale_open = false;
            if let Some(locale) = Locale::from_code(code) {
                actions::select_locale(s, locale);
            }
        },
        |s: &mut State, _tx: &mut Tx| {
            s.onboarding_locale_open = false;
        },
        overlays,
    );
    let header = row()
        .key("onboarding-header")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(heading_block(p, heading, subheading, 2))
        .child(
            col()
                .key("onboarding-locale-field")
                .w(112.0)
                .shrink()
                .gap(4.0)
                .child(
                    text(s.t("onboardingLanguage"))
                        .key("label")
                        .font(theme::small())
                        .color(p.text_secondary),
                )
                .child(locale_select),
        );

    let mut main = col()
        .key("onboarding-main")
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_4 + 4.0)
        .gap(SPACE_4)
        .child(header)
        .child(step_body(s, p, overlays));
    if let Some(error) = submit_error(s, p) {
        main = main.child(error);
    }
    main = main.child(wizard_footer(s, p).pt(SPACE_2));

    let card = row()
        .key("onboarding-card")
        .w_full()
        .max_w(760.0)
        .items_stretch()
        .fill(p.surface)
        .radius(RADIUS_LG)
        .border(1.0, p.border)
        .shadow(1.0, 2.0, p.shadow)
        .shadow(10.0, 30.0, p.shadow_soft)
        .child(step_rail(
            p,
            s,
            s.onboarding.step_count(),
            s.onboarding.step,
        ))
        .child(main);

    let page = col()
        .key("onboarding")
        .w_full()
        .h_full()
        .fill(p.bg)
        .scroll(ScrollSpec::default())
        .items_center()
        .px(SPACE_4)
        .py(24.0)
        .on_key(move |s: &mut State, ev: &KeyEvent, _tx: &mut Tx| -> bool {
            if !matches!(ev.key, Key::Escape) {
                return false;
            }
            actions::onboarding_back(s);
            true
        })
        .child(card);
    ui::scroll_bar_y(p, page)
}
