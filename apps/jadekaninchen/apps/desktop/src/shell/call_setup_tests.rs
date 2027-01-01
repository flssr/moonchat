//! The start options of the call program, against a stand-in script, and the files shared with it.

use super::*;

fn stand_in(script: &str) -> (tempdir::Folder, String) {
    let folder = tempdir::Folder::new();
    let host = folder.0.join("host");
    fs::create_dir_all(&host).unwrap();
    let program = host.join("host.ps1");
    fs::write(&program, script).unwrap();
    (folder, program.to_string_lossy().into_owned())
}

mod tempdir {
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU32, Ordering};

    static NEXT: AtomicU32 = AtomicU32::new(0);
    pub struct Folder(pub PathBuf);
    impl Folder {
        pub fn new() -> Self {
            let name = format!(
                "jk-calls-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            );
            let path = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[test]
fn missing_keys_follow_the_call_type() {
    let mut setup = parse(
        r#"{"settings":{"speaker":"volcano"},"keys":{"openai":{"list":[{"id":"1","name":"Key 1"}],"chosen":"1"},"speech":{"list":[],"chosen":""}}}"#
            .as_bytes(),
    )
    .unwrap();
    assert_eq!(setup.missing_keys(), ["speech"]);
    setup.settings.speaker = "openai".into();
    assert!(setup.missing_keys().is_empty());
    setup.settings.speaker = "doubao".into();
    assert_eq!(setup.missing_keys(), ["doubao"]);
}

#[cfg(windows)]
#[test]
fn saves_through_the_program_and_reads_its_answer() {
    // Answers with what it was given: the agent and the change, which has Chinese in it.
    let (_folder, program) = stand_in(
        r#"param([long]$Agent, [switch]$Save, [switch]$Query)
$utf8 = New-Object Text.UTF8Encoding $false
$change = (New-Object IO.StreamReader ([Console]::OpenStandardInput()), $utf8).ReadToEnd() | ConvertFrom-Json
$answer = @{ settings = $change.settings; voices = @(@{ id = "$Agent"; name = $change.keys.doubao }) } | ConvertTo-Json -Depth 5
$bytes = $utf8.GetBytes($answer)
[Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
"#,
    );
    let settings = serde_json::json!({ "style": "轻声细语", "rvc": true });
    let keys = serde_json::json!({ "doubao": "k1" });
    let saved = save(
        &program,
        "42",
        settings.as_object().unwrap(),
        keys.as_object().unwrap(),
    )
    .unwrap();
    assert_eq!(saved.settings.style, "轻声细语");
    assert!(saved.settings.rvc);
    assert_eq!(
        (saved.voices[0].id.as_str(), saved.voices[0].name.as_str()),
        ("42", "k1")
    );
}

#[cfg(windows)]
#[test]
fn a_failing_program_is_an_error() {
    let (_folder, program) = stand_in("exit 3");
    assert_eq!(query(&program, "42").unwrap_err(), "exit 3");
    assert!(query(&program, "42 -Auto").is_err());
}

#[test]
fn a_wish_counts_once_and_only_for_an_account() {
    let (folder, program) = stand_in("");
    assert_eq!(take_wish(&program), None);
    fs::write(folder.0.join(WISH_FILE), "100000900\n").unwrap();
    assert_eq!(take_wish(&program).as_deref(), Some("100000900"));
    assert_eq!(take_wish(&program), None);
    fs::write(folder.0.join(WISH_FILE), "../x").unwrap();
    assert_eq!(take_wish(&program), None);
}

#[test]
fn notices_what_the_call_program_saves() {
    let (folder, program) = stand_in("");
    let look = || stamp(&folder.0);
    let before = look();
    fs::write(folder.0.join("README.md"), "x").unwrap();
    assert_eq!(look(), before);
    fs::write(folder.0.join("settings-agent-5.json"), "{}").unwrap();
    assert_ne!(look(), before);
    announce(&program, Path::new("D:/x/Jadekaninchen.exe"));
    assert_eq!(
        fs::read_to_string(folder.0.join(CLIENT_FILE)).unwrap(),
        "D:/x/Jadekaninchen.exe"
    );
}

/// Against a copy of the real call program, named by `CALL_SETUP_PROGRAM`; it changes the copy.
#[test]
#[ignore = "needs a copy of the call program"]
fn the_real_call_program_answers() {
    let program = std::env::var("CALL_SETUP_PROGRAM").unwrap();
    let before = query(&program, "5").unwrap();
    assert!(before.characters.len() >= 9 && !before.volcano_voices.is_empty());
    assert!(before
        .characters
        .iter()
        .all(|c| portrait(&c.portrait).is_some()));
    let settings = [
        ("speaker", Value::from("volcano")),
        ("greet", Value::from(!before.settings.greet)),
        ("style", Value::from("轻声细语，\"带一点\" 笑意 ü")),
    ]
    .map(|(name, value)| (name.to_string(), value))
    .into_iter()
    .collect();
    let after = save(&program, "5", &settings, &Map::new()).unwrap();
    assert_eq!(after.settings.speaker, "volcano");
    assert_eq!(after.settings.greet, !before.settings.greet);
    assert_eq!(after.settings.style, "轻声细语，\"带一点\" 笑意 ü");
    assert_eq!(after.settings.character, before.settings.character);
    let again = query(&program, "5").unwrap();
    assert_eq!(again.settings.style, after.settings.style);
    let nonsense = [("speaker".to_string(), Value::from("nobody"))]
        .into_iter()
        .collect();
    // A value the call program doesn't know becomes one that works.
    let repaired = save(&program, "5", &nonsense, &Map::new()).unwrap();
    assert!(["openai", "volcano", "doubao"].contains(&repaired.settings.speaker.as_str()));
}
