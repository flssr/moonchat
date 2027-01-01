//! Starts the separate local call program for one agent and one private chat.

use crate::model::is_account_id;
use std::path::Path;
use std::process::{Command, Stdio};

/// The command line that starts the call program for an agent; its options follow.
pub(super) fn agent_arguments(program: &str, agent: &str) -> Option<Vec<String>> {
    if !is_account_id(agent) {
        return None;
    }
    // Separate arguments, so nothing is ever parsed as a command line by a shell.
    Some(
        [
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-STA",
            "-File",
            program,
            "-Agent",
            agent,
        ]
        .map(String::from)
        .to_vec(),
    )
}

fn call_arguments(program: &str, agent: &str, user: &str) -> Option<Vec<String>> {
    let mut arguments = agent_arguments(program, agent)?;
    if !is_account_id(user) {
        return None;
    }
    arguments.extend(["-User", user].map(String::from));
    Some(arguments)
}

pub fn start_video_call(program: &str, agent: &str, user: &str) -> Result<(), String> {
    let arguments = call_arguments(program, agent, user).ok_or("invalid account id")?;
    if !Path::new(program).is_file() {
        return Err(format!("not found: {program}"));
    }
    let mut command = Command::new("powershell.exe");
    command
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    super::launcher_assets::hide_console_window(&mut command);
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_passed_as_separate_checked_arguments() {
        let arguments = call_arguments("C:/a b/host.ps1", "5", "1").unwrap();
        assert_eq!(
            &arguments[4..],
            ["-File", "C:/a b/host.ps1", "-Agent", "5", "-User", "1"]
        );
        assert!(call_arguments("x", "5; calc", "1").is_none());
        assert!(call_arguments("x", "5", "0").is_none());
    }

    #[test]
    fn a_missing_program_is_reported() {
        assert!(start_video_call("Z:/missing/host.ps1", "5", "1").is_err());
    }
}
