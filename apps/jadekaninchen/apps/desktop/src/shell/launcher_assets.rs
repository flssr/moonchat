//! Path, environment, handshake and process-tree helpers for the daemon launcher.

use crate::shell::launcher::LauncherError;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const READY_PREFIX: &str = "JK_DAEMON_READY ";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReadyInfo {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub version: Option<String>,
    pub pid: Option<u32>,
}

pub fn parse_ready_line(line: &str) -> Option<ReadyInfo> {
    let trimmed = line.trim();
    let payload = trimmed.strip_prefix(READY_PREFIX)?;
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    if !value.is_object() {
        return None;
    }
    let port = value
        .get("port")
        .and_then(serde_json::Value::as_u64)
        .and_then(|port| u16::try_from(port).ok());
    let pid = value
        .get("pid")
        .and_then(serde_json::Value::as_u64)
        .and_then(|pid| u32::try_from(pid).ok());
    let version = value
        .get("version")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    let host = value
        .get("host")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string);
    Some(ReadyInfo {
        host,
        port,
        version,
        pid,
    })
}

pub fn resolve_home_dir(override_dir: Option<&Path>) -> PathBuf {
    let jade_home = std::env::var("JADEKANINCHEN_HOME").ok();
    let appdata = std::env::var("APPDATA").ok();
    let user_home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    } else {
        std::env::var_os("HOME").map(PathBuf::from)
    };
    resolve_home_dir_from(
        override_dir,
        jade_home.as_deref(),
        appdata.as_deref(),
        user_home.as_deref(),
        cfg!(windows),
    )
}

pub fn resolve_home_dir_from(
    override_dir: Option<&Path>,
    jade_home: Option<&str>,
    appdata: Option<&str>,
    user_home: Option<&Path>,
    is_windows: bool,
) -> PathBuf {
    if let Some(dir) = override_dir {
        let text = dir.to_string_lossy();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return absolutize(Path::new(trimmed));
        }
    }
    if let Some(dir) = jade_home.map(str::trim).filter(|dir| !dir.is_empty()) {
        return absolutize(Path::new(dir));
    }
    if is_windows {
        if let Some(appdata) = appdata.map(str::trim).filter(|dir| !dir.is_empty()) {
            return PathBuf::from(appdata).join("Jadekaninchen");
        }
        let base = user_home.map(Path::to_path_buf).unwrap_or_default();
        return base.join("AppData").join("Roaming").join("Jadekaninchen");
    }
    let base = user_home.map(Path::to_path_buf).unwrap_or_default();
    base.join(".jadekaninchen")
}

