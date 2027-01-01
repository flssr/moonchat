use super::*;
use crate::shell::diagnostics::CrashPhase;
use crate::shell::test_support::{cleanup, temp_dir};
use crate::shell::DaemonHandle;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;

#[test]
fn version_lockstep_requires_exact_match() {
    assert!(verify_version_lockstep("0.1.0", Some("0.1.0")).is_ok());
    assert!(verify_version_lockstep(" 0.1.0 ", Some(" 0.1.0 ")).is_ok());
    assert!(verify_version_lockstep("", Some("anything")).is_ok());
    assert!(verify_version_lockstep("   ", None).is_ok());

    let error = verify_version_lockstep("0.1.0", Some("0.0.9")).expect_err("mismatch");
    assert_eq!(
        error,
        LauncherError::VersionMismatch {
            shell_version: "0.1.0".into(),
            daemon_version: "0.0.9".into(),
        }
    );
    assert_eq!(error.phase(), CrashPhase::VersionLockstep);
    assert_eq!(
        error.to_string(),
        "Version lockstep check failed: desktop shell (0.1.0) does not match daemon (0.0.9). Startup refused; please reinstall or update the full package."
    );

    let missing = verify_version_lockstep("0.1.0", None).expect_err("missing daemon version");
    assert_eq!(
        missing,
        LauncherError::VersionMismatch {
            shell_version: "0.1.0".into(),
            daemon_version: "unknown".into(),
        }
    );
    let empty = verify_version_lockstep("0.1.0", Some("  ")).expect_err("empty daemon version");
    assert!(matches!(
        empty,
        LauncherError::VersionMismatch {
            daemon_version,
            ..
        } if daemon_version == "unknown"
    ));
}

#[test]
fn parses_daemon_ready_handshake_line() {
    let line = "JK_DAEMON_READY {\"host\":\"127.0.0.1\",\"port\":51234,\"version\":\"0.1.0\",\"pid\":4321}\r\n";
    let info = parse_ready_line(line).expect("ready parsed");
    assert_eq!(info.host.as_deref(), Some("127.0.0.1"));
    assert_eq!(info.port, Some(51234));
    assert_eq!(info.version.as_deref(), Some("0.1.0"));
    assert_eq!(info.pid, Some(4321));

    let partial = parse_ready_line("  JK_DAEMON_READY {\"port\":0}  ").expect("partial parsed");
    assert_eq!(partial.port, Some(0));
    assert_eq!(partial.version, None);
    assert_eq!(partial.pid, None);

    assert_eq!(parse_ready_line("JK_DAEMON_READY not-json"), None);
    assert_eq!(parse_ready_line("JK_DAEMON_READY 5"), None);
    assert_eq!(parse_ready_line("READY {\"port\":1}"), None);
    assert_eq!(parse_ready_line(""), None);
}

#[test]
fn resolves_home_directory_by_priority() {
    let cwd = std::env::current_dir().expect("cwd");
    let relative = resolve_home_dir_from(
        Some(Path::new("relative-home")),
        Some("/ignored-env"),
        Some("/ignored-appdata"),
        Some(Path::new("/home/bunny")),
        false,
    );
    assert_eq!(relative, cwd.join("relative-home"));

    let env_home = cwd.join("jk-home-env");
    let from_env = resolve_home_dir_from(
        Some(Path::new("   ")),
        Some(env_home.to_str().expect("utf8 path")),
        None,
        None,
        false,
    );
    assert_eq!(from_env, env_home);

    let windows_appdata = resolve_home_dir_from(
        None,
        None,
        Some("C:/Users/bunny/AppData/Roaming"),
        Some(Path::new("C:/Users/bunny")),
        true,
    );
    assert_eq!(
        windows_appdata,
        PathBuf::from("C:/Users/bunny/AppData/Roaming").join("Jadekaninchen")
    );

    let windows_fallback = resolve_home_dir_from(
        None,
        Some("  "),
        Some(""),
        Some(Path::new("C:/Users/bunny")),
        true,
    );
    assert_eq!(
        windows_fallback,
        PathBuf::from("C:/Users/bunny")
            .join("AppData")
            .join("Roaming")
            .join("Jadekaninchen")
    );

    let unix_home = resolve_home_dir_from(
        None,
        None,
        Some("/ignored"),
        Some(Path::new("/home/bunny")),
        false,
    );
    assert_eq!(unix_home, PathBuf::from("/home/bunny/.jadekaninchen"));
}

