//! Update feed check against GitHub Releases `latest.json` (Schema v1).
//!
//! Feed URLs are restricted to HTTPS and the network call is isolated behind a
//! fetcher closure so decision logic stays unit-testable.

use serde::Deserialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DEFAULT_UPDATE_FEED_URL: &str =
    "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json";
pub const CANARY_UPDATE_FEED_URL: &str =
    "https://github.com/flssr/moonchat/releases/download/jadekaninchen-canary/latest.json";
const FALLBACK_DOWNLOAD_URL: &str = "https://github.com/flssr/moonchat/releases";
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const DEFAULT_ALLOWED_UPDATE_HOSTS: [&str; 3] = [
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];
const EXTRA_ALLOWED_UPDATE_HOSTS: Option<&str> = option_env!("MONDCHAT_UPDATE_ALLOWED_HOSTS");

fn update_url_host(url: &str) -> Option<String> {
    let rest = url.strip_prefix("https://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return None;
    }
    let host = if authority.starts_with('[') {
        let end = authority.find(']')?;
        &authority[..=end]
    } else {
        authority.split(':').next()?
    };
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn is_allowed_update_host(host: &str) -> bool {
    if DEFAULT_ALLOWED_UPDATE_HOSTS
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(host))
    {
        return true;
    }
    EXTRA_ALLOWED_UPDATE_HOSTS
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .any(|entry| entry.eq_ignore_ascii_case(host))
        })
        .unwrap_or(false)
}

pub(crate) fn is_allowed_update_url(url: &str) -> bool {
    update_url_host(url)
        .map(|host| is_allowed_update_host(&host))
        .unwrap_or(false)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum UpdateChannel {
    #[default]
    Stable,
    Canary,
}

impl UpdateChannel {
    pub const fn as_str(self) -> &'static str {
        match self {
            UpdateChannel::Stable => "stable",
            UpdateChannel::Canary => "canary",
        }
    }

    pub const fn feed_url(self) -> &'static str {
        match self {
            UpdateChannel::Stable => DEFAULT_UPDATE_FEED_URL,
            UpdateChannel::Canary => CANARY_UPDATE_FEED_URL,
        }
    }

    pub fn from_code(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("canary") => UpdateChannel::Canary,
            _ => UpdateChannel::Stable,
        }
    }
}

/// Semver-only manifest contract: unknown fields (including any future fields or
/// legacy `build`) are safely ignored and version ordering uses semver only.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateFeedManifest {
    pub schema_version: Option<u32>,
    pub product: Option<String>,
    pub channel: Option<String>,
    pub version: Option<String>,
    pub published_at: Option<String>,
    pub url: Option<String>,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub installer_url: Option<String>,
    pub installer_sha256: Option<String>,
    pub installer_size: Option<u64>,
    pub release_notes: Option<String>,
    pub release_notes_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FeedResponse {
    pub status: u16,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateCheckResult {
    UpToDate {
        current_version: String,
        latest_version: String,
        checked_at: String,
    },
    Available {
        current_version: String,
        latest_version: String,
        download_url: String,
        sha256: Option<String>,
        size: Option<u64>,
        installer_url: Option<String>,
        installer_sha256: Option<String>,
        installer_size: Option<u64>,
        release_notes: Option<String>,
        release_notes_url: Option<String>,
        channel: Option<String>,
        checked_at: String,
    },
    Error {
        current_version: String,
        message: String,
        checked_at: String,
    },
}

impl UpdateCheckResult {
    pub fn status(&self) -> &'static str {
        match self {
            UpdateCheckResult::UpToDate { .. } => "up-to-date",
            UpdateCheckResult::Available { .. } => "available",
            UpdateCheckResult::Error { .. } => "error",
        }
    }

    pub fn to_model(&self) -> crate::model::UpdateCheckResult {
        match self {
            UpdateCheckResult::UpToDate {
                current_version,
                latest_version,
                checked_at,
            } => crate::model::UpdateCheckResult {
                status: "up-to-date".into(),
                current_version: current_version.clone(),
                latest_version: latest_version.clone(),
                checked_at: checked_at.clone(),
                ..Default::default()
            },
            UpdateCheckResult::Available {
                current_version,
                latest_version,
                download_url,
                sha256,
                size,
                installer_url,
                installer_sha256,
                installer_size,
                release_notes_url,
                channel,
                checked_at,
                ..
            } => crate::model::UpdateCheckResult {
                status: "available".into(),
                current_version: current_version.clone(),
                latest_version: latest_version.clone(),
                download_url: Some(download_url.clone()),
                sha256: sha256.clone(),
                size: *size,
                installer_url: installer_url.clone(),
                installer_sha256: installer_sha256.clone(),
                installer_size: *installer_size,
                release_notes_url: release_notes_url.clone(),
                channel: channel.clone(),
                message: None,
                checked_at: checked_at.clone(),
            },
            UpdateCheckResult::Error {
                current_version,
                message,
                checked_at,
            } => crate::model::UpdateCheckResult {
                status: "error".into(),
                current_version: current_version.clone(),
                latest_version: String::new(),
                message: Some(message.clone()),
                checked_at: checked_at.clone(),
                ..Default::default()
            },
        }
    }
}

