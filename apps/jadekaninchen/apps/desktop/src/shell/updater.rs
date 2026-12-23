//! Lightweight update feed check against the GitHub Releases `latest.json`.
//!
//! Feed URLs are restricted to HTTPS and the network call is isolated behind a
//! fetcher closure so decision logic stays unit-testable.

use serde::Deserialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const DEFAULT_UPDATE_FEED_URL: &str =
    "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json";
const FALLBACK_DOWNLOAD_URL: &str = "https://github.com/flssr/moonchat/releases";
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateFeedManifest {
    pub version: Option<String>,
    pub build: Option<u64>,
    pub url: Option<String>,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub release_notes: Option<String>,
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
        release_notes: Option<String>,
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
                download_url: None,
                message: None,
                checked_at: checked_at.clone(),
            },
            UpdateCheckResult::Available {
                current_version,
                latest_version,
                download_url,
                checked_at,
                ..
            } => crate::model::UpdateCheckResult {
                status: "available".into(),
                current_version: current_version.clone(),
                latest_version: latest_version.clone(),
                download_url: Some(download_url.clone()),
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
                download_url: None,
                message: Some(message.clone()),
                checked_at: checked_at.clone(),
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
    serde_json::from_str(body).map_err(|error| format!("Invalid update manifest JSON: {error}"))
}

pub fn check_for_updates(current_version: &str, feed_url: Option<&str>) -> UpdateCheckResult {
    let env_feed = std::env::var("JK_UPDATE_FEED_URL").ok();
    check_for_updates_with(
        current_version,
        None,
        feed_url,
        env_feed.as_deref(),
        |url, user_agent| fetch_update_feed(url, user_agent),
    )
}

pub fn check_for_updates_with<F>(
    current_version: &str,
    current_build: Option<u64>,
    feed_url: Option<&str>,
    env_feed_url: Option<&str>,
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
        .or_else(|| {
            env_feed_url
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .unwrap_or(DEFAULT_UPDATE_FEED_URL);

    let outcome = (|| -> Result<UpdateCheckResult, String> {
        if !feed.starts_with("https://") {
            return Err(format!("Update feed URL must use https://: {feed}"));
        }
        let request_url = append_cache_buster(feed);
        let user_agent = format!("Jadekaninchen/{current}");
        let response = fetch(&request_url, &user_agent)?;
        if !(200..300).contains(&response.status) {
            return Err(format!("HTTP {}", response.status));
        }
        let manifest = parse_update_manifest(&response.body)?;
        Ok(evaluate_manifest(
            current,
            current_build,
            &manifest,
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
    current_build: Option<u64>,
    manifest: &UpdateFeedManifest,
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
    let has_newer_build = cmp == 0
        && matches!(
            (manifest.build, current_build),
            (Some(latest_build), Some(current_build_value)) if latest_build > current_build_value
        );

    if cmp > 0 || has_newer_build {
        let download_url = manifest
            .url
            .as_deref()
            .filter(|url| url.starts_with("https://"))
            .unwrap_or(FALLBACK_DOWNLOAD_URL)
            .to_string();
        UpdateCheckResult::Available {
            current_version: current.to_string(),
            latest_version: latest,
            download_url,
            release_notes: manifest.release_notes.clone(),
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
    let agent = ureq::AgentBuilder::new()
        .timeout(HTTP_TIMEOUT)
        .redirects(0)
        .build();
    let mut current = url.to_string();
    for _ in 0..10 {
        if !current.starts_with("https://") {
            return Err(format!("Update feed URL must use https://: {current}"));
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
                let body = response
                    .into_string()
                    .map_err(|error| error.to_string())?;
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

fn resolve_update_redirect(base: &str, location: &str) -> Result<String, String> {
    if location.starts_with("https://") {
        return Ok(location.to_string());
    }
    if location.starts_with("http://") {
        return Err(format!("Update feed redirect must stay on https://: {location}"));
    }
    if location.starts_with('/') && !location.starts_with("//") {
        if let Some(scheme_end) = base.find("://") {
            let authority_start = scheme_end + 3;
            let authority_end = base[authority_start..]
                .find('/')
                .map(|index| authority_start + index)
                .unwrap_or(base.len());
            return Ok(format!("{}{}", &base[..authority_end], location));
        }
    }
    Err(format!("Update feed redirect must stay on https://: {location}"))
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