#[test]
fn builds_daemon_spawn_env_with_token_and_optional_proto() {
    let mut base = BTreeMap::new();
    base.insert("PATH".to_string(), "/usr/bin".to_string());
    base.insert("JK_CONTROL_TOKEN".to_string(), "stale".to_string());

    let env = build_daemon_spawn_env(
        &base,
        &DaemonSpawnEnvExtra {
            ws_proto_path: Some(PathBuf::from("/app/resources/proto/ws.proto")),
            control_token: Some("fresh_token".into()),
            omit_token_from_pid_file: true,
            exit_on_stdin_close: true,
            video_call_program: Some("D:/call/host.ps1"),
        },
    );
    assert_eq!(env.get("PATH").map(String::as_str), Some("/usr/bin"));
    assert_eq!(
        env.get("JK_CONTROL_TOKEN").map(String::as_str),
        Some("fresh_token")
    );
    assert_eq!(env.get("JK_OMIT_PID_TOKEN").map(String::as_str), Some("1"));
    assert_eq!(
        env.get("JK_EXIT_ON_STDIN_CLOSE").map(String::as_str),
        Some("1")
    );
    assert_eq!(
        env.get("MONDCHAT_WS_PROTO_PATH").map(String::as_str),
        Some("/app/resources/proto/ws.proto")
    );
    assert!(!env.contains_key("ELECTRON_RUN_AS_NODE"));
    assert_eq!(
        env.get("JADEKANINCHEN_VIDEO_CALL").map(String::as_str),
        Some("D:/call/host.ps1")
    );

    let minimal = build_daemon_spawn_env(
        &base,
        &DaemonSpawnEnvExtra {
            ws_proto_path: None,
            control_token: Some("  ".into()),
            omit_token_from_pid_file: false,
            exit_on_stdin_close: false,
            video_call_program: None,
        },
    );
    assert_eq!(
        minimal.get("JK_CONTROL_TOKEN").map(String::as_str),
        Some("stale")
    );
    assert!(!minimal.contains_key("JK_OMIT_PID_TOKEN"));
    assert!(!minimal.contains_key("JK_EXIT_ON_STDIN_CLOSE"));
    assert!(!minimal.contains_key("MONDCHAT_WS_PROTO_PATH"));
}

