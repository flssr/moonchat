//! What the local call program knows about calls to one agent: settings, choices and key names.
//!
//! The call program keeps the only copy of these settings and checks them. The desktop reads and changes them through its
//! start options, so a change made in a call window and one made here never drift apart. Keys stay in the call program:
//! only their names arrive here.

use super::video_call::agent_arguments;
use crate::model::{is_account_id, CallSetup};
use serde_json::{Map, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

const MAX_PORTRAIT_BYTES: u64 = 1024 * 1024;
/// A wish nobody was there for is not carried out when the app starts much later.
const WISH_LIFETIME: Duration = Duration::from_secs(120);
const WISH_FILE: &str = "open-calls.txt";
const CLIENT_FILE: &str = "client.txt";

fn run(
    program: &str,
    agent: &str,
    options: &[&str],
    input: Option<&str>,
) -> Result<Vec<u8>, String> {
    let mut arguments = agent_arguments(program, agent).ok_or("invalid account id")?;
    arguments.extend(options.iter().map(|o| o.to_string()));
    if !Path::new(program).is_file() {
        return Err(format!("not found: {program}"));
    }
    let mut command = Command::new("powershell.exe");
    command
        .args(arguments)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    super::launcher_assets::hide_console_window(&mut command);
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    // Dropping the pipe after writing ends the input.
    if let (Some(mut stdin), Some(input)) = (child.stdin.take(), input) {
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(format!("exit {}", output.status.code().unwrap_or(-1)))
    }
}

fn parse(bytes: &[u8]) -> Result<CallSetup, String> {
    serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

pub fn query(program: &str, agent: &str) -> Result<CallSetup, String> {
    parse(&run(program, agent, &["-Query"], None)?)
}

/// Changes some settings or key choices and returns what is saved afterwards.
pub fn save(
    program: &str,
    agent: &str,
    settings: &Map<String, Value>,
    keys: &Map<String, Value>,
) -> Result<CallSetup, String> {
    // Two changes at the same time would each start from the settings before the other.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock();
    let change = serde_json::json!({ "settings": settings, "keys": keys }).to_string();
    parse(&run(program, agent, &["-Save"], Some(&change))?)
}

/// Opens one of the call program's own dialogs and waits until it is closed.
pub fn open(program: &str, agent: &str, user: Option<&str>, what: &str) -> Result<(), String> {
    let mut options = vec!["-Open", what];
    if let Some(user) = user {
        options.extend(["-User", user]);
    }
    run(program, agent, &options, None).map(|_| ())
}

fn folder(program: &str) -> Option<PathBuf> {
    Some(Path::new(program).parent()?.parent()?.to_path_buf())
}

static KNOWN: Mutex<String> = Mutex::new(String::new());

/// Changes whenever the call program or this app saved something about calls.
fn stamp(folder: &Path) -> String {
    let mut found: Vec<String> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let ours = name == "imported"
                || name.ends_with(".json")
                    && ["settings", "keys", "voices"]
                        .iter()
                        .any(|start| name.starts_with(start));
            let changed = entry.metadata().ok()?.modified().ok()?;
            ours.then(|| format!("{name} {changed:?}"))
        })
        .collect();
    found.sort();
    found.join("\n")
}

/// Remembers the present state as known, so that only later changes count.
pub fn mark_known(program: &str) {
    if let (Some(folder), Ok(mut known)) = (folder(program), KNOWN.lock()) {
        *known = stamp(&folder);
    }
}

/// Whether something was saved since the last look or [`mark_known`].
pub fn changed(program: &str) -> bool {
    let (Some(folder), Ok(mut known)) = (folder(program), KNOWN.lock()) else {
        return false;
    };
    let now = stamp(&folder);
    let changed = *known != now;
    *known = now;
    changed
}

/// Tells the call program where this app is, for its button that leads back here.
pub fn announce(program: &str, executable: &Path) {
    let Some(file) = folder(program).map(|f| f.join(CLIENT_FILE)) else {
        return;
    };
    let path = executable.to_string_lossy();
    if fs::read_to_string(&file).is_ok_and(|saved| saved == path) {
        return;
    }
    if let Err(error) = fs::write(&file, path.as_bytes()) {
        eprintln!("jadekaninchen: could not write {CLIENT_FILE}: {error}");
    }
}

/// The MondChat id of the agent whose call settings the user asked for in the call program, once.
pub fn take_wish(program: &str) -> Option<String> {
    let file = folder(program)?.join(WISH_FILE);
    let written = fs::metadata(&file).ok()?.modified().ok()?;
    let agent = fs::read_to_string(&file).ok()?;
    fs::remove_file(&file).ok()?;
    let age = SystemTime::now()
        .duration_since(written)
        .unwrap_or(Duration::ZERO);
    let agent = agent.trim();
    (age < WISH_LIFETIME && is_account_id(agent)).then(|| agent.to_string())
}

/// The bytes of a character's picture, or `None` when it is missing or implausibly large.
pub fn portrait(path: &str) -> Option<Vec<u8>> {
    let size = fs::metadata(path).ok()?.len();
    (size <= MAX_PORTRAIT_BYTES)
        .then(|| fs::read(path).ok())
        .flatten()
}

#[cfg(test)]
#[path = "call_setup_tests.rs"]
mod tests;
