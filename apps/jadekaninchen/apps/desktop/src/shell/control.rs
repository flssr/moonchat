//! HTTP client for the local daemon Control API.
//!
//! Only loopback origins are accepted so shell code can never leak the control
//! token to a remote host.

use crate::model::{
    AccountCreatedResponse, AccountUpdateResponse, AccountsResponse, CallRing, CallRingTest,
    ConfigResponse, ConversationsResponse, CostResponse, HarnessModelDiscoveryResponse,
    HarnessProbeResponse, HarnessResetResponse, HarnessTestResult, HarnessesSnapshot,
    HealthResponse, LogsResponse, MemoryFilesResponse, MemoryListResponse, MoodResponse,
    PersonaResponse, PersonasResponse, PersonasSaveResponse, PresetsResponse, ProactiveResponse,
    RecallResponse, SamplesResponse, StatusResponse,
};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::fmt;
use std::time::Duration;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
// Cold-start model discovery and connection tests may spawn a short-lived harness process.
const HARNESS_PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Clone, Debug, PartialEq)]
pub enum ControlError {
    InvalidBaseUrl(String),
    InvalidMethod(String),
    InvalidPath(String),
    Transport(String),
    AuthRequired,
    Api { status: u16, message: String },
    Json(String),
}

impl fmt::Display for ControlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ControlError::InvalidBaseUrl(message) => f.write_str(message),
            ControlError::InvalidMethod(method) => {
                write!(f, "Unsupported HTTP method: {method}")
            }
            ControlError::InvalidPath(path) => write!(
                f,
                "Desktop Control API client only allows /api/* paths, refused: {path}"
            ),
            ControlError::Transport(message) => {
                write!(f, "Control API request failed: {message}")
            }
            ControlError::AuthRequired => {
                f.write_str("Unauthorized: missing or invalid X-JK-Token")
            }
            ControlError::Api { message, .. } => f.write_str(message),
            ControlError::Json(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for ControlError {}

pub type ControlResult<T> = Result<T, ControlError>;

pub fn is_loopback_host(host: &str) -> bool {
    matches!(
        host.trim().to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1" | "[::1]"
    )
}

/// Percent-encodes like JavaScript `encodeURIComponent`, keeping the RFC 3986
/// unreserved set plus `!'()*` intact.
pub fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let keep = byte.is_ascii_alphanumeric()
            || matches!(
                byte,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if keep {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

#[derive(Clone)]
pub struct ControlClient {
    base_url: String,
    control_token: String,
    timeout: Duration,
}

impl fmt::Debug for ControlClient {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ControlClient")
            .field("base_url", &self.base_url)
            .field("control_token", &"<redacted>")
            .field("timeout", &self.timeout)
            .finish()
    }
}

impl ControlClient {
    pub fn new(base_url: &str, control_token: &str) -> ControlResult<Self> {
        let normalized = normalize_base_url(base_url)?;
        Ok(Self {
            base_url: normalized,
            control_token: control_token.trim().to_string(),
            timeout: REQUEST_TIMEOUT,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn request_json(
        &self,
        method: &str,
        api_path: &str,
        body: Option<&Value>,
    ) -> ControlResult<Value> {
        self.send(method, api_path, body)
    }

    pub fn health(&self) -> ControlResult<HealthResponse> {
        self.get_typed("/api/health")
    }

    pub fn status(&self) -> ControlResult<StatusResponse> {
        self.get_typed("/api/status")
    }

    pub fn list_accounts(&self) -> ControlResult<AccountsResponse> {
        self.get_typed("/api/accounts")
    }

    pub fn add_account(&self, payload: &impl Serialize) -> ControlResult<AccountCreatedResponse> {
        parse(self.send("POST", "/api/accounts", Some(payload))?)
    }

    pub fn update_account(
        &self,
        id: &str,
        patch: &impl Serialize,
    ) -> ControlResult<AccountUpdateResponse> {
        parse(self.send("PUT", &account_path(id), Some(patch))?)
    }

    pub fn delete_account(&self, id: &str) -> ControlResult<Value> {
        self.send_empty("DELETE", &account_path(id))
    }

    pub fn start_account(&self, id: &str) -> ControlResult<Value> {
        self.send_empty("POST", &format!("{}/start", account_path(id)))
    }

    pub fn stop_account(&self, id: &str) -> ControlResult<Value> {
        self.send_empty("POST", &format!("{}/stop", account_path(id)))
    }

    pub fn get_config(&self) -> ControlResult<ConfigResponse> {
        self.get_typed("/api/config")
    }

    pub fn update_config(&self, patch: &impl Serialize) -> ControlResult<ConfigResponse> {
        parse(self.send("PUT", "/api/config", Some(patch))?)
    }

    pub fn list_presets(&self) -> ControlResult<PresetsResponse> {
        self.get_typed("/api/presets")
    }

    pub fn list_harnesses(&self, refresh: bool) -> ControlResult<HarnessesSnapshot> {
        let path = if refresh {
            "/api/harnesses?refresh=1"
        } else {
            "/api/harnesses"
        };
        let timeout = if refresh {
            HARNESS_PROBE_TIMEOUT
        } else {
            self.timeout
        };
        parse(self.execute_with_timeout("GET", path, None, timeout)?)
    }

    pub fn probe_harnesses(
        &self,
        profile_ids: Option<&[String]>,
        brand: Option<&str>,
        live_auth_check: bool,
    ) -> ControlResult<HarnessProbeResponse> {
        let mut body = serde_json::Map::new();
        if let Some(ids) = profile_ids {
            body.insert("profileIds".into(), json!(ids));
        }
        if let Some(brand) = brand.map(str::trim).filter(|v| !v.is_empty()) {
            body.insert("brand".into(), json!(brand));
        }
        if live_auth_check {
            body.insert("liveAuthCheck".into(), json!(true));
        }
        let payload = encode_body(&Value::Object(body))?;
        parse(self.execute_with_timeout(
            "POST",
            "/api/harnesses/probe",
            Some(payload),
            HARNESS_PROBE_TIMEOUT,
        )?)
    }

    pub fn discover_harness_models(
        &self,
        profile_id: &str,
        refresh: bool,
        draft: Option<&Value>,
    ) -> ControlResult<HarnessModelDiscoveryResponse> {
        let mut body = serde_json::Map::new();
        if refresh {
            body.insert("refresh".into(), json!(true));
        }
        if let Some(draft) = draft {
            body.insert("draft".into(), draft.clone());
        }
        let payload = encode_body(&Value::Object(body))?;
        let path = format!("/api/harnesses/{}/models", encode_uri_component(profile_id));
        parse(self.execute_with_timeout("POST", &path, Some(payload), HARNESS_PROBE_TIMEOUT)?)
    }

    pub fn test_harness(
        &self,
        profile_id: &str,
        draft: Option<&Value>,
    ) -> ControlResult<HarnessTestResult> {
        let mut body = serde_json::Map::new();
        if let Some(draft) = draft {
            body.insert("draft".into(), draft.clone());
        }
        let payload = encode_body(&Value::Object(body))?;
        let path = format!("/api/harnesses/{}/test", encode_uri_component(profile_id));
        parse(self.execute_with_timeout("POST", &path, Some(payload), HARNESS_PROBE_TIMEOUT)?)
    }

    pub fn reset_harness(&self, profile_id: &str) -> ControlResult<HarnessResetResponse> {
        let path = format!("/api/harnesses/{}/reset", encode_uri_component(profile_id));
        parse(self.send_empty("POST", &path)?)
    }

    pub fn save_preset(&self, preset: &impl Serialize) -> ControlResult<Value> {
        self.send("POST", "/api/presets", Some(preset))
    }

    pub fn delete_preset(&self, id: &str) -> ControlResult<Value> {
        self.send_empty(
            "DELETE",
            &format!("/api/presets/{}", encode_uri_component(id)),
        )
    }

    pub fn account_conversations(&self, account_id: &str) -> ControlResult<ConversationsResponse> {
        self.get_typed(&format!("{}/conversations", account_path(account_id)))
    }

    pub fn get_mood(&self, account_id: &str) -> ControlResult<MoodResponse> {
        self.get_typed(&format!("{}/mood", account_path(account_id)))
    }

    pub fn set_mood(
        &self,
        account_id: &str,
        value: i32,
        reason: Option<&str>,
    ) -> ControlResult<Value> {
        let mut body = serde_json::Map::new();
        body.insert("value".into(), Value::from(value));
        if let Some(reason) = reason {
            body.insert("reason".into(), Value::from(reason));
        }
        self.send(
            "POST",
            &format!("{}/mood", account_path(account_id)),
            Some(&Value::Object(body)),
        )
    }

    pub fn get_cost(&self, account_id: &str) -> ControlResult<CostResponse> {
        self.get_typed(&format!("{}/cost", account_path(account_id)))
    }

    pub fn list_memory_conversations(&self, account_id: &str) -> ControlResult<MemoryListResponse> {
        self.get_typed(&format!("{}/memory", account_path(account_id)))
    }

    pub fn get_memory_files(
        &self,
        account_id: &str,
        conv_key: &str,
    ) -> ControlResult<MemoryFilesResponse> {
        self.get_typed(&memory_path(account_id, conv_key))
    }

    pub fn save_memory_files(
        &self,
        account_id: &str,
        conv_key: &str,
        patch: &impl Serialize,
    ) -> ControlResult<MemoryFilesResponse> {
        parse(self.send("PUT", &memory_path(account_id, conv_key), Some(patch))?)
    }

    pub fn recall_memory(
        &self,
        account_id: &str,
        conv_key: &str,
        query: &str,
        limit: u32,
    ) -> ControlResult<RecallResponse> {
        let query_string = format!("?q={}&limit={}", encode_uri_component(query), limit);
        self.get_typed(&format!(
            "{}/recall{}",
            memory_path(account_id, conv_key),
            query_string
        ))
    }

    pub fn list_personas(&self, account_id: &str) -> ControlResult<PersonasResponse> {
        self.get_typed(&format!("{}/personas", account_path(account_id)))
    }

    pub fn get_persona(
        &self,
        account_id: &str,
        persona_id: &str,
    ) -> ControlResult<PersonaResponse> {
        self.get_typed(&format!(
            "{}/personas/{}",
            account_path(account_id),
            encode_uri_component(persona_id)
        ))
    }

    pub fn save_persona(
        &self,
        account_id: &str,
        persona_id: &str,
        content: &str,
        activate: bool,
    ) -> ControlResult<PersonasSaveResponse> {
        let body = json!({ "content": content, "activate": activate });
        parse(self.send(
            "PUT",
            &format!(
                "{}/personas/{}",
                account_path(account_id),
                encode_uri_component(persona_id)
            ),
            Some(&body),
        )?)
    }

    pub fn delete_persona(&self, account_id: &str, persona_id: &str) -> ControlResult<Value> {
        self.send_empty(
            "DELETE",
            &format!(
                "{}/personas/{}",
                account_path(account_id),
                encode_uri_component(persona_id)
            ),
        )
    }

    pub fn persona_samples(&self) -> ControlResult<SamplesResponse> {
        self.get_typed("/api/personas/samples")
    }

    pub fn get_persona_cover(
        &self,
        account_id: &str,
        persona_id: &str,
    ) -> ControlResult<Option<Vec<u8>>> {
        let api_path = format!(
            "{}/personas/{}/cover",
            account_path(account_id),
            encode_uri_component(persona_id)
        );
        self.get_bytes_opt(&api_path)
    }

    pub fn save_persona_cover(
        &self,
        account_id: &str,
        persona_id: &str,
        data_base64: &str,
        ext: &str,
    ) -> ControlResult<Value> {
        let body = json!({ "dataBase64": data_base64, "ext": ext });
        self.send(
            "PUT",
            &format!(
                "{}/personas/{}/cover",
                account_path(account_id),
                encode_uri_component(persona_id)
            ),
            Some(&body),
        )
    }

    pub fn delete_persona_cover(&self, account_id: &str, persona_id: &str) -> ControlResult<Value> {
        self.send_empty(
            "DELETE",
            &format!(
                "{}/personas/{}/cover",
                account_path(account_id),
                encode_uri_component(persona_id)
            ),
        )
    }

    pub fn get_proactive(&self, account_id: &str) -> ControlResult<ProactiveResponse> {
        self.get_typed(&format!("{}/proactive", account_path(account_id)))
    }

    pub fn update_proactive(
        &self,
        account_id: &str,
        patch: &impl Serialize,
    ) -> ControlResult<ProactiveResponse> {
        parse(self.send(
            "PUT",
            &format!("{}/proactive", account_path(account_id)),
            Some(patch),
        )?)
    }

    pub fn get_calls(&self, account_id: &str) -> ControlResult<CallRing> {
        self.get_typed(&format!("{}/calls", account_path(account_id)))
    }

    pub fn update_calls(
        &self,
        account_id: &str,
        patch: &impl Serialize,
    ) -> ControlResult<CallRing> {
        parse(self.send(
            "PUT",
            &format!("{}/calls", account_path(account_id)),
            Some(patch),
        )?)
    }

    pub fn test_call_ring(&self, account_id: &str) -> ControlResult<CallRingTest> {
        parse(self.send(
            "POST",
            &format!("{}/calls/test", account_path(account_id)),
            None::<&Value>,
        )?)
    }

    pub fn get_logs(&self, limit: u32, account_id: Option<&str>) -> ControlResult<LogsResponse> {
        let mut path = format!("/api/logs?limit={}", limit);
        if let Some(account_id) = account_id.map(str::trim).filter(|id| !id.is_empty()) {
            path.push_str("&accountId=");
            path.push_str(&encode_uri_component(account_id));
        }
        self.get_typed(&path)
    }

    pub fn shutdown_daemon(&self) -> ControlResult<Value> {
        self.execute_with_timeout("POST", "/api/shutdown", None, SHUTDOWN_TIMEOUT)
    }

    fn get_typed<T: DeserializeOwned>(&self, path: &str) -> ControlResult<T> {
        parse(self.send_empty("GET", path)?)
    }

    fn send_empty(&self, method: &str, api_path: &str) -> ControlResult<Value> {
        self.execute(method, api_path, None)
    }

    fn send<T: Serialize + ?Sized>(
        &self,
        method: &str,
        api_path: &str,
        body: Option<&T>,
    ) -> ControlResult<Value> {
        let payload = body.map(encode_body).transpose()?;
        self.execute(method, api_path, payload)
    }

    fn execute(&self, method: &str, api_path: &str, body: Option<String>) -> ControlResult<Value> {
        self.execute_with_timeout(method, api_path, body, self.timeout)
    }

    fn execute_with_timeout(
        &self,
        method: &str,
        api_path: &str,
        body: Option<String>,
        timeout: Duration,
    ) -> ControlResult<Value> {
        let clean_method = normalize_method(method)?;
        validate_api_path(api_path)?;
        let url = format!("{}{}", self.base_url, api_path);
        // Never follow redirects so the control token cannot leave the loopback origin.
        let agent = ureq::AgentBuilder::new()
            .timeout(timeout)
            .timeout_connect(timeout)
            .redirects(0)
            .build();
        let mut request = agent.request(&clean_method, &url);
        if !self.control_token.is_empty() {
            request = request.set("X-JK-Token", &self.control_token);
        }
        let outcome = match body {
            Some(payload) => {
                request = request.set("Content-Type", "application/json");
                request.send_string(&payload)
            }
            None => request.call(),
        };
        match outcome {
            Ok(response) => {
                let status = response.status();
                let text = response
                    .into_string()
                    .map_err(|error| ControlError::Transport(error.to_string()))?;
                if status == 401 {
                    return Err(ControlError::AuthRequired);
                }
                if !(200..300).contains(&status) {
                    return Err(ControlError::Api {
                        status,
                        message: format_api_error(status, &text),
                    });
                }
                parse_success_body(&text)
            }
            Err(ureq::Error::Status(status, response)) => {
                if status == 401 {
                    return Err(ControlError::AuthRequired);
                }
                let text = response.into_string().unwrap_or_default();
                Err(ControlError::Api {
                    status,
                    message: format_api_error(status, &text),
                })
            }
            Err(ureq::Error::Transport(transport)) => {
                // ureq's Display includes the failing URL; keep the ephemeral loopback port
                // out of user-facing error text.
                Err(ControlError::Transport(transport.kind().to_string()))
            }
        }
    }

    fn get_bytes_opt(&self, api_path: &str) -> ControlResult<Option<Vec<u8>>> {
        validate_api_path(api_path)?;
        let url = format!("{}{api_path}", self.base_url);
        let mut req = ureq::get(&url).timeout(self.timeout);
        if !self.control_token.is_empty() {
            req = req.set("X-JK-Token", &self.control_token);
        }
        match req.call() {
            Ok(resp) => {
                use std::io::Read;
                let mut bytes = Vec::new();
                resp.into_reader()
                    .take(8 * 1024 * 1024 + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|err| ControlError::Transport(err.to_string()))?;
                if bytes.len() > 8 * 1024 * 1024 {
                    return Err(ControlError::Api {
                        status: 413,
                        message: "Cover image exceeds 8 MB limit".into(),
                    });
                }
                Ok(Some(bytes))
            }
            Err(ureq::Error::Status(404, _)) => Ok(None),
            Err(ureq::Error::Status(401, _)) => Err(ControlError::AuthRequired),
            Err(ureq::Error::Status(status, resp)) => {
                let text = resp.into_string().unwrap_or_default();
                let message = serde_json::from_str::<Value>(&text)
                    .ok()
                    .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or(text);
                Err(ControlError::Api { status, message })
            }
            Err(ureq::Error::Transport(transport)) => {
                Err(ControlError::Transport(transport.kind().to_string()))
            }
        }
    }
}

fn account_path(id: &str) -> String {
    format!("/api/accounts/{}", encode_uri_component(id))
}

fn memory_path(account_id: &str, conv_key: &str) -> String {
    format!(
        "{}/memory/{}",
        account_path(account_id),
        encode_uri_component(conv_key)
    )
}

fn normalize_method(method: &str) -> ControlResult<String> {
    let trimmed = method.trim();
    let clean = if trimmed.is_empty() {
        "GET".to_string()
    } else {
        trimmed.to_ascii_uppercase()
    };
    if matches!(clean.as_str(), "GET" | "POST" | "PUT" | "DELETE" | "PATCH") {
        Ok(clean)
    } else {
        Err(ControlError::InvalidMethod(clean))
    }
}

fn validate_api_path(api_path: &str) -> ControlResult<()> {
    let has_bad_chars = api_path
        .chars()
        .any(|c| c.is_control() || c.is_whitespace());
    if !api_path.starts_with("/api/") || has_bad_chars {
        return Err(ControlError::InvalidPath(api_path.to_string()));
    }
    Ok(())
}

fn normalize_base_url(raw: &str) -> ControlResult<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let refuse = || {
        ControlError::InvalidBaseUrl(format!(
            "Desktop thin shell only connects to loopback Control API, refused: {trimmed}"
        ))
    };
    let rest = trimmed.strip_prefix("http://").ok_or_else(refuse)?;
    if rest.is_empty()
        || rest.contains('/')
        || rest.contains('?')
        || rest.contains('#')
        || rest.contains('@')
        || rest.chars().any(char::is_whitespace)
    {
        return Err(refuse());
    }

    let (host, port) = if let Some(after_bracket) = rest.strip_prefix('[') {
        let end = after_bracket.find(']').ok_or_else(refuse)?;
        let host = format!("[{}]", &after_bracket[..end]);
        let remainder = &after_bracket[end + 1..];
        let port = if remainder.is_empty() {
            None
        } else if let Some(port) = remainder.strip_prefix(':') {
            Some(port)
        } else {
            return Err(refuse());
        };
        (host, port)
    } else if let Some((host, port)) = rest.rsplit_once(':') {
        if host.contains(':') {
            return Err(refuse());
        }
        (host.to_string(), Some(port))
    } else {
        (rest.to_string(), None)
    };

    if !is_loopback_host(&host) {
        return Err(refuse());
    }
    if let Some(port) = port {
        if port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return Err(refuse());
        }
        let parsed = port.parse::<u16>().map_err(|_| refuse())?;
        if parsed == 0 {
            return Err(refuse());
        }
    }
    Ok(trimmed.to_string())
}

fn encode_body<T: Serialize + ?Sized>(body: &T) -> ControlResult<String> {
    serde_json::to_string(body)
        .map_err(|error| ControlError::Json(format!("Failed to encode request body: {error}")))
}

fn parse_success_body(text: &str) -> ControlResult<Value> {
    if text.trim().is_empty() {
        return Ok(Value::Object(serde_json::Map::new()));
    }
    serde_json::from_str(text)
        .map_err(|error| ControlError::Json(format!("Invalid JSON response: {error}")))
}

fn format_api_error(status: u16, text: &str) -> String {
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        if let Some(human) = value.get("human") {
            let title = human
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|title| !title.is_empty());
            if let Some(title) = title {
                let suggestion = human
                    .get("suggestion")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                return format!("{title}\u{ff1a}{suggestion}");
            }
        }
        if let Some(error) = value.get("error").and_then(Value::as_str) {
            return error.to_string();
        }
    }
    format!("HTTP {status}")
}

fn parse<T: DeserializeOwned>(value: Value) -> ControlResult<T> {
    serde_json::from_value(value)
        .map_err(|error| ControlError::Json(format!("Unexpected Control API response: {error}")))
}

#[cfg(test)]
#[path = "control_tests.rs"]
mod tests;