#[test]
fn generates_fresh_hex_control_tokens() {
    let first = generate_control_token().expect("token one");
    let second = generate_control_token().expect("token two");
    assert_eq!(first.len(), 64);
    assert!(first
        .chars()
        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    assert_eq!(second.len(), 64);
    assert_ne!(first, second);
}

#[test]
fn reads_control_token_from_pid_file() {
    let home = temp_dir("pid-token");
    assert_eq!(read_control_token_from_pid_file(&home), "");
    let pid_file = home.join("daemon.pid");
    std::fs::write(&pid_file, r#"{"pid":10,"token":"tok-123"}"#).expect("write pid");
    assert_eq!(read_control_token_from_pid_file(&home), "tok-123");
    std::fs::write(&pid_file, r#"{"pid":10}"#).expect("write pid");
    assert_eq!(read_control_token_from_pid_file(&home), "");
    std::fs::write(&pid_file, "not json").expect("write pid");
    assert_eq!(read_control_token_from_pid_file(&home), "");
    cleanup(&home);
}

#[test]
fn resolves_packaged_runtime_assets_and_node_overrides() {
    let root = temp_dir("assets-packaged");
    let app_dir = root.join("app");
    let resources = app_dir.join("resources");
    let daemon_cli = resources.join("daemon").join("dist").join("cli.js");
    let ws_proto = resources.join("proto").join("ws.proto");
    std::fs::create_dir_all(daemon_cli.parent().expect("parent")).expect("mkdir cli");
    std::fs::create_dir_all(ws_proto.parent().expect("parent")).expect("mkdir proto");
    std::fs::write(&daemon_cli, "// cli").expect("write cli");
    std::fs::write(&ws_proto, "// proto").expect("write proto");
    let bundled_node = if cfg!(windows) {
        resources.join("node").join("node.exe")
    } else {
        resources.join("node").join("node")
    };
    std::fs::create_dir_all(bundled_node.parent().expect("parent")).expect("mkdir node");
    std::fs::write(&bundled_node, "// node").expect("write node");
    let exe = app_dir.join("jadekaninchen.exe");

    let assets = resolve_runtime_assets_with(&exe, None);
    assert!(assets.packaged);
    assert_eq!(assets.daemon_cli_path, daemon_cli);
    assert_eq!(assets.ws_proto_path, Some(ws_proto));
    assert_eq!(assets.node_exec_path, bundled_node);

    let overridden = resolve_runtime_assets_with(&exe, Some("C:/tools/node.exe"));
    assert_eq!(
        overridden.node_exec_path,
        PathBuf::from("C:/tools/node.exe")
    );

    std::fs::remove_file(&bundled_node).expect("remove bundled node");
    let without_bundle = resolve_runtime_assets_with(&exe, Some("  "));
    assert_eq!(without_bundle.node_exec_path, PathBuf::from("node"));
    cleanup(&root);
}

#[test]
fn resolves_dev_runtime_assets_from_workspace() {
    let root = temp_dir("assets-dev");
    let workspace = root.join("ws");
    let exe = workspace
        .join("apps")
        .join("jadekaninchen")
        .join("target")
        .join("debug")
        .join("jadekaninchen.exe");
    let daemon_cli = workspace
        .join("apps")
        .join("jadekaninchen")
        .join("apps")
        .join("daemon")
        .join("dist")
        .join("cli.js");
    std::fs::create_dir_all(daemon_cli.parent().expect("parent")).expect("mkdir dev cli");
    std::fs::write(&daemon_cli, "// cli").expect("write dev cli");

    let assets = resolve_runtime_assets_with(&exe, None);
    assert!(!assets.packaged);
    assert_eq!(assets.daemon_cli_path, daemon_cli);
    assert_eq!(assets.ws_proto_path, None);
    assert_eq!(assets.node_exec_path, PathBuf::from("node"));

    let external_exe = root
        .join("external-target")
        .join("debug")
        .join("jadekaninchen.exe");
    let explicit_cli = daemon_cli.to_string_lossy().to_string();
    let overridden =
        resolve_runtime_assets_with_overrides(&external_exe, None, Some(&explicit_cli));
    assert!(!overridden.packaged);
    assert_eq!(overridden.daemon_cli_path, daemon_cli);

    let blank_override = resolve_runtime_assets_with_overrides(&exe, None, Some("  "));
    assert_eq!(blank_override.daemon_cli_path, daemon_cli);
    cleanup(&root);
}

#[test]
fn kill_helper_ignores_missing_and_invalid_pid() {
    kill_daemon_process_tree(None);
    kill_daemon_process_tree(Some(0));
    kill_daemon_process_tree_sync(None);
    kill_daemon_process_tree_sync(Some(0));
}

#[test]
fn handle_types_are_send_sync_and_debug_redacts_tokens() {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<DaemonHandle>();
    assert_send_sync::<DaemonStatusHandle>();
    assert_send_sync::<EnsureRunning>();
    assert_send_sync::<ControlClient>();

    let debug = format!(
        "{:?}",
        EnsureRunning {
            client: ControlClient::new("http://127.0.0.1:17890", "secret-token").expect("client"),
            spawned_by_desktop: true,
            control_url: "http://127.0.0.1:17890".into(),
            control_token: "secret-token".into(),
            daemon_version: "0.1.0".into(),
            pid: Some(42),
        }
    );
    assert!(!debug.contains("secret-token"), "{debug}");
    assert!(debug.contains("<redacted>"), "{debug}");
}

#[test]
fn ensure_running_rejects_missing_cli_and_non_loopback_host() {
    let home = temp_dir("launcher-errors");
    let mut launcher = DaemonLauncher::new(DaemonLauncherOptions {
        home_dir: Some(home.clone()),
        port: 0,
        daemon_cli_path: Some(home.join("missing-cli.js")),
        node_exec_path: Some(PathBuf::from("node")),
        expected_version: Some("0.1.0".into()),
        ..Default::default()
    });
    let error = launcher.ensure_running().expect_err("missing cli");
    assert!(matches!(error, LauncherError::Launch { .. }));
    assert!(error.to_string().contains("Daemon entry script not found"));
    assert_eq!(error.phase(), CrashPhase::DaemonStart);

    let mut bad_host = DaemonLauncher::new(DaemonLauncherOptions {
        host: "192.168.1.50".into(),
        home_dir: Some(home.clone()),
        daemon_cli_path: Some(home.join("missing-cli.js")),
        ..Default::default()
    });
    let error = bad_host.ensure_running().expect_err("non-loopback");
    assert!(error.to_string().contains("loopback"));
    assert_eq!(bad_host.data_dir(), home.as_path());
    assert_eq!(bad_host.log_file_path(), home.join("daemon.log"));
    cleanup(&home);
}

const FAKE_DAEMON_SCRIPT: &str = r#"
const http = require('http');
function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}
const host = arg('host', '127.0.0.1');
const port = Number(arg('port', '0'));
const version = '__VERSION__';
const token = process.env.JK_CONTROL_TOKEN || '';
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, pid: process.pid, version }));
    return;
  }
  if (req.method === 'POST' && req.url === '/api/shutdown') {
    if (req.headers['x-jk-token'] !== token) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    setTimeout(() => process.exit(0), 10);
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
});
server.listen(port, host, () => {
  const address = server.address();
  process.stdout.write('JK_DAEMON_READY ' + JSON.stringify({
    host,
    port: address.port,
    version,
    pid: process.pid
  }) + '\n');
});
"#;

