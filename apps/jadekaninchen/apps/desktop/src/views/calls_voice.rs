//! How the agent sounds in a call: the voice of the chosen call type and the way of speaking.

use super::calls::{select, small, tool_button};
use crate::actions;
use crate::model::CallSetup;
use crate::state::State;
use crate::theme::{self, Palette, SPACE_2, SPACE_3};
use crate::ui;
use rune::{col, row, text, El, Tx};

pub(super) fn voice_card(s: &State, p: &Palette, setup: &CallSetup, overlays: &mut Vec<El>) -> El {
    let now = &setup.settings;
    let own_voice = now.speaker == "openai";
    let (setting, current, voices) = if own_voice {
        ("voice", &now.voice, &setup.voices)
    } else {
        ("volcanoVoice", &now.volcano_voice, &setup.volcano_voices)
    };
    let choice = select(
        s,
        p,
        "calls-voice".into(),
        current,
        "",
        voices,
        move |s, id| {
            // The voices in the list are Volcano's own; a copied one is entered in the call program.
            if setting == "volcanoVoice" {
                actions::change_call(s, "volcanoKind", "stock");
            }
            actions::change_call(s, setting, id);
        },
        overlays,
    );
    let mut tools = row()
        .key("calls-voice-tools")
        .w_full()
        .gap(SPACE_2)
        .flex_wrap();
    let mut about = None;
    if own_voice {
        tools = tools
            .child(tool_button(s, p, "design", "callsDesign"))
            .child(tool_button(
                s,
                p,
                "rvc",
                if now.rvc { "callsRvcOn" } else { "callsRvc" },
            ));
    } else {
        if now.speaker == "volcano" {
            tools = tools.child(tool_button(s, p, "voice-test", "callsVoiceTest"));
        }
        about = Some(s.t("callsVoiceOther"));
    }
    let mut children = vec![ui::field(
        p,
        &s.t("callsVoice"),
        about.as_deref(),
        None,
        choice,
    )];
    if now.speaker != "doubao" {
        children.push(tools);
        children.push(steps(
            s,
            p,
            "eagerness",
            ["callsTurn", "callsTurnAbout"],
            [
                ("low", "callsTurnLow"),
                ("medium", "callsTurnMedium"),
                ("high", "callsTurnHigh"),
            ],
            &now.eagerness,
        ));
    }
    if now.speaker != "volcano" {
        children.push(steps(
            s,
            p,
            "pace",
            ["callsPace", "callsPaceAbout"],
            [
                ("slow", "callsPaceSlow"),
                ("normal", "callsPaceNormal"),
                ("fast", "callsPaceFast"),
            ],
            &now.pace,
        ));
    }
    children.push(style_field(s, p));
    ui::card(
        p,
        "calls-voice-card",
        Some(&s.t("callsVoiceTitle")),
        None,
        None,
        children,
    )
}

fn steps(
    s: &State,
    p: &Palette,
    setting: &'static str,
    [label, about]: [&str; 2],
    options: [(&'static str, &str); 3],
    current: &str,
) -> El {
    let options = options.map(|(id, label)| (id, s.t(label)));
    ui::setting_row(
        p,
        &format!("calls-{setting}-row"),
        &s.t(label),
        Some(&s.t(about)),
        ui::segmented_control(
            p,
            &format!("calls-{setting}"),
            &options,
            current,
            move |s: &mut State, _: &mut Tx, id: &str| actions::change_call(s, setting, id),
        ),
    )
}

/// Saved when the user leaves the field or presses Return.
fn style_field(s: &State, p: &Palette) -> El {
    let label = s.t("callsStyle");
    let input = ui::text_input_control(
        p,
        "calls-style",
        &s.calls.style,
        |s: &mut State| &mut s.calls.style,
        &s.t("callsStylePlaceholder"),
        false,
        |s: &mut State, _: &mut Tx| actions::save_call_style(s),
    )
    .label(label.clone())
    .on_focus_change(|s: &mut State, focused: bool, _: &mut Tx| {
        if !focused {
            actions::save_call_style(s);
        }
    });
    col()
        .key("calls-style-field")
        .w_full()
        .gap(6.0)
        .pt(SPACE_3)
        .child(text(label).key("label").font(theme::label()).color(p.text))
        .child(input)
        .child(small(s.t("callsStyleAbout"), p.text_secondary).key("about"))
}
