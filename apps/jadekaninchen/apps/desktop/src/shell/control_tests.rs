use super::*;
use serde_json::json;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{self, Receiver};
use std::thread::{self, JoinHandle};
use std::time::Duration;

struct MockServer {
    base_url: String,
    request_rx: Receiver<String>,
    handle: JoinHandle<()>,
}

impl MockServer {
    fn start(status: u16, body: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock server");
        let addr = listener.local_addr().expect("mock address");
        let (tx, rx) = mpsc::channel();
        let body = body.to_string();
        let handle = thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                let captured = handle_connection(stream, status, &body);
                let _ = tx.send(captured);
            }
        });
        Self {
            base_url: format!("http://127.0.0.1:{}", addr.port()),
            request_rx: rx,
            handle,
        }
    }

    fn finish(self) -> String {
        let captured = self
            .request_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("mock server should capture request");
        let _ = self.handle.join();
        captured
    }
}

fn handle_connection(mut stream: TcpStream, status: u16, body: &str) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = read_request(&mut stream);
    let reason = match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        _ => "Status",
    };
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    request
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        match stream.read(&mut chunk) {
            Ok(0) => return String::from_utf8_lossy(&buf).into_owned(),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_bytes(&buf, b"\r\n\r\n") {
                    break pos + 4;
                }
            }
            Err(_) => return String::from_utf8_lossy(&buf).into_owned(),
        }
    };
    let headers = String::from_utf8_lossy(&buf[..header_end]).to_string();
    let content_length = headers
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            if key.trim().eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);
    while buf.len() < header_end + content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

fn client_for(server: &MockServer, token: &str) -> ControlClient {
    ControlClient::new(&server.base_url, token).expect("loopback client")
}

#[test]
fn loopback_validation_accepts_only_http_loopback_origins() {
    assert_eq!(
        ControlClient::new("http://127.0.0.1:17890/", " tok ")
            .expect("loopback accepted")
            .base_url(),
        "http://127.0.0.1:17890"
    );
    assert!(ControlClient::new("http://localhost:17890", "").is_ok());
    assert!(ControlClient::new("http://[::1]:17890", "").is_ok());
    assert!(ControlClient::new("http://127.0.0.1", "").is_ok());

    for bad in [
        "http://192.168.1.50:17890",
        "https://127.0.0.1:17890",
        "http://example.com:17890",
        "http://127.0.0.1:0",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:abc",
        "http://127.0.0.1:17890/extra",
        "http://user@127.0.0.1:17890",
        "http://127.0.0.1:17890?x=1",
        "ftp://127.0.0.1:17890",
    ] {
        let error = ControlClient::new(bad, "").expect_err(bad);
        assert!(
            matches!(error, ControlError::InvalidBaseUrl(_)),
            "{bad} -> {error:?}"
        );
        assert!(error.to_string().contains("loopback"), "{bad} -> {error}");
    }
}

#[test]
fn rejects_non_api_paths_and_unsupported_methods() {
    let client = ControlClient::new("http://127.0.0.1:17890", "").expect("client");
    for path in ["/status", "/api", "api/status", "/api/status bad"] {
        let error = client
            .request_json("GET", path, None)
            .expect_err("path must be rejected");
        assert!(matches!(error, ControlError::InvalidPath(_)), "{path}");
    }
    let error = client
        .request_json("TRACE", "/api/status", None)
        .expect_err("method must be rejected");
    assert_eq!(error, ControlError::InvalidMethod("TRACE".to_string()));
    assert_eq!(error.to_string(), "Unsupported HTTP method: TRACE");
}

#[test]
fn encode_uri_component_matches_javascript() {
    assert_eq!(encode_uri_component(""), "");
    assert_eq!(encode_uri_component("AZaz09-_.!~*'()"), "AZaz09-_.!~*'()");
    assert_eq!(
        encode_uri_component("a b/c:d?e#f&g+h"),
        "a%20b%2Fc%3Ad%3Fe%23f%26g%2Bh"
    );
    assert_eq!(
        encode_uri_component("dm:\u{597d}\u{53cb}/1"),
        "dm%3A%E5%A5%BD%E5%8F%8B%2F1"
    );
    assert_eq!(encode_uri_component("100%"), "100%25");
}