pub fn compare_semver(a: &str, b: &str) -> i32 {
    let pa = parse_version_parts(a);
    let pb = parse_version_parts(b);
    for index in 0..3 {
        if pa[index] != pb[index] {
            return if pa[index] > pb[index] { 1 } else { -1 };
        }
    }
    0
}

pub fn parse_update_manifest(body: &str) -> Result<UpdateFeedManifest, String> {
    let cleaned = body.strip_prefix('\u{feff}').unwrap_or(body);
    serde_json::from_str(cleaned).map_err(|error| format!("Invalid update manifest JSON: {error}"))
}

pub fn check_for_updates(current_version: &str, feed_url: Option<&str>) -> UpdateCheckResult {
    let env_feed = std::env::var("JK_UPDATE_FEED_URL").ok();
    check_for_updates_with(
        current_version,
        feed_url,
        env_feed.as_deref(),
        fetch_update_feed,
    )
}

pub fn check_for_updates_on_channel(
    current_version: &str,
    channel: UpdateChannel,
) -> UpdateCheckResult {
    let env_feed = std::env::var("JK_UPDATE_FEED_URL").ok();
    let feed = env_feed
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(channel.feed_url());
    check_for_updates_with_channel(current_version, channel, Some(feed), fetch_update_feed)
}

pub fn check_for_updates_with<F>(
    current_version: &str,
    feed_url: Option<&str>,
    env_feed_url: Option<&str>,
    fetch: F,
) -> UpdateCheckResult
where
    F: FnOnce(&str, &str) -> Result<FeedResponse, String>,
{
    let feed = feed_url
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            env_feed_url
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or(DEFAULT_UPDATE_FEED_URL);
    check_for_updates_with_channel(current_version, UpdateChannel::Stable, Some(feed), fetch)
}

pub fn check_for_updates_with_channel<F>(
    current_version: &str,
    target_channel: UpdateChannel,
    feed_url: Option<&str>,
    fetch: F,
) -> UpdateCheckResult
where
    F: FnOnce(&str, &str) -> Result<FeedResponse, String>,
{
    let checked_at = now_iso_utc();
    let current = current_version.trim();
    let current = if current.is_empty() { "0.0.0" } else { current };
    let feed = feed_url
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(target_channel.feed_url());

    let outcome = (|| -> Result<UpdateCheckResult, String> {
        if !feed.starts_with("https://") {
            return Err(format!("Update feed URL must use https://: {feed}"));
        }
        if !is_allowed_update_url(feed) {
            return Err(format!(
                "Update feed URL must use https:// on a trusted host: {feed}"
            ));
        }
        let request_url = append_cache_buster(feed);
        let user_agent = format!("Jadekaninchen/{current}");
        let response = fetch(&request_url, &user_agent)?;
        if !(200..300).contains(&response.status) {
            return Err(format!("HTTP {}", response.status));
        }
        let manifest = parse_update_manifest(&response.body)?;
        Ok(evaluate_manifest_for_channel(
            current,
            &manifest,
            target_channel,
            &checked_at,
        ))
    })();

    match outcome {
        Ok(result) => result,
        Err(message) => UpdateCheckResult::Error {
            current_version: current.to_string(),
            message,
            checked_at,
        },
    }
}

