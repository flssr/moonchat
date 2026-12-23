//! First-run onboarding and quick-add wizard.

use super::onboarding_steps::{credentials_step, review_step, runtime_step};
use crate::actions;
use crate::forms::OnboardingMode;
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

pub fn onboarding_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let step = s.onboarding.step;
    let step_count = s.onboarding.step_count();
    let quick_add = s.onboarding.mode == OnboardingMode::QuickAdd;
    let is_review = s.onboarding.is_review();
    let is_submit = s.onboarding.is_submit_step();
    let submitting = s.onboarding.submitting;
    let can_dismiss = !s.accounts().is_empty();
    let draft = s.onboarding.to_draft();
    let errors = credential_errors(&draft);

    let (heading, subheading) = if step == 1 && quick_add {
        (s.t("quickAddTitle"), s.t("quickAddDesc"))
    } else if step == 1 {
        (
            s.t("onboardingCredentialsTitle"),
            s.t("onboardingCredentialsDesc"),
        )
    } else if step == 2 {
        (s.t("onboardingRuntimeTitle"), s.t("onboardingRuntimeDesc"))
    } else {
        (s.t("onboardingReviewTitle"), s.t("onboardingReviewDesc"))
    };

    let mut actions_row = row()
        .key("onboarding-header-actions")
        .gap(SPACE_2)
        .center_y()
        .shrink();
    if !quick_add {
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
        actions_row = actions_row.child(
            col()
                .key("onboarding-locale-field")
                .w(112.0)
                .gap(4.0)
                .child(
                    text(s.t("onboardingLanguage"))
                        .key("label")
                        .font(theme::small())
                        .color(p.text_secondary),
                )
                .child(locale_select),
        );
    }
    if can_dismiss {
        actions_row = actions_row.child(ui::icon_button(
            p,
            "onboarding-dismiss",
            "close",
            &s.t("close"),
            true,
            |s: &mut State, _tx: &mut Tx| {
                s.force_onboarding = false;
            },
        ));
    }
    let header = row()
        .key("onboarding-header")
        .w_full()
        .gap(SPACE_3)
        .items_start()
        .child(
            col()
                .key("onboarding-heading")
                .grow(1.0)
                .shrink()
                .gap(4.0)
                .child(
                    text(heading)
                        .key("title")
                        .role("heading")
                        .level(2)
                        .font(theme::title())
                        .color(p.text)
                        .wrap(),
                )
                .child(
                    text(subheading)
                        .key("desc")
                        .font(theme::small())
                        .color(p.text_secondary)
                        .wrap(),
                ),
        )
        .child(actions_row);

    let body = if step == 1 {
        credentials_step(s, p, &errors)
    } else if is_review {
        review_step(s, p)
    } else {
        runtime_step(s, p, overlays)
    };

    let mut main = col()
        .key("onboarding-main")
        .grow(1.0)
        .min_w(0.0)
        .padding(SPACE_4 + 4.0)
        .gap(SPACE_4)
        .child(header)
        .child(body);

    if !s.onboarding.submit_error.trim().is_empty() {
        main = main.child(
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
        );
    }

    let back_label = s.t("onboardingPrev");
    let back = ui::button_with_icon(
        p,
        "onboarding-back",
        "arrow-left",
        &back_label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        step > 1 && !submitting,
        |s: &mut State, _tx: &mut Tx| actions::onboarding_back(s),
    );
    let primary_label = if is_review || (is_submit && quick_add) {
        s.t("onboardingFinish")
    } else if is_submit {
        s.t("accountAddStart")
    } else {
        s.t("onboardingNext")
    };
    let fg = p.text_inverse;
    let mut primary_children = Vec::new();
    if submitting {
        primary_children.push(ui::spinner(p, 14.0).key("spinner"));
    }
    primary_children.push(
        text(primary_label.clone())
            .key("label")
            .font(theme::label())
            .color(fg)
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
    let footer = row()
        .key("onboarding-footer")
        .w_full()
        .gap(SPACE_2)
        .justify_between()
        .items_center()
        .pt(SPACE_2)
        .child(back)
        .child(primary);
    main = main.child(footer);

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
        .child(step_rail(p, s, step_count, step))
        .child(main);

    col()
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
            if s.onboarding.submitting {
                return true;
            }
            if s.onboarding.step > 1 {
                actions::onboarding_back(s);
            } else if can_dismiss {
                s.force_onboarding = false;
            }
            true
        })
        .child(card)
}