fn node_available() -> bool {
    Command::new("node")
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[test]
fn spawns_fake_node_daemon_and_stops_it() {
    if !node_available() {
        return;
    }
    let home = temp_dir("launcher-fake");
    let script = home.join("fake-cli.js");
    std::fs::write(&script, FAKE_DAEMON_SCRIPT.replace("__VERSION__", "1.2.3"))
        .expect("write fake daemon");

    let mut launcher = DaemonLauncher::new(DaemonLauncherOptions {
        home_dir: Some(home.clone()),
        port: 0,
        daemon_cli_path: Some(script.clone()),
        node_exec_path: Some(PathBuf::from("node")),
        expected_version: Some("1.2.3".into()),
        startup_timeout: Duration::from_secs(5),
        ..Default::default()
    });
    let running = launcher.ensure_running().expect("fake daemon starts");
    assert!(running.spawned_by_desktop);
    assert_eq!(running.daemon_version, "1.2.3");
    assert_eq!(running.control_token.len(), 64);
    assert!(running.control_url.starts_with("http://127.0.0.1:"));
    assert!(!running.control_url.ends_with(":0"));
    assert_eq!(launcher.control_url(), running.control_url);
    assert_eq!(launcher.control_token(), running.control_token);
    let health = running.client.health().expect("health check");
    assert!(health.ok);
    assert_eq!(health.version, "1.2.3");
    let status = launcher.status_handle();
    assert!(status.owned_pid().is_some());
    assert_eq!(
        status.ready_info().and_then(|info| info.version).as_deref(),
        Some("1.2.3")
    );
    assert_eq!(
        status.ready_info().and_then(|info| info.port),
        Some(
            running
                .control_url
                .rsplit_once(':')
                .and_then(|(_, port)| port.parse::<u16>().ok())
                .expect("port in url")
        )
    );
    assert!(!status.has_exited());

    launcher.stop_if_owned();
    assert!(launcher.owned_pid().is_none());
    assert!(launcher.control_url().is_empty());
    assert!(launcher.control_token().is_empty());
    assert!(status.has_exited());
    assert!(!launcher.is_owned());

    cleanup(&home);
}

#[test]
fn reports_unexpected_daemon_exit_and_version_mismatch() {
    if !node_available() {
        return;
    }
    let home = temp_dir("launcher-fake-exit");
    let script = home.join("fake-cli.js");
    std::fs::write(&script, FAKE_DAEMON_SCRIPT.replace("__VERSION__", "1.2.3"))
        .expect("write fake daemon");

    let (tx, rx) = mpsc::channel();
    let mut watcher = DaemonLauncher::new(DaemonLauncherOptions {
        home_dir: Some(home.clone()),
        port: 0,
        daemon_cli_path: Some(script.clone()),
        node_exec_path: Some(PathBuf::from("node")),
        expected_version: Some("1.2.3".into()),
        startup_timeout: Duration::from_secs(5),
        on_unexpected_exit: Some(Arc::new(move |info| {
            let _ = tx.send(info);
        })),
        ..Default::default()
    });
    let running = watcher.ensure_running().expect("fake daemon starts");
    let child_pid = running.pid;
    assert!(child_pid.is_some());
    kill_daemon_process_tree(child_pid);
    let exit = rx
        .recv_timeout(Duration::from_secs(3))
        .expect("unexpected exit callback runs");
    assert_eq!(exit.pid, child_pid);
    assert!(watcher.status_handle().exit_info().is_some());
    assert!(watcher.take_unexpected_exit().is_some());
    watcher.stop_if_owned();

    let mut mismatch = DaemonLauncher::new(DaemonLauncherOptions {
        home_dir: Some(home.clone()),
        port: 0,
        daemon_cli_path: Some(script),
        node_exec_path: Some(PathBuf::from("node")),
        expected_version: Some("9.9.9".into()),
        startup_timeout: Duration::from_secs(5),
        on_unexpected_exit: None,
        ..Default::default()
    });
    let error = mismatch
        .ensure_running()
        .expect_err("version mismatch must fail");
    assert_eq!(
        error,
        LauncherError::VersionMismatch {
            shell_version: "9.9.9".into(),
            daemon_version: "1.2.3".into(),
        }
    );
    assert!(mismatch.owned_pid().is_none());
    assert!(mismatch.status_handle().has_exited());
    cleanup(&home);
}
