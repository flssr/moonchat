//! State of the page about video calls.

use crate::model::{CallRing, CallSetup};
use rune::{Image, TextEdit};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

pub struct CallsForm {
    /// Script of the call program. `None` hides the page.
    pub program: Option<&'static str>,
    /// MondChat id of the agent that `setup` belongs to.
    pub agent: String,
    pub setup: Option<CallSetup>,
    pub loading: bool,
    /// Something was saved elsewhere since the last look.
    pub stale: bool,
    pub error: String,
    pub portraits: BTreeMap<String, Image>,
    pub style: TextEdit,
    /// Changes not handed to the call program yet, and whether it is saving some now.
    pub pending_settings: Map<String, Value>,
    pub pending_keys: Map<String, Value>,
    pub saving: bool,
    /// The user wants to call as soon as everything is saved.
    pub call_when_saved: bool,
    /// The dialog of the call program that is open or opening.
    pub opening: Option<String>,
    /// Key of the select whose list is open.
    pub open_select: Option<String>,
    /// Calls by the agent. `None` without the daemon.
    pub ring: Option<CallRing>,
    pub ring_loading: bool,
    pub ring_saving: bool,
    pub ring_testing: bool,
    pub pending_ring: Map<String, Value>,
}

impl Default for CallsForm {
    fn default() -> Self {
        Self {
            program: crate::model::VIDEO_CALL_PROGRAM,
            agent: String::new(),
            setup: None,
            loading: false,
            stale: false,
            error: String::new(),
            portraits: BTreeMap::new(),
            style: TextEdit::new(""),
            pending_settings: Map::new(),
            pending_keys: Map::new(),
            saving: false,
            call_when_saved: false,
            opening: None,
            open_select: None,
            ring: None,
            ring_loading: false,
            ring_saving: false,
            ring_testing: false,
            pending_ring: Map::new(),
        }
    }
}
