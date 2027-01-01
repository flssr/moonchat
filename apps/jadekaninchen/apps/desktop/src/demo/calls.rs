//! Invented call settings for the headless scene of the calls page.

use crate::model::{
    CallChoice, CallKeys, CallRing, CallRingConfig, CallSettings, CallSetup, VIDEO_CALL_PROGRAM,
};
use crate::state::{State, ViewKey};
use std::collections::BTreeMap;
use std::path::Path;

fn choices(list: &[(&str, &str)]) -> Vec<CallChoice> {
    list.iter()
        .map(|(id, name)| CallChoice {
            id: (*id).into(),
            name: (*name).into(),
            portrait: String::new(),
        })
        .collect()
}

pub fn apply(s: &mut State) {
    s.view = ViewKey::Calls;
    // Builds with the call program show its real pictures.
    let pictures = VIDEO_CALL_PROGRAM
        .and_then(|program| Path::new(program).parent()?.parent())
        .map(|folder| folder.join("characters"));
    // Never started: the scene has no app handle to run anything with.
    s.calls.program = Some("host.ps1");
    s.calls.agent = "10240001".into();
    s.calls.style.replace_text("轻声细语，带一点笑意");
    let setup = CallSetup {
        settings: CallSettings {
            speaker: "volcano".into(),
            voice: "marin".into(),
            volcano_voice: "zh_female_xiaohe_uranus_bigtts".into(),
            volcano_kind: "stock".into(),
            eagerness: "medium".into(),
            pace: "normal".into(),
            style: "轻声细语，带一点笑意".into(),
            rvc: false,
            greet: true,
            follow_tone: true,
            use_memory: true,
            keep_calls: true,
            character: "astra".into(),
            expressions: "natural".into(),
        },
        characters: choices(&[
            ("claude", "Claude 娘"),
            ("astra", "GPT 娘"),
            ("gemini", "Gemini 娘"),
            ("grok", "Grok 娘"),
            ("deepseek", "DeepSeek 娘"),
            ("glm", "GLM 娘"),
            ("kimi", "Kimi 娘"),
            ("minimax", "MiniMax 娘"),
            ("qwen", "Qwen 娘"),
            ("own-0123456789ab", "我自己画的小兔子"),
        ]),
        voices: choices(&[
            ("marin", "Marin（通用）"),
            ("bailin", "Bailin（普通话女声）"),
        ]),
        volcano_voices: choices(&[
            ("zh_female_vv_uranus_bigtts", "Vivi（女，通用）"),
            ("zh_female_xiaohe_uranus_bigtts", "小何（女，通用）"),
        ]),
        keys: BTreeMap::from([
            (
                "openai".into(),
                CallKeys {
                    list: choices(&[("1", "Key 1")]),
                    chosen: "1".into(),
                },
            ),
            ("speech".into(), CallKeys::default()),
            (
                "doubao".into(),
                CallKeys {
                    list: choices(&[("1", "语音合成"), ("k2", "实时视频")]),
                    chosen: "k2".into(),
                },
            ),
        ]),
    };
    for one in &setup.characters {
        let file = pictures
            .as_ref()
            .map(|p| p.join(&one.id).join("avatar.png"));
        if let Some(bytes) = file.and_then(|f| std::fs::read(f).ok()) {
            let image = s.image_cache.load(bytes);
            s.calls.portraits.insert(one.id.clone(), image);
        }
    }
    s.calls.setup = Some(setup);
    s.calls.ring = Some(CallRing {
        available: true,
        owner: None,
        config: CallRingConfig {
            enabled: true,
            quiet_hours: "23:00-08:00".into(),
            max_per_day: 2,
        },
    });
}