fn absolutize(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RuntimeAssets {
    pub daemon_cli_path: PathBuf,
    pub ws_proto_path: Option<PathBuf>,
    pub node_exec_path: PathBuf,
    pub packaged: bool,
}

pub fn resolve_runtime_assets(executable_path: &Path) -> RuntimeAssets {
    let jk_node = std::env::var("JK_NODE_PATH").ok();
    let jk_daemon_cli = std::env::var("JK_DAEMON_CLI_PATH").ok();
    resolve_runtime_assets_with_overrides(
        executable_path,
        jk_node.as_deref(),
        jk_daemon_cli.as_deref(),
    )
}

pub fn resolve_runtime_assets_with(
    executable_path: &Path,
    jk_node_path: Option<&str>,
) -> RuntimeAssets {
    resolve_runtime_assets_with_overrides(executable_path, jk_node_path, None)
}

pub fn resolve_runtime_assets_with_overrides(
    executable_path: &Path,
    jk_node_path: Option<&str>,
    jk_daemon_cli_path: Option<&str>,
) -> RuntimeAssets {
    let exe_dir = executable_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let resources_dir = exe_dir.join("resources");
    if resources_dir.is_dir() {
        return RuntimeAssets {
            daemon_cli_path: resources_dir.join("daemon").join("dist").join("cli.js"),
            ws_proto_path: Some(resources_dir.join("proto").join("ws.proto")),
            node_exec_path: resolve_node_exec(Some(&resources_dir), jk_node_path),
            packaged: true,
        };
    }
    // Allow dev launchers (such as rune dev with a custom target dir) to point directly
    // at apps/daemon/dist/cli.js without relying on ancestor walking from current_exe().
    let daemon_cli_path = jk_daemon_cli_path
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
        .or_else(|| find_dev_daemon_cli(exe_dir))
        .unwrap_or_else(|| default_dev_daemon_cli(exe_dir));
    RuntimeAssets {
        daemon_cli_path,
        ws_proto_path: None,
        node_exec_path: resolve_node_exec(None, jk_node_path),
        packaged: false,
    }
}

fn resolve_node_exec(resources_dir: Option<&Path>, jk_node_path: Option<&str>) -> PathBuf {
    if let Some(path) = jk_node_path.map(str::trim).filter(|path| !path.is_empty()) {
        return PathBuf::from(path);
    }
    if let Some(resources) = resources_dir {
        let bundled = if cfg!(windows) {
            resources.join("node").join("node.exe")
        } else {
            resources.join("node").join("node")
        };
        if bundled.is_file() {
            return bundled;
        }
    }
    PathBuf::from("node")
}

fn find_dev_daemon_cli(exe_dir: &Path) -> Option<PathBuf> {
    for ancestor in exe_dir.ancestors() {
        for relative in [
            Path::new("apps").join("daemon"),
            Path::new("apps")
                .join("jadekaninchen")
                .join("apps")
                .join("daemon"),
        ] {
            let daemon_dir = ancestor.join(relative);
            let cli = daemon_dir.join("dist").join("cli.js");
            if cli.is_file() {
                return Some(cli);
            }
            if daemon_dir.is_dir() {
                return Some(cli);
            }
        }
    }
    None
}

fn default_dev_daemon_cli(exe_dir: &Path) -> PathBuf {
    if let Some(project_dir) = exe_dir.parent().and_then(Path::parent) {
        let candidate = project_dir
            .join("apps")
            .join("daemon")
            .join("dist")
            .join("cli.js");
        if candidate.exists() || project_dir.join("apps").join("daemon").is_dir() {
            return candidate;
        }
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let workspace_candidate = cwd
        .join("apps")
        .join("jadekaninchen")
        .join("apps")
        .join("daemon")
        .join("dist")
        .join("cli.js");
    if workspace_candidate.exists() {
        return workspace_candidate;
    }
    let repo_candidate = cwd.join("apps").join("daemon").join("dist").join("cli.js");
    if repo_candidate.exists() {
        return repo_candidate;
    }
    workspace_candidate
}

#[derive(Clone, Default, PartialEq, Eq)]
pub struct DaemonSpawnEnvExtra {
    pub ws_proto_path: Option<PathBuf>,
    pub control_token: Option<String>,
    pub omit_token_from_pid_file: bool,
    pub exit_on_stdin_close: bool,
    pub video_call_program: Option<&'static str>,
}

impl std::fmt::Debug for DaemonSpawnEnvExtra {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DaemonSpawnEnvExtra")
            .field("ws_proto_path", &self.ws_proto_path)
            .field(
                "control_token",
                &self.control_token.as_ref().map(|_| "<redacted>"),
            )
            .field("omit_token_from_pid_file", &self.omit_token_from_pid_file)
            .field("exit_on_stdin_close", &self.exit_on_stdin_close)
            .field("video_call_program", &self.video_call_program)
            .finish()
    }
}

pub fn build_daemon_spawn_env(
    base_env: &BTreeMap<String, String>,
    extra: &DaemonSpawnEnvExtra,
) -> BTreeMap<String, String> {
    let mut env = base_env.clone();
    if let Some(ws_proto_path) = &extra.ws_proto_path {
        env.insert(
            "MONDCHAT_WS_PROTO_PATH".to_string(),
            ws_proto_path.to_string_lossy().into_owned(),
        );
    }
    if let Some(token) = extra
        .control_token
        .as_deref()
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        env.insert("JK_CONTROL_TOKEN".to_string(), token.to_string());
    }
    if extra.omit_token_from_pid_file {
        env.insert("JK_OMIT_PID_TOKEN".to_string(), "1".to_string());
    }
    if extra.exit_on_stdin_close {
        env.insert("JK_EXIT_ON_STDIN_CLOSE".to_string(), "1".to_string());
    }
    if let Some(program) = extra.video_call_program {
        env.insert("JADEKANINCHEN_VIDEO_CALL".to_string(), program.to_string());
    }
    env
}

pub fn generate_control_token() -> Result<String, LauncherError> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|error| {
        LauncherError::launch(
            format!("Failed to generate control token: {error}"),
            Vec::new(),
        )
    })?;
    let mut token = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        token.push_str(&format!("{byte:02x}"));
    }
    Ok(token)
}

pub fn read_control_token_from_pid_file(home_dir: &Path) -> String {
    let Ok(text) = std::fs::read_to_string(home_dir.join("daemon.pid")) else {
        return String::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return String::new();
    };
    value
        .get("token")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_string()
}

/// The shell has no console of its own, so Windows would open a visible one for every
/// console program it starts.
#[cfg(windows)]
pub fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

/// Kills the whole process tree so ACP children never outlive the daemon.
pub fn kill_daemon_process_tree(pid: Option<u32>) -> bool {
    let Some(pid) = pid.filter(|pid| *pid > 0) else {
        return false;
    };
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        hide_console_window(&mut command);
        command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(unix)]
    {
        let group_killed = Command::new("kill")
            .args(["-9", &format!("-{pid}")])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        if group_killed {
            return true;
        }
        Command::new("kill")
            .args(["-9", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = pid;
        false
    }
}

pub fn kill_daemon_process_tree_sync(pid: Option<u32>) -> bool {
    kill_daemon_process_tree(pid)
}

pub(super) fn control_url_for(host: &str, port: u16) -> String {
    let host = host.trim();
    if host.contains(':') && !host.starts_with('[') {
        format!("http://[{host}]:{port}")
    } else {
        format!("http://{host}:{port}")
    }
}

pub(super) fn tail_suffix(lines: &[String], take_last: usize) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let start = lines.len().saturating_sub(take_last);
    format!("\n{}", lines[start..].join("\n"))
}

pub(super) fn format_optional_i32(value: Option<i32>) -> String {
    value
        .map(|value| value.to_string())
        .unwrap_or_else(|| "null".to_string())
}

pub(super) fn format_timeout_secs(duration: std::time::Duration) -> String {
    format!("{}", duration.as_secs_f64().round() as u64)
}
