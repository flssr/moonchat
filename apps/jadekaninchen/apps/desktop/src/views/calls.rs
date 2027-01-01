//! The page about video calls: whether a call can be made, the call type, its keys, the character and the memory.

use super::calls_ring::ring_card;
use super::calls_voice::voice_card;
use crate::actions;
use crate::model::{keys_for, CallChoice, CallSetup};
use crate::state::{State, ViewKey};
use crate::theme::{
    self, Palette, RADIUS_LG, RADIUS_MD, SPACE_1, SPACE_2, SPACE_3, SPACE_4, SPACE_6,
};
use crate::ui::{self, BadgeTone, ButtonSize, ButtonVariant};
use rune::{col, el, row, text, Align, Color, Cursor, El, ScrollSpec, SurfaceFit, Tx, TxHandler};

const FACE: f32 = 64.0;

/// Call type, and the locale keys of its name, who receives sound and picture, and the rough price.
const TYPES: [(&str, &str, &str, &str); 3] = [
    (
        "openai",
        "callsTypeOpenai",
        "callsGetsOpenai",
        "callsPriceOpenai",
    ),
    (
        "volcano",
        "callsTypeVolcano",
        "callsGetsVolcano",
        "callsPriceVolcano",
    ),
    (
        "doubao",
        "callsTypeDoubao",
        "callsGetsDoubao",
        "callsPriceDoubao",
    ),
];

fn company(use_: &str) -> &'static str {
    if use_ == "openai" {
        "callsKeyOpenai"
    } else {
        "callsKeyVolcano"
    }
}

pub(super) fn small(s: impl Into<String>, color: Color) -> El {
    text(s.into()).font(theme::small()).color(color).wrap()
}

/// A button that opens a dialog of the call program; busy while one is on its way.
pub(super) fn tool_button(s: &State, p: &Palette, what: &'static str, label: &str) -> El {
    let opening = s.calls.opening.as_deref() == Some(what);
    let label = if opening {
        s.t("callsOpening")
    } else {
        s.t(label)
    };
    ui::button(
        p,
        &format!("calls-open-{what}"),
        &label,
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        s.calls.opening.is_none(),
        move |s: &mut State, _: &mut Tx| actions::open_call_tool(s, what),
    )
}

/// Select over choices of the call program. An id it doesn't list is shown as it is.
#[allow(clippy::too_many_arguments)]
pub(super) fn select(
    s: &State,
    p: &Palette,
    key: String,
    current: &str,
    empty: &str,
    options: &[CallChoice],
    on_choose: impl Fn(&mut State, &str) + 'static,
    overlays: &mut Vec<El>,
) -> El {
    let options: Vec<(&str, &str)> = options
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let label = options
        .iter()
        .find(|(id, _)| *id == current)
        .map_or(if current.is_empty() { empty } else { current }, |o| o.1);
    let toggled = key.clone();
    ui::select_field(
        p,
        &key,
        label,
        s.calls.open_select.as_deref() == Some(key.as_str()),
        &options,
        move |s: &mut State, _: &mut Tx| {
            let open = s.calls.open_select.as_deref() == Some(toggled.as_str());
            s.calls.open_select = (!open).then(|| toggled.clone());
        },
        move |s: &mut State, _: &mut Tx, id: &str| on_choose(s, id),
        |s: &mut State, _: &mut Tx| s.calls.open_select = None,
        overlays,
    )
}

pub fn calls_view(s: &State, p: &Palette, overlays: &mut Vec<El>) -> El {
    let mut inner = col()
        .key("calls-inner")
        .w_full()
        .max_w(860.0)
        .self_center()
        .gap(SPACE_4)
        .child(header(s, p));
    if let Some(setup) = &s.calls.setup {
        inner = inner
            .child(state_card(s, p, setup))
            .child(type_card(s, p, setup, overlays))
            .child(character_card(s, p, setup))
            .child(voice_card(s, p, setup, overlays))
            .child(habits_card(s, p, setup));
        if let Some(card) = ring_card(s, p, overlays) {
            inner = inner.child(card);
        }
        inner = inner.child(
            small(s.t("callsSoundsAbout"), p.text_secondary)
                .key("calls-sounds-about")
                .px(SPACE_3),
        );
    } else if s.calls.agent.is_empty() {
        inner = inner.child(no_agent(s, p));
    } else if s.calls.error.is_empty() {
        inner = inner.child(
            row()
                .key("calls-loading")
                .role("status")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(ui::spinner(p, 16.0))
                .child(small(s.t("callsLoading"), p.text_secondary)),
        );
    }
    if !s.calls.error.is_empty() {
        inner = inner.child(problem(s, p));
    }
    col()
        .key("calls-view")
        .role("region")
        .label(s.t("navCalls"))
        .w_full()
        .h_full()
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .padding(SPACE_6)
        .child(inner)
}

