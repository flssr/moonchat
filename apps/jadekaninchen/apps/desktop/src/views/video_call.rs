//! Video call entry in the header of a private conversation.

use crate::actions;
use crate::model::call_partner;
use crate::state::State;
use crate::theme::Palette;
use crate::ui::{self, ButtonSize, ButtonVariant};
use rune::{El, Tx};

/// `None` in normal builds, in groups, and while the agent's MondChat id is still unknown.
pub fn video_call_button(s: &State, p: &Palette, program: Option<&'static str>) -> Option<El> {
    let program = program?;
    let user = call_partner(&s.workbench.selected_key)?.to_string();
    let agent = s.current_account()?.runtime.platform_account_id.clone()?;
    Some(ui::button(
        p,
        "conv-video-call",
        &s.t("videoCall"),
        ButtonVariant::Secondary,
        ButtonSize::Sm,
        true,
        move |s: &mut State, _tx: &mut Tx| {
            actions::call_from_chat(s, program, &agent, &user);
        },
    ))
}

#[cfg(test)]
#[path = "video_call_tests.rs"]
mod tests;
