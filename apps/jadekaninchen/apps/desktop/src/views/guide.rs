//! First-use guide: lights up one rail entry at a time and explains its page.

use crate::actions::{self, GuideStep, GUIDE_STEPS};
use crate::state::State;
use crate::theme::{self, Palette, RADIUS_LG, RADIUS_MD, SPACE_2, SPACE_3, SPACE_4, SPACE_6};
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Align, Cx, El, Key, KeyEvent, ScrollSpec, Side, Tx};

const CARD_WIDTH: f32 = 400.0;

pub(super) fn guide_overlay(s: &State, p: &Palette, cx: &Cx<State>) -> Option<El> {
    if !s.guide_open() {
        return None;
    }
    let index = s.guide_step?;
    let step = GUIDE_STEPS.get(index)?;
    let spot = step
        .anchor
        .and_then(|key| cx.layout(key).map(|rect| (key, rect)));

    let mut root = el()
        .key("guide-overlay")
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0));
    let card = guide_card(s, p, index, step);
    match spot {
        Some((key, rect)) => {
            root = root
                .children(shade_around(p, rect))
                .child(card.anchored_fit(key, Side::Right, Align::Start, SPACE_4));
        }
        None => {
            root = root
                .child(shade(p, "guide-shade").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)))
                .child(
                    col()
                        .key("guide-layer")
                        .absolute(0.0, 0.0)
                        .w_full()
                        .h_full()
                        .center()
                        .child(card),
                );
        }
    }
    Some(root)
}

fn shade(p: &Palette, key: &str) -> El {
    el().key(key).fill(p.backdrop).a11y_hidden()
}

/// Four shades that leave the entry itself bright, plus a ring around it.
fn shade_around(p: &Palette, [x, y, w, h]: [f32; 4]) -> Vec<El> {
    vec![
        shade(p, "guide-shade-top").absolute(0.0, 0.0).w_full().h(y),
        shade(p, "guide-shade-left").absolute(0.0, y).size(x, h),
        shade(p, "guide-shade-right")
            .pin(Some(x + w), Some(y), Some(0.0), None)
            .h(h),
        shade(p, "guide-shade-bottom").pin(Some(0.0), Some(y + h), Some(0.0), Some(0.0)),
        el().key("guide-ring")
            .absolute(x, y)
            .size(w, h)
            .radius(RADIUS_MD)
            .border(2.0, p.accent)
            .a11y_hidden(),
    ]
}

fn guide_card(s: &State, p: &Palette, index: usize, step: &GuideStep) -> El {
    let total = GUIDE_STEPS.len();
    let title = s.t(step.title);
    let mut body = col().key("guide-body").w_full().gap(SPACE_3);
    if let Some(intro) = step.intro {
        body = body.child(
            text(s.t(intro))
                .key("guide-intro")
                .font(theme::body())
                .color(p.text_secondary)
                .wrap(),
        );
    }
    for (icon, key) in step.points {
        body = body.child(
            row()
                .key(*key)
                .w_full()
                .gap(10.0)
                .items_start()
                .child(ui::icon_colored(icon, 16.0, p.accent).key("icon"))
                .child(
                    text(s.t(key))
                        .key("text")
                        .font(theme::body())
                        .color(p.text_secondary)
                        .grow(1.0)
                        .shrink()
                        .wrap(),
                ),
        );
    }

    col()
        .key(format!("guide-card-{index}"))
        .role("dialog")
        .label(title.clone())
        .modal_tx(true, |_: &mut State, _: &mut Tx| {})
        .on_escape(|s: &mut State, _tx: &mut Tx| actions::close_guide(s))
        .on_key(|s: &mut State, ev: &KeyEvent, tx: &mut Tx| -> bool {
            match ev.key {
                Key::Left => actions::guide_back(s),
                Key::Right if s.guide_step.is_some_and(|i| i + 1 < GUIDE_STEPS.len()) => {
                    actions::guide_next(s)
                }
                _ => return false,
            }
            focus_next(s, tx);
            true
        })
        .w(CARD_WIDTH)
        .padding(SPACE_6)
        .gap(SPACE_4)
        .radius(RADIUS_LG)
        .fill(p.elevated)
        .border(1.0, p.border_strong)
        .shadow(16.0, 48.0, p.shadow_strong)
        .child(
            col()
                .key("guide-heading")
                .w_full()
                .gap(4.0)
                .child(
                    text(format!("{} / {total}", index + 1))
                        .key("guide-progress")
                        .label(s.tf(
                            "guideProgress",
                            &[
                                ("n", &(index + 1).to_string()),
                                ("total", &total.to_string()),
                            ],
                        ))
                        .font(theme::small())
                        .color(p.text_tertiary),
                )
                .child(
                    text(title)
                        .key("guide-title")
                        .role("heading")
                        .level(2)
                        .font(theme::title())
                        .color(p.text)
                        .wrap(),
                ),
        )
        .child(
            col()
                .key("guide-scroll")
                .w_full()
                .shrink()
                .min_h(0.0)
                .scroll(ScrollSpec::default())
                .child(body),
        )
        .child(footer(s, p, index, total))
}

/// Every page is a new dialog, so the focus has to move into it.
fn focus_next(s: &State, tx: &mut Tx) {
    if s.guide_open() {
        tx.focus("guide-next", false);
    }
}

fn footer(s: &State, p: &Palette, index: usize, total: usize) -> El {
    let last = index + 1 == total;
    let mut actions_row = row()
        .key("guide-actions")
        .w_full()
        .gap(SPACE_2)
        .center_y()
        .justify_end();
    if !last {
        actions_row = actions_row.child(ui::button(
            p,
            "guide-skip",
            &s.t("guideSkip"),
            ButtonVariant::Ghost,
            ButtonSize::Sm,
            true,
            |s: &mut State, _tx: &mut Tx| actions::close_guide(s),
        ));
    }
    if index > 0 {
        actions_row = actions_row.child(ui::button(
            p,
            "guide-back",
            &s.t("guideBack"),
            ButtonVariant::Secondary,
            ButtonSize::Sm,
            true,
            |s: &mut State, tx: &mut Tx| {
                actions::guide_back(s);
                focus_next(s, tx);
            },
        ));
    }
    actions_row.child(ui::button(
        p,
        "guide-next",
        &s.t(if last { "guideStart" } else { "guideNext" }),
        ButtonVariant::Primary,
        ButtonSize::Sm,
        true,
        |s: &mut State, tx: &mut Tx| {
            actions::guide_next(s);
            focus_next(s, tx);
        },
    ))
}