pub fn evaluate_manifest(
    current_version: &str,
    manifest: &UpdateFeedManifest,
    checked_at: &str,
) -> UpdateCheckResult {
    evaluate_manifest_for_channel(current_version, manifest, UpdateChannel::Stable, checked_at)
}

pub fn evaluate_manifest_for_channel(
    current_version: &str,
    manifest: &UpdateFeedManifest,
    target_channel: UpdateChannel,
    checked_at: &str,
) -> UpdateCheckResult {
    let current = current_version.trim();
    let current = if current.is_empty() { "0.0.0" } else { current };
    let latest = manifest
        .version
        .as_deref()
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if latest.is_empty() {
        return UpdateCheckResult::Error {
            current_version: current.to_string(),
            message: "Update manifest is missing the version field".into(),
            checked_at: checked_at.to_string(),
        };
    }

    let cmp = compare_semver(&latest, current);
    // Switching onto canary offers the canary prerelease even when major.minor.patch matches.
    let is_canary_offer = target_channel == UpdateChannel::Canary && latest != current;
    if cmp > 0 || is_canary_offer {
        let raw_download_url = manifest
            .url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty());
        if let Some(url) = raw_download_url {
            if !is_allowed_update_url(url) {
                return UpdateCheckResult::Error {
                    current_version: current.to_string(),
                    message: format!("Rejected untrusted update URL: {url}"),
                    checked_at: checked_at.to_string(),
                };
            }
        }
        let raw_installer_url = manifest
            .installer_url
            .as_deref()
            .map(str::trim)
            .filter(|url| !url.is_empty());
        if let Some(url) = raw_installer_url {
            if !is_allowed_update_url(url) {
                return UpdateCheckResult::Error {
                    current_version: current.to_string(),
                    message: format!("Rejected untrusted installer update URL: {url}"),
                    checked_at: checked_at.to_string(),
                };
            }
        }
        let uses_fallback = raw_download_url.is_none();
        let download_url = raw_download_url
            .unwrap_or(FALLBACK_DOWNLOAD_URL)
            .to_string();
        let release_notes_url = manifest
            .release_notes_url
            .as_deref()
            .map(str::trim)
            .filter(|url| is_allowed_update_url(url))
            .map(str::to_string);
        UpdateCheckResult::Available {
            current_version: current.to_string(),
            latest_version: latest,
            download_url,
            sha256: if uses_fallback {
                None
            } else {
                manifest
                    .sha256
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
            },
            size: if uses_fallback {
                None
            } else {
                manifest.size.filter(|&n| n > 0)
            },
            installer_url: raw_installer_url.map(str::to_string),
            installer_sha256: if raw_installer_url.is_some() {
                manifest
                    .installer_sha256
                    .as_deref()
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .map(str::to_string)
            } else {
                None
            },
            installer_size: if raw_installer_url.is_some() {
                manifest.installer_size.filter(|&n| n > 0)
            } else {
                None
            },
            release_notes: manifest.release_notes.clone(),
            release_notes_url,
            channel: manifest
                .channel
                .clone()
                .or_else(|| Some(target_channel.as_str().to_string())),
            checked_at: checked_at.to_string(),
        }
    } else {
        UpdateCheckResult::UpToDate {
            current_version: current.to_string(),
            latest_version: latest,
            checked_at: checked_at.to_string(),
        }
    }
}