#[test]
fn injects_token_and_content_type_only_when_body_is_present() {
    let server = MockServer::start(200, "{}");
    let client = client_for(&server, "secret_tok");
    client
        .request_json("GET", "/api/status", None)
        .expect("status request");
    let request = server.finish();
    let lower = request.to_ascii_lowercase();
    assert!(
        lower.starts_with("get /api/status http/1.1\r\n"),
        "{request}"
    );
    assert!(lower.contains("x-jk-token: secret_tok"), "{request}");
    assert!(!lower.contains("content-type"), "{request}");

    let server = MockServer::start(200, "{}");
    let client = client_for(&server, "   ");
    client
        .request_json("GET", "/api/status", None)
        .expect("status request");
    let request = server.finish();
    assert!(
        !request.to_ascii_lowercase().contains("x-jk-token"),
        "{request}"
    );

    let server = MockServer::start(200, "{}");
    let client = client_for(&server, "tok_body");
    let body = json!({ "ok": true, "name": "\u{5154}\u{5b50}" });
    client
        .request_json("POST", "/api/shutdown", Some(&body))
        .expect("shutdown request");
    let request = server.finish();
    let lower = request.to_ascii_lowercase();
    assert!(
        lower.contains("content-type: application/json"),
        "{request}"
    );
    assert!(lower.contains("x-jk-token: tok_body"), "{request}");
    assert!(request.contains("\"ok\":true"), "{request}");
    assert!(
        request.contains("\"name\":\"\u{5154}\u{5b50}\""),
        "{request}"
    );
}

#[test]
fn maps_401_to_distinct_auth_required_error() {
    let server = MockServer::start(
        401,
        r#"{"error":"Unauthorized: missing or invalid X-JK-Token"}"#,
    );
    let client = client_for(&server, "wrong-token");
    let error = client.status().expect_err("401 must fail");
    let _ = server.finish();
    assert_eq!(error, ControlError::AuthRequired);
    assert!(error.to_string().contains("Unauthorized"));
}

