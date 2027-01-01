//! What the desktop knows about calls: the call program's settings, choices and key names, and the agent's own calls.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Script of the call program. Normal builds leave it out, which hides the button.
pub const VIDEO_CALL_PROGRAM: Option<&str> = option_env!("JADEKANINCHEN_VIDEO_CALL");

pub fn is_account_id(value: &str) -> bool {
    value.len() <= 19 && value.parse::<i64>().is_ok_and(|id| id > 0)
}

/// The user on the other side of a `dm:<account id>` conversation; groups have no calls.
pub fn call_partner(conversation_key: &str) -> Option<&str> {
    conversation_key
        .strip_prefix("dm:")
        .filter(|id| is_account_id(id))
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CallSettings {
    pub speaker: String,
    pub voice: String,
    pub volcano_voice: String,
    pub volcano_kind: String,
    pub eagerness: String,
    pub pace: String,
    pub style: String,
    pub rvc: bool,
    pub greet: bool,
    pub follow_tone: bool,
    pub use_memory: bool,
    pub keep_calls: bool,
    pub character: String,
    pub expressions: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct CallChoice {
    pub id: String,
    pub name: String,
    pub portrait: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct CallKeys {
    pub list: Vec<CallChoice>,
    pub chosen: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CallSetup {
    pub settings: CallSettings,
    pub characters: Vec<CallChoice>,
    pub voices: Vec<CallChoice>,
    pub volcano_voices: Vec<CallChoice>,
    /// By use: `openai`, `speech` (Volcano's voice) and `doubao`.
    pub keys: BTreeMap<String, CallKeys>,
}

/// The keys a call type needs, in the order the call program asks for them.
pub fn keys_for(speaker: &str) -> &'static [&'static str] {
    match speaker {
        "volcano" => &["openai", "speech"],
        "doubao" => &["doubao"],
        _ => &["openai"],
    }
}

impl CallSetup {
    /// The uses whose key is not chosen yet, for the current call type.
    pub fn missing_keys(&self) -> Vec<&'static str> {
        keys_for(&self.settings.speaker)
            .iter()
            .copied()
            .filter(|use_| self.keys.get(*use_).is_none_or(|k| k.chosen.is_empty()))
            .collect()
    }
}

/// Calls that an agent makes to its owner by itself.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CallRing {
    pub available: bool,
    pub owner: Option<String>,
    pub config: CallRingConfig,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CallRingConfig {
    pub enabled: bool,
    pub quiet_hours: String,
    pub max_per_day: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct CallRingTest {
    pub result: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_chats_have_a_partner() {
        assert_eq!(call_partner("dm:100000001"), Some("100000001"));
        for key in ["room:2", "dm:", "dm:alice", "dm:-5", "dm:1 -Auto", ""] {
            assert_eq!(call_partner(key), None, "{key}");
        }
    }
}