pub fn fetch_update_feed(url: &str, user_agent: &str) -> Result<FeedResponse, String> {
    if !url.starts_with("https://") {
        return Err(format!("Update feed URL must use https://: {url}"));
    }
    if !is_allowed_update_url(url) {
        return Err(format!(
            "Update feed URL must use https:// on a trusted host: {url}"
        ));
    }
    let agent = ureq::AgentBuilder::new()
        .timeout(HTTP_TIMEOUT)
        .redirects(0)
        .build();
    let mut current = url.to_string();
    for _ in 0..10 {
        if !current.starts_with("https://") {
            return Err(format!("Update feed URL must use https://: {current}"));
        }
        if !is_allowed_update_url(&current) {
            return Err(format!(
                "Update feed URL must use https:// on a trusted host: {current}"
            ));
        }
        match agent
            .get(&current)
            .set("Accept", "application/json")
            .set("User-Agent", user_agent)
            .call()
        {
            Ok(response) => {
                let status = response.status();
                if (300..400).contains(&status) {
                    let location = response.header("location").unwrap_or("").trim().to_string();
                    if location.is_empty() {
                        return Err(format!(
                            "Update feed redirect missing Location: HTTP {status}"
                        ));
                    }
                    current = resolve_update_redirect(&current, &location)?;
                    continue;
                }
                let body = response.into_string().map_err(|error| error.to_string())?;
                return Ok(FeedResponse { status, body });
            }
            Err(ureq::Error::Status(status, response)) => {
                return Ok(FeedResponse {
                    status,
                    body: response.into_string().unwrap_or_default(),
                });
            }
            Err(ureq::Error::Transport(transport)) => {
                return Err(transport.kind().to_string());
            }
        }
    }
    Err("Update feed exceeded redirect limit".into())
}

pub(crate) fn resolve_update_redirect(base: &str, location: &str) -> Result<String, String> {
    if location.starts_with("https://") {
        if !is_allowed_update_url(location) {
            return Err(format!(
                "Update redirect must use https:// on a trusted host: {location}"
            ));
        }
        return Ok(location.to_string());
    }
    if location.starts_with("http://") {
        return Err(format!(
            "Update feed redirect must stay on https://: {location}"
        ));
    }
    if location.starts_with('/') && !location.starts_with("//") {
        if let Some(scheme_end) = base.find("://") {
            let authority_start = scheme_end + 3;
            let authority_end = base[authority_start..]
                .find(['/', '?', '#'])
                .map(|index| authority_start + index)
                .unwrap_or(base.len());
            let resolved = format!("{}{}", &base[..authority_end], location);
            if !is_allowed_update_url(&resolved) {
                return Err(format!(
                    "Update redirect must use https:// on a trusted host: {resolved}"
                ));
            }
            return Ok(resolved);
        }
    }
    Err(format!(
        "Update feed redirect must stay on https://: {location}"
    ))
}

fn append_cache_buster(feed: &str) -> String {
    let separator = if feed.contains('?') { '&' } else { '?' };
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    format!("{feed}{separator}t={millis}")
}

fn now_iso_utc() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

fn parse_version_parts(version: &str) -> [i64; 3] {
    let trimmed = version.trim();
    let trimmed = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = trimmed.split(['-', '+']).next().unwrap_or("");
    let mut parts = [0i64; 3];
    for (index, segment) in core.split('.').take(3).enumerate() {
        parts[index] = parse_leading_int(segment);
    }
    parts
}

fn parse_leading_int(segment: &str) -> i64 {
    let mut value: i64 = 0;
    let mut saw_digit = false;
    for character in segment.trim_start().chars() {
        let Some(digit) = character.to_digit(10) else {
            break;
        };
        saw_digit = true;
        value = value.saturating_mul(10).saturating_add(i64::from(digit));
    }
    if saw_digit {
        value
    } else {
        0
    }
}

#[cfg(test)]
#[path = "updater_tests.rs"]
mod tests;