fn header(s: &State, p: &Palette) -> El {
    let name = s
        .current_account()
        .map(|a| a.label.clone())
        .unwrap_or_default();
    col()
        .key("calls-heading")
        .w_full()
        .gap(SPACE_1)
        .child(
            text(s.t("navCalls"))
                .key("calls-title")
                .role("heading")
                .level(1)
                .font(theme::display())
                .color(p.text),
        )
        .child(small(s.tf("callsAbout", &[("name", &name)]), p.text_secondary).key("calls-about"))
}

fn no_agent(s: &State, p: &Palette) -> El {
    ui::card(
        p,
        "calls-no-agent",
        None,
        Some(&s.t("callsNoAgent")),
        None,
        vec![row().key("calls-no-agent-actions").child(ui::button(
            p,
            "calls-go-connect",
            &s.t("goConnect"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            true,
            |s: &mut State, _: &mut Tx| actions::request_view(s, ViewKey::Overview),
        ))],
    )
}

fn problem(s: &State, p: &Palette) -> El {
    ui::card(
        p,
        "calls-problem",
        None,
        None,
        None,
        vec![
            small(s.calls.error.clone(), p.danger)
                .key("calls-error")
                .role("alert"),
            row().key("calls-problem-actions").child(ui::button(
                p,
                "calls-retry",
                &s.t("callsRetry"),
                ButtonVariant::Secondary,
                ButtonSize::Sm,
                !s.calls.loading,
                |s: &mut State, _: &mut Tx| actions::reload_calls(s),
            )),
        ],
    )
}

/// What is missing for a call, in one sentence, or `None`.
fn missing(s: &State, setup: &CallSetup) -> Option<String> {
    if let Some(use_) = setup.missing_keys().first() {
        let some_saved = setup.keys.get(*use_).is_some_and(|k| !k.list.is_empty());
        let sentence = if some_saved {
            "callsMissingChoice"
        } else {
            "callsMissingKey"
        };
        return Some(s.tf(sentence, &[("key", &s.t(company(use_)))]));
    }
    actions::call_user(s)
        .is_none()
        .then(|| s.t("callsMissingChat"))
}

fn state_card(s: &State, p: &Palette, setup: &CallSetup) -> El {
    let missing = missing(s, setup);
    let ready = missing.is_none();
    let (tone, badge) = if ready {
        (BadgeTone::Success, s.t("callsReady"))
    } else {
        (BadgeTone::Warn, s.t("callsNotReady"))
    };
    let about = missing.unwrap_or_else(|| s.t("callsReadyAbout"));
    let mut status = row()
        .key("calls-state-badges")
        .gap(SPACE_2)
        .center_y()
        .child(ui::badge(p, &badge, tone).key("calls-state").role("status"));
    if s.calls.saving {
        status = status
            .child(ui::spinner(p, 14.0))
            .child(small(s.t("callsSaving"), p.text_secondary).key("calls-saving"));
    }
    let content = row()
        .key("calls-state-row")
        .w_full()
        .gap(SPACE_4)
        .center_y()
        .child(
            col()
                .key("calls-state-text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(SPACE_2)
                .child(status)
                .child(small(about, p.text_secondary).key("calls-state-about")),
        )
        .child(ui::button_with_icon(
            p,
            "calls-try",
            "video",
            &s.t("callsTry"),
            ButtonVariant::Primary,
            ButtonSize::Md,
            ready,
            actions::try_call,
        ));
    ui::card(p, "calls-state-card", None, None, None, vec![content])
}

fn type_card(s: &State, p: &Palette, setup: &CallSetup, overlays: &mut Vec<El>) -> El {
    let chosen = setup.settings.speaker.as_str();
    let mut options = col()
        .key("calls-types")
        .role("radiogroup")
        .label(s.t("callsType"))
        .w_full()
        .gap(SPACE_2)
        .focus_group();
    for (id, name, gets, price) in TYPES {
        options = options.child(type_option(s, p, id, [name, gets, price], id == chosen));
    }
    let mut children = vec![options];
    for use_ in keys_for(chosen) {
        children.push(key_row(s, p, setup, use_, overlays));
    }
    children.push(small(s.t("callsKeysAbout"), p.text_secondary).key("calls-keys-about"));
    ui::card(
        p,
        "calls-type-card",
        Some(&s.t("callsType")),
        None,
        None,
        children,
    )
}

fn type_option(
    s: &State,
    p: &Palette,
    id: &'static str,
    [name, gets, price]: [&str; 3],
    selected: bool,
) -> El {
    let mut dot = el()
        .key("radio")
        .size(16.0, 16.0)
        .radius(8.0)
        .center()
        .border(1.0, if selected { p.accent } else { p.border_strong })
        .fill(p.control)
        .a11y_hidden();
    if selected {
        dot = dot.child(el().key("dot").size(8.0, 8.0).radius(4.0).fill(p.accent));
    }
    let (fill, border) = if selected {
        (p.accent_soft, p.accent.alpha(0.45))
    } else {
        (Color::TRANSPARENT, p.border)
    };
    row()
        .key(format!("calls-type-{id}"))
        .role("radio")
        .label(format!("{}. {}. {}", s.t(name), s.t(gets), s.t(price)))
        .checked(selected)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w_full()
        .gap(SPACE_3)
        .padding(SPACE_3)
        .center_y()
        .radius(RADIUS_MD)
        .fill(fill)
        .border(1.0, border)
        .hover_fill(if selected { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .focus_ring(2.0, -2.0, p.focus)
        .on_press(TxHandler::new(move |s: &mut State, _: &mut Tx| {
            actions::change_call(s, "speaker", id)
        }))
        .child(dot)
        .child(
            col()
                .key("text")
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .a11y_hidden()
                .child(
                    text(s.t(name))
                        .key("name")
                        .font(theme::label())
                        .color(p.text)
                        .wrap(),
                )
                .child(small(s.t(gets), p.text_secondary).key("gets"))
                .child(small(s.t(price), p.text_secondary).key("price")),
        )
}

fn key_row(
    s: &State,
    p: &Palette,
    setup: &CallSetup,
    use_: &'static str,
    overlays: &mut Vec<El>,
) -> El {
    let keys = setup.keys.get(use_).cloned().unwrap_or_default();
    let name = s.t(company(use_)).trim().to_string();
    let empty = s.t(if keys.list.is_empty() {
        "callsKeyNone"
    } else {
        "callsKeyChoose"
    });
    let choice = select(
        s,
        p,
        format!("calls-key-{use_}"),
        &keys.chosen,
        &empty,
        &keys.list,
        move |s, id| actions::choose_call_key(s, use_, id),
        overlays,
    );
    let add = match use_ {
        "openai" => "key-openai",
        "speech" => "key-speech",
        _ => "key-doubao",
    };
    col()
        .key(format!("calls-key-row-{use_}"))
        .w_full()
        .gap(6.0)
        .child(
            text(name.clone())
                .key("label")
                .font(theme::label())
                .color(p.text),
        )
        .child(
            row()
                .key("control")
                .w_full()
                .gap(SPACE_2)
                .center_y()
                .child(
                    el().key("choice")
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0)
                        .child(choice.label(name)),
                )
                .child(tool_button(s, p, add, "callsKeyAdd")),
        )
}

fn character_card(s: &State, p: &Palette, setup: &CallSetup) -> El {
    let mut faces = row()
        .key("calls-characters")
        .role("radiogroup")
        .label(s.t("callsCharacter"))
        .w_full()
        .gap(SPACE_2)
        .flex_wrap()
        .focus_group();
    for one in &setup.characters {
        faces = faces.child(face(s, p, one, one.id == setup.settings.character));
    }
    let amounts = ["natural", "less", "off"].map(|id| {
        let label = match id {
            "natural" => "callsFacesNatural",
            "less" => "callsFacesLess",
            _ => "callsFacesOff",
        };
        (id, s.t(label))
    });
    let expressions = ui::setting_row(
        p,
        "calls-expressions-row",
        &s.t("callsFaces"),
        Some(&s.t("callsFacesAbout")),
        ui::segmented_control(
            p,
            "calls-expressions",
            &amounts,
            &setup.settings.expressions,
            |s: &mut State, _: &mut Tx, id: &str| actions::change_call(s, "expressions", id),
        ),
    );
    ui::card(
        p,
        "calls-character-card",
        Some(&s.t("callsCharacter")),
        None,
        Some(tool_button(s, p, "import", "callsImport")),
        vec![faces, expressions],
    )
}

fn face(s: &State, p: &Palette, one: &CallChoice, selected: bool) -> El {
    let picture = el()
        .key("picture")
        .size(FACE, FACE)
        .radius(FACE / 2.0)
        .clip_rounded(FACE / 2.0)
        .fill(p.accent_soft)
        .center()
        .a11y_hidden();
    let picture = match s.calls.portraits.get(&one.id) {
        Some(image) => picture.child(
            el().key("image")
                .size(FACE, FACE)
                .pixels_fit(image.pixels(), SurfaceFit::Fill)
                .surface_anchor(Align::Center, Align::Center),
        ),
        None => picture.child(
            text(one.name.chars().take(1).collect::<String>())
                .key("initial")
                .font(theme::heading())
                .color(p.accent_text),
        ),
    };
    let id = one.id.clone();
    col()
        .key(format!("calls-character-{}", ui::key_part(&one.id)))
        .role("radio")
        .label(one.name.clone())
        .checked(selected)
        .focusable(true)
        .focus_on_press()
        .press_on_return()
        .cursor(Cursor::Pointer)
        .w(108.0)
        .padding(SPACE_2)
        .gap(6.0)
        .items_center()
        .radius(RADIUS_LG)
        .fill(if selected {
            p.accent_soft
        } else {
            Color::TRANSPARENT
        })
        .border(
            2.0,
            if selected {
                p.accent
            } else {
                Color::TRANSPARENT
            },
        )
        .hover_fill(if selected { p.accent_soft } else { p.hover })
        .press_fill(p.active)
        .focus_ring(2.0, 1.0, p.focus)
        .on_press(TxHandler::new(move |s: &mut State, _: &mut Tx| {
            actions::change_call(s, "character", id.clone())
        }))
        .child(picture)
        .child(
            text(one.name.clone())
                .key("name")
                .max_w(92.0)
                .font(theme::small())
                .color(if selected { p.accent_text } else { p.text })
                .truncate()
                .a11y_hidden(),
        )
}

fn habits_card(s: &State, p: &Palette, setup: &CallSetup) -> El {
    let now = &setup.settings;
    let memory = match now.speaker.as_str() {
        "doubao" => "callsMemoryVolcano",
        "volcano" => "callsMemoryBoth",
        _ => "callsMemoryOpenai",
    };
    let keep = if now.speaker == "doubao" {
        "callsKeepHere"
    } else {
        "callsKeepOpenai"
    };
    let rows = [
        ("useMemory", "callsMemory", memory, now.use_memory),
        ("keepCalls", "callsKeep", keep, now.keep_calls),
        ("greet", "callsGreet", "callsGreetAbout", now.greet),
        ("followTone", "callsTone", "callsToneAbout", now.follow_tone),
    ];
    let mut children: Vec<El> = rows
        .into_iter()
        .map(|(name, label, about, on)| {
            ui::switch_setting_row(
                p,
                &format!("calls-{name}"),
                &s.t(label),
                Some(&s.t(about)),
                on,
                true,
                move |s: &mut State, _: &mut Tx| actions::change_call(s, name, !on),
            )
        })
        .collect();
    children.push(
        row()
            .key("calls-more-row")
            .w_full()
            .gap(SPACE_3)
            .center_y()
            .px(SPACE_3)
            .child(
                small(s.t("callsMoreAbout"), p.text_secondary)
                    .key("calls-more-about")
                    .grow(1.0)
                    .shrink(),
            )
            .child(tool_button(s, p, "setup", "callsMore")),
    );
    ui::card(
        p,
        "calls-habits-card",
        Some(&s.t("callsHabits")),
        None,
        None,
        children,
    )
}

#[cfg(test)]
#[path = "calls_tests.rs"]
mod tests;
