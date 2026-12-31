//! First-use guide shown after the first account has been created.

use super::*;
use crate::state::*;

pub struct GuideStep {
    pub title: &'static str,
    pub intro: Option<&'static str>,
    /// Icon name and text key.
    pub points: &'static [(&'static str, &'static str)],
    /// The page shown behind the card, so that the text matches what is on screen.
    pub view: ViewKey,
    /// Key of the rail entry that is lit up.
    pub anchor: Option<&'static str>,
}

pub const GUIDE_STEPS: [GuideStep; 8] = [
    GuideStep {
        title: "guideWelcomeTitle",
        intro: Some("guideWelcomeIntro"),
        points: &[],
        view: ViewKey::Overview,
        anchor: None,
    },
    GuideStep {
        title: "guideOverviewTitle",
        intro: None,
        points: &[
            ("check-circle", "guideOverview1"),
            ("send", "guideOverview2"),
            ("sliders", "guideOverview3"),
        ],
        view: ViewKey::Overview,
        anchor: Some("nav-overview"),
    },
    GuideStep {
        title: "guideConversationsTitle",
        intro: None,
        points: &[
            ("database", "guideConversations1"),
            ("edit", "guideConversations2"),
        ],
        view: ViewKey::Conversations,
        anchor: Some("nav-conversations"),
    },
    GuideStep {
        title: "guidePersonaTitle",
        intro: None,
        points: &[
            ("persona", "guidePersona1"),
            ("edit", "guidePersona2"),
            ("plus", "guidePersona3"),
        ],
        view: ViewKey::Persona,
        anchor: Some("nav-persona"),
    },
    GuideStep {
        title: "guidePresetsTitle",
        intro: None,
        points: &[
            ("zap", "guidePresets1"),
            ("terminal", "guidePresets2"),
            ("activity", "guidePresets3"),
        ],
        view: ViewKey::Presets,
        anchor: Some("nav-presets"),
    },
    GuideStep {
        title: "guideSettingsTitle",
        intro: None,
        points: &[
            ("clock", "guideSettings1"),
            ("power", "guideSettings2"),
            ("activity", "guideSettings3"),
        ],
        view: ViewKey::Settings,
        anchor: Some("nav-settings"),
    },
    GuideStep {
        title: "guideLogsTitle",
        intro: None,
        points: &[("alert", "guideLogs1"), ("filter", "guideLogs2")],
        view: ViewKey::Overview,
        anchor: Some("nav-logs"),
    },
    GuideStep {
        title: "guideDoneTitle",
        intro: Some("guideDoneIntro"),
        points: &[],
        view: ViewKey::Overview,
        anchor: None,
    },
];

/// Starts the guide; it comes back after a restart until the user closes it.
pub fn start_guide(s: &mut State) {
    crate::prefs::set(PREF_GUIDE, GUIDE_PENDING);
    s.guide_step = Some(0);
    apply_view(s, GUIDE_STEPS[0].view);
}

/// Shows the guide once per device, however often the last account is removed and added again.
pub fn start_first_guide(s: &mut State) {
    if crate::prefs::get(PREF_GUIDE).is_none() {
        start_guide(s);
    }
}

/// Opens the guide from the settings page, where unsaved edits may exist.
pub fn request_guide(s: &mut State) {
    if view_has_unsaved_draft(s) {
        s.pending_nav = Some(PendingNav::Guide);
        return;
    }
    start_guide(s);
}

pub fn guide_back(s: &mut State) {
    if let Some(step) = s.guide_step.filter(|step| *step > 0) {
        show_step(s, step - 1);
    }
}

pub fn guide_next(s: &mut State) {
    let Some(step) = s.guide_step else { return };
    if step + 1 < GUIDE_STEPS.len() {
        show_step(s, step + 1);
    } else {
        close_guide(s);
    }
}

fn show_step(s: &mut State, step: usize) {
    s.guide_step = Some(step);
    if s.view != GUIDE_STEPS[step].view {
        apply_view(s, GUIDE_STEPS[step].view);
    }
}

pub fn close_guide(s: &mut State) {
    s.guide_step = None;
    crate::prefs::set(PREF_GUIDE, GUIDE_DONE);
    apply_view(s, ViewKey::Overview);
}