#[test]
fn formats_human_errors_and_plain_fallbacks() {
    let cases = [
        (
            400,
            r#"{"error":"raw","human":{"title":"Bad Token","suggestion":"Reconnect"}}"#,
            "Bad Token\u{ff1a}Reconnect",
        ),
        (
            400,
            r#"{"human":{"title":"Only Title"}}"#,
            "Only Title\u{ff1a}",
        ),
        (400, r#"{"error":"plain failure"}"#, "plain failure"),
        (500, r#"{"human":{},"error":null}"#, "HTTP 500"),
        (500, "not json", "HTTP 500"),
        (500, "", "HTTP 500"),
    ];
    for (status, body, expected) in cases {
        let server = MockServer::start(status, body);
        let client = client_for(&server, "tok");
        let error = client.status().expect_err("non-2xx must fail");
        let _ = server.finish();
        match &error {
            ControlError::Api {
                status: got,
                message,
            } => {
                assert_eq!(*got, status);
                assert_eq!(message, expected);
            }
            other => panic!("expected Api error, got {other:?}"),
        }
        assert_eq!(error.to_string(), expected);
    }
}

#[test]
fn parses_typed_responses() {
    let server = MockServer::start(200, r#"{"ok":true,"pid":4242,"version":"0.1.0"}"#);
    let client = client_for(&server, "");
    let health = client.health().expect("health parses");
    let _ = server.finish();
    assert!(health.ok);
    assert_eq!(health.pid, 4242);
    assert_eq!(health.version, "0.1.0");

    let server = MockServer::start(201, r#"{"account":{"id":"acc-1"},"startError":null}"#);
    let client = client_for(&server, "tok");
    let created = client
        .add_account(&json!({"label":"Bunny","accountKey":"secret","presetId":"p"}))
        .expect("account created");
    let request = server.finish();
    assert_eq!(created.account.id, "acc-1");
    assert!(
        request.starts_with("POST /api/accounts HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"accountKey\":\"secret\""), "{request}");

    let server = MockServer::start(200, r#"{"config":{"language":"ja"}}"#);
    let client = client_for(&server, "tok");
    let config = client
        .update_config(&json!({"language":"ja"}))
        .expect("config updated");
    let request = server.finish();
    assert_eq!(config.config.language, "ja");
    assert!(
        request.starts_with("PUT /api/config HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"language\":\"ja\""), "{request}");
}

#[test]
fn encodes_path_segments_and_query_parameters() {
    let server = MockServer::start(200, r#"{"conversationKey":"dm:friend/x"}"#);
    let client = client_for(&server, "tok");
    client
        .get_memory_files("acc/1", "dm:friend/x")
        .expect("memory files");
    let request = server.finish();
    assert!(
        request.starts_with("GET /api/accounts/acc%2F1/memory/dm%3Afriend%2Fx HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"snippets":[]}"#);
    let client = client_for(&server, "tok");
    client
        .recall_memory("acc 1", "dm:1", "hi there", 5)
        .expect("recall");
    let request = server.finish();
    assert!(
        request.starts_with(
            "GET /api/accounts/acc%201/memory/dm%3A1/recall?q=hi%20there&limit=5 HTTP/1.1\r\n"
        ),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"logs":[]}"#);
    let client = client_for(&server, "tok");
    client.get_logs(20, Some("acc/1")).expect("logs");
    let request = server.finish();
    assert!(
        request.starts_with("GET /api/logs?limit=20&accountId=acc%2F1 HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"logs":[]}"#);
    let client = client_for(&server, "tok");
    client.get_logs(120, None).expect("logs");
    let request = server.finish();
    assert!(
        request.starts_with("GET /api/logs?limit=120 HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client.shutdown_daemon().expect("shutdown");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/shutdown HTTP/1.1\r\n"),
        "{request}"
    );
}

#[test]
fn mutation_methods_and_bodies_match_daemon_contract() {
    let server = MockServer::start(
        200,
        r#"{"persona":{"id":"p/1","name":"P","content":"hello"},"personas":[]}"#,
    );
    let client = client_for(&server, "tok");
    let saved = client
        .save_persona("acc", "p/1", "hello", true)
        .expect("persona saved");
    let request = server.finish();
    assert_eq!(saved.persona.id, "p/1");
    assert!(
        request.starts_with("PUT /api/accounts/acc/personas/p%2F1 HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"content\":\"hello\""), "{request}");
    assert!(request.contains("\"activate\":true"), "{request}");

    let server = MockServer::start(
        200,
        r#"{"ok":true,"proactive":{"accountHourlyLog":[],"conversations":{}},"config":{"enabled":false}}"#,
    );
    let client = client_for(&server, "tok");
    let proactive = client
        .update_proactive("acc", &json!({"enabled":false}))
        .expect("proactive updated");
    let request = server.finish();
    assert!(!proactive.config.enabled);
    assert!(
        request.starts_with("PUT /api/accounts/acc/proactive HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"enabled\":false"), "{request}");

    let server = MockServer::start(200, r#"{"ok":true,"mood":{"value":88}}"#);
    let client = client_for(&server, "tok");
    client
        .set_mood("acc", 88, Some("slider"))
        .expect("mood set");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/accounts/acc/mood HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"value\":88"), "{request}");
    assert!(request.contains("\"reason\":\"slider\""), "{request}");

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client
        .delete_persona("acc", "p 1")
        .expect("persona deleted");
    let request = server.finish();
    assert!(
        request.starts_with("DELETE /api/accounts/acc/personas/p%201 HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"ok":true,"status":{"id":"acc"}}"#);
    let client = client_for(&server, "tok");
    client.start_account("acc").expect("account started");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/accounts/acc/start HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client.stop_account("acc").expect("account stopped");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/accounts/acc/stop HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client
        .update_account("acc", &json!({"label":"Renamed"}))
        .expect("account updated");
    let request = server.finish();
    assert!(
        request.starts_with("PUT /api/accounts/acc HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"label\":\"Renamed\""), "{request}");

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client.delete_account("acc").expect("account deleted");
    let request = server.finish();
    assert!(
        request.starts_with("DELETE /api/accounts/acc HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"ok":true}"#);
    let client = client_for(&server, "tok");
    client.delete_preset("preset/1").expect("preset deleted");
    let request = server.finish();
    assert!(
        request.starts_with("DELETE /api/presets/preset%2F1 HTTP/1.1\r\n"),
        "{request}"
    );

    let server = MockServer::start(200, r#"{"conversations":[]}"#);
    let client = client_for(&server, "tok");
    let conversations = client.account_conversations("acc").expect("conversations");
    let request = server.finish();
    assert!(conversations.conversations.is_empty());
    assert!(
        request.starts_with("GET /api/accounts/acc/conversations HTTP/1.1\r\n"),
        "{request}"
    );
}

#[test]
fn harness_endpoints_and_account_hotswap_response_match_contract() {
    let server = MockServer::start(
        200,
        r#"{"brands":[{"brand":"codex","displayName":"Codex","transport":"codex-app-server"}],"profiles":[{"id":"codex","brand":"codex","builtin":true,"name":"Codex","command":"codex","args":["app-server"]}],"probes":{"codex":{"brand":"codex","profileId":"codex","availability":"ready","version":"0.167.0"}}}"#,
    );
    let client = client_for(&server, "tok");
    let snap = client.list_harnesses(true).expect("list harnesses");
    let request = server.finish();
    assert!(
        request.starts_with("GET /api/harnesses?refresh=1 HTTP/1.1\r\n"),
        "{request}"
    );
    assert_eq!(snap.brands.len(), 1);
    assert_eq!(snap.profiles[0].brand, "codex");
    assert_eq!(snap.probes["codex"].availability, "ready");

    let server = MockServer::start(
        200,
        r#"{"probes":{"dsh":{"brand":"dsh","profileId":"dsh","availability":"needs_auth"}}}"#,
    );
    let client = client_for(&server, "tok");
    let probed = client
        .probe_harnesses(Some(&["dsh".into()]), None, true)
        .expect("probe harnesses");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/harnesses/probe HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(request.contains("\"liveAuthCheck\":true"), "{request}");
    assert_eq!(probed.probes["dsh"].availability, "needs_auth");

    let server = MockServer::start(
        200,
        r#"{"models":[{"id":"gpt-5.3-codex","displayName":"GPT-5.3 Codex","isDefault":true,"efforts":[{"value":"high","label":"High"}]}],"source":"session"}"#,
    );
    let client = client_for(&server, "tok");
    let discovered = client
        .discover_harness_models("codex", true, Some(&json!({"model":"gpt-5.3-codex"})))
        .expect("discover models");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/harnesses/codex/models HTTP/1.1\r\n"),
        "{request}"
    );
    assert_eq!(discovered.models[0].id, "gpt-5.3-codex");
    assert_eq!(discovered.models[0].efforts[0].value, "high");

    let server = MockServer::start(
        200,
        r#"{"ok":true,"latencyMs":412,"resolvedCommand":"codex","version":"0.167.0","resolvedModel":"gpt-5.3-codex"}"#,
    );
    let client = client_for(&server, "tok");
    let tested = client
        .test_harness("codex", Some(&json!({"effort":"high"})))
        .expect("test harness");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/harnesses/codex/test HTTP/1.1\r\n"),
        "{request}"
    );
    assert!(tested.ok);
    assert_eq!(tested.latency_ms, 412);

    let server = MockServer::start(
        200,
        r#"{"profile":{"id":"codex","brand":"codex","builtin":true,"name":"Codex"},"reloadedAccounts":["acc-1"]}"#,
    );
    let client = client_for(&server, "tok");
    let reset = client.reset_harness("codex").expect("reset harness");
    let request = server.finish();
    assert!(
        request.starts_with("POST /api/harnesses/codex/reset HTTP/1.1\r\n"),
        "{request}"
    );
    assert_eq!(reset.reloaded_accounts, vec!["acc-1".to_string()]);

    let server = MockServer::start(
        200,
        r#"{"account":{"id":"acc","presetId":"dsh","harnessBrand":"dsh"},"runtimeReloaded":true,"resetSessions":2}"#,
    );
    let client = client_for(&server, "tok");
    let updated = client
        .update_account("acc", &json!({"presetId":"dsh"}))
        .expect("update account hotswap");
    let _ = server.finish();
    assert!(updated.runtime_reloaded);
    assert_eq!(updated.reset_sessions, 2);
}
