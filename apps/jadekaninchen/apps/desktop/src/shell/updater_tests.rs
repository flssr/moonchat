use super::*;
use std::cell::RefCell;
use std::rc::Rc;

struct Captured {
    url: String,
    user_agent: String,
}

fn run_check(
    status: u16,
    body: &str,
    current_version: &str,
    feed_url: Option<&str>,
    env_feed_url: Option<&str>,
) -> (UpdateCheckResult, Option<Captured>) {
    let captured = Rc::new(RefCell::new(None));
    let sink = Rc::clone(&captured);
    let body_owned = body.to_string();
    let result = check_for_updates_with(
        current_version,
        feed_url,
        env_feed_url,
        move |url, user_agent| {
            *sink.borrow_mut() = Some(Captured {
                url: url.to_string(),
                user_agent: user_agent.to_string(),
            });
            Ok(FeedResponse {
                status,
                body: body_owned.clone(),
            })
        },
    );
    let captured = captured.borrow_mut().take();
    (result, captured)
}

#[test]
fn compare_semver_matches_old_semantics() {
    assert_eq!(compare_semver("0.2.0", "0.1.9"), 1);
    assert_eq!(compare_semver("0.1.0", "0.1.0"), 0);
    assert_eq!(compare_semver("0.1.0", "0.1.1"), -1);
    assert_eq!(compare_semver("1.10.0", "1.9.9"), 1);
    assert_eq!(compare_semver("v1.2.3", "1.2.3"), 0);
    assert_eq!(compare_semver("1.2.3-beta.1", "1.2.3"), 0);
    assert_eq!(compare_semver("1.2.3+build5", "1.2.3"), 0);
    assert_eq!(compare_semver("1.2", "1.2.0"), 0);
    assert_eq!(compare_semver("", "0.0.0"), 0);
    assert_eq!(compare_semver("not-a-version", "0.0.0"), 0);
    assert_eq!(compare_semver("2.0.0", "10.0.0"), -1);
}

#[test]
fn parses_manifest_fields_and_defaults() {
    let manifest = parse_update_manifest(
        r#"{"version":"0.2.0","url":"https://example.test/dl","sha256":"abc","size":123,"releaseNotes":"notes"}"#,
    )
    .expect("manifest parses");
    assert_eq!(manifest.version.as_deref(), Some("0.2.0"));
    assert_eq!(manifest.url.as_deref(), Some("https://example.test/dl"));
    assert_eq!(manifest.sha256.as_deref(), Some("abc"));
    assert_eq!(manifest.size, Some(123));
    assert_eq!(manifest.release_notes.as_deref(), Some("notes"));

    let empty = parse_update_manifest("{}").expect("empty manifest parses");
    assert_eq!(empty, UpdateFeedManifest::default());
    assert!(parse_update_manifest("not json").is_err());
}

#[test]
fn up_to_date_result_and_cache_buster() {
    let (result, captured) = run_check(
        200,
        r#"{"version":"0.1.0","url":"https://example.test/dl"}"#,
        "0.1.0",
        Some(
            "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json",
        ),
        None,
    );
    let captured = captured.expect("fetcher called");
    assert!(captured.url.starts_with(
        "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json?t="
    ));
    assert_eq!(captured.user_agent, "Jadekaninchen/0.1.0");
    assert_eq!(result.status(), "up-to-date");
    match result {
        UpdateCheckResult::UpToDate {
            current_version,
            latest_version,
            checked_at,
        } => {
            assert_eq!(current_version, "0.1.0");
            assert_eq!(latest_version, "0.1.0");
            assert!(!checked_at.is_empty());
        }
        other => panic!("expected up-to-date, got {other:?}"),
    }
}

#[test]
fn available_result_includes_url_and_release_notes() {
    let (result, captured) = run_check(
        200,
        r#"{"version":"0.2.0","url":"https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip","releaseNotes":"Fixes"}"#,
        "0.1.0",
        Some(
            "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json?channel=beta",
        ),
        None,
    );
    let captured = captured.expect("fetcher called");
    assert!(captured.url.starts_with(
        "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json?channel=beta&t="
    ));
    assert_eq!(captured.user_agent, "Jadekaninchen/0.1.0");
    assert_eq!(result.status(), "available");
    match result {
        UpdateCheckResult::Available {
            current_version,
            latest_version,
            download_url,
            release_notes,
            checked_at,
            ..
        } => {
            assert_eq!(current_version, "0.1.0");
            assert_eq!(latest_version, "0.2.0");
            assert_eq!(
                download_url,
                "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip"
            );
            assert_eq!(release_notes.as_deref(), Some("Fixes"));
            assert!(!checked_at.is_empty());
        }
        other => panic!("expected available, got {other:?}"),
    }
}

#[test]
fn available_falls_back_to_release_page_only_when_url_is_missing() {
    let (result, _) = run_check(
        200,
        r#"{"version":"0.2.0","sha256":"abc","size":123,"installerSha256":"def","installerSize":456}"#,
        "0.1.0",
        None,
        None,
    );
    match result {
        UpdateCheckResult::Available {
            download_url,
            sha256,
            size,
            installer_url,
            installer_sha256,
            installer_size,
            release_notes,
            ..
        } => {
            assert_eq!(download_url, "https://github.com/flssr/moonchat/releases");
            assert_eq!(sha256, None);
            assert_eq!(size, None);
            assert_eq!(installer_url, None);
            assert_eq!(installer_sha256, None);
            assert_eq!(installer_size, None);
            assert_eq!(release_notes, None);
        }
        other => panic!("expected available, got {other:?}"),
    }
}

#[test]
fn rejects_untrusted_download_and_installer_urls() {
    for (body, expected) in [
        (
            r#"{"version":"0.2.0","url":"http://insecure.test/dl"}"#,
            "Rejected untrusted update URL",
        ),
        (
            r#"{"version":"0.2.0","url":"https://evil.example.com/dl"}"#,
            "Rejected untrusted update URL",
        ),
        (
            r#"{"version":"0.2.0","installerUrl":"https://evil.example.com/setup.exe"}"#,
            "Rejected untrusted installer update URL",
        ),
    ] {
        let (result, _) = run_check(200, body, "0.1.0", None, None);
        match result {
            UpdateCheckResult::Error { message, .. } => {
                assert!(message.contains(expected), "{message}");
            }
            other => panic!("expected error, got {other:?}"),
        }
    }
}

#[test]
fn ignores_unknown_build_field_under_semver_contract() {
    let same_version_higher_build = r#"{"version":"0.1.0","build":99}"#;
    let (up_to_date, _) = run_check(200, same_version_higher_build, "0.1.0", None, None);
    assert!(matches!(up_to_date, UpdateCheckResult::UpToDate { .. }));

    let newer_version_low_build = r#"{"version":"0.1.1","build":1}"#;
    let (available, _) = run_check(200, newer_version_low_build, "0.1.0", None, None);
    assert!(matches!(available, UpdateCheckResult::Available { .. }));
}

#[test]
fn parses_ci_release_manifest_shape() {
    let body = r#"{"version":"0.2.0","sha256":"0123456789abcdef","size":42000,"url":"https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/Jadekaninchen-win.zip"}"#;
    let (available, _) = run_check(200, body, "0.1.0", None, None);
    match available {
        UpdateCheckResult::Available {
            current_version,
            latest_version,
            download_url,
            ..
        } => {
            assert_eq!(current_version, "0.1.0");
            assert_eq!(latest_version, "0.2.0");
            assert_eq!(
                download_url,
                "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/Jadekaninchen-win.zip"
            );
        }
        other => panic!("expected available, got {other:?}"),
    }

    let (up_to_date, _) = run_check(200, body, "0.2.0", None, None);
    assert!(matches!(up_to_date, UpdateCheckResult::UpToDate { .. }));
}

#[test]
fn maps_http_and_manifest_errors() {
    let (http_error, _) = run_check(404, "Not Found", "0.1.0", None, None);
    match http_error {
        UpdateCheckResult::Error { message, .. } => assert_eq!(message, "HTTP 404"),
        other => panic!("expected error, got {other:?}"),
    }

    let (missing_version, _) = run_check(200, r#"{"size":1}"#, "0.1.0", None, None);
    match missing_version {
        UpdateCheckResult::Error { message, .. } => {
            assert_eq!(message, "Update manifest is missing the version field");
        }
        other => panic!("expected error, got {other:?}"),
    }

    let (blank_version, _) = run_check(200, r#"{"version":"   "}"#, "0.1.0", None, None);
    match blank_version {
        UpdateCheckResult::Error { message, .. } => {
            assert_eq!(message, "Update manifest is missing the version field");
        }
        other => panic!("expected error, got {other:?}"),
    }

    let (bad_json, _) = run_check(200, "{oops", "0.1.0", None, None);
    match bad_json {
        UpdateCheckResult::Error { message, .. } => {
            assert!(message.contains("Invalid update manifest JSON"));
        }
        other => panic!("expected error, got {other:?}"),
    }

    let result = check_for_updates_with(
        "0.1.0",
        Some(
            "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json",
        ),
        None,
        |_, _| Err("network down".into()),
    );
    match result {
        UpdateCheckResult::Error { message, .. } => assert_eq!(message, "network down"),
        other => panic!("expected error, got {other:?}"),
    }
}

#[test]
fn rejects_non_https_feed_without_fetching() {
    let called = std::cell::Cell::new(false);
    let result = check_for_updates_with(
        "0.1.0",
        Some("http://example.test/latest.json"),
        None,
        |_, _| {
            called.set(true);
            Ok(FeedResponse {
                status: 200,
                body: "{}".into(),
            })
        },
    );
    assert!(!called.get());
    match result {
        UpdateCheckResult::Error { message, .. } => {
            assert!(message.contains("https://"), "{message}");
        }
        other => panic!("expected error, got {other:?}"),
    }
    assert!(fetch_update_feed("http://example.test/latest.json", "ua").is_err());
    assert_eq!(
        resolve_update_redirect(
            "https://github.com/flssr/moonchat/releases/latest/latest.json?t=1",
            "https://objects.githubusercontent.com/latest.json"
        )
        .unwrap(),
        "https://objects.githubusercontent.com/latest.json"
    );
    assert_eq!(
        resolve_update_redirect("https://github.com/a/b.json", "/cdn/latest.json").unwrap(),
        "https://github.com/cdn/latest.json"
    );
    assert!(
        resolve_update_redirect("https://github.com/a.json", "http://github.com/a.json").is_err()
    );
    assert!(resolve_update_redirect("https://github.com/a.json", "//evil.test/a.json").is_err());
    assert!(
        resolve_update_redirect("https://github.com/a.json", "ftp://github.com/a.json").is_err()
    );
}

#[test]
fn allows_trusted_update_hosts_and_rejects_untrusted_https_urls() {
    for url in [
        "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip",
        "https://objects.githubusercontent.com/file.zip",
        "https://release-assets.githubusercontent.com/file.zip",
    ] {
        assert!(is_allowed_update_url(url), "{url}");
    }
    for url in [
        "https://evil.example.com/Jadekaninchen.zip",
        "https://github.com.evil.example.com/Jadekaninchen.zip",
        "https://evil.example.com@github.com/Jadekaninchen.zip",
        r"https://evil.example.com\@github.com/Jadekaninchen.zip",
        r"https://github.com\evil.example.com/Jadekaninchen.zip",
    ] {
        assert!(!is_allowed_update_url(url), "{url}");
    }

    assert_eq!(
        resolve_update_redirect("https://github.com?t=1", "/cdn/latest.json").unwrap(),
        "https://github.com/cdn/latest.json"
    );
    assert_eq!(
        resolve_update_redirect("https://github.com#frag", "/cdn/latest.json").unwrap(),
        "https://github.com/cdn/latest.json"
    );

    assert!(resolve_update_redirect(
        "https://github.com/flssr/moonchat/releases/latest/latest.json",
        "https://evil.example.com/Jadekaninchen.zip"
    )
    .is_err());
    assert!(fetch_update_feed("https://evil.example.com/latest.json", "ua").is_err());

    let called = std::cell::Cell::new(false);
    let result = check_for_updates_with(
        "0.1.0",
        Some("https://evil.example.com/latest.json"),
        None,
        |_, _| {
            called.set(true);
            Ok(FeedResponse {
                status: 200,
                body: r#"{"version":"0.2.0"}"#.into(),
            })
        },
    );
    assert!(!called.get());
    match result {
        UpdateCheckResult::Error { message, .. } => {
            assert!(message.contains("trusted host"), "{message}");
        }
        other => panic!("expected error, got {other:?}"),
    }
}

#[test]
fn feed_priority_and_current_version_defaults() {
    let (from_env, captured) = run_check(
        200,
        r#"{"version":"0.0.0"}"#,
        "",
        None,
        Some("https://github.com/flssr/env/latest.json"),
    );
    let captured = captured.expect("fetcher called");
    assert!(captured
        .url
        .starts_with("https://github.com/flssr/env/latest.json?t="));
    assert_eq!(captured.user_agent, "Jadekaninchen/0.0.0");
    match from_env {
        UpdateCheckResult::UpToDate {
            current_version, ..
        } => assert_eq!(current_version, "0.0.0"),
        other => panic!("expected up-to-date, got {other:?}"),
    }

    let (_, explicit) = run_check(
        200,
        r#"{"version":"0.0.0"}"#,
        "0.1.0",
        Some("https://github.com/flssr/explicit/latest.json"),
        Some("https://github.com/flssr/env/latest.json"),
    );
    assert!(explicit
        .expect("fetcher called")
        .url
        .starts_with("https://github.com/flssr/explicit/latest.json?t="));

    let (_, default_feed) = run_check(200, r#"{"version":"0.0.0"}"#, "0.1.0", None, None);
    assert!(default_feed
        .expect("fetcher called")
        .url
        .starts_with(DEFAULT_UPDATE_FEED_URL));
}

#[test]
fn converts_result_to_model_dto() {
    let (up_to_date, _) = run_check(200, r#"{"version":"0.1.0"}"#, "0.1.0", None, None);
    let model = up_to_date.to_model();
    assert_eq!(model.status, "up-to-date");
    assert_eq!(model.latest_version, "0.1.0");
    assert_eq!(model.download_url, None);

    let (available, _) = run_check(
        200,
        r#"{"version":"0.2.0","url":"https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip"}"#,
        "0.1.0",
        None,
        None,
    );
    let model = available.to_model();
    assert_eq!(model.status, "available");
    assert_eq!(
        model.download_url.as_deref(),
        Some("https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip")
    );

    let (error, _) = run_check(500, "", "0.1.0", None, None);
    let model = error.to_model();
    assert_eq!(model.status, "error");
    assert_eq!(model.message.as_deref(), Some("HTTP 500"));
}

#[test]
fn parses_schema_v1_manifest_with_installer_and_ignores_unknown_fields() {
    let body = "\u{feff}{\"schemaVersion\":1,\"product\":\"jadekaninchen\",\"channel\":\"stable\",\"version\":\"0.2.0\",\"publishedAt\":\"2026-12-28T00:00:00Z\",\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\",\"size\":42000,\"url\":\"https://github.com/flssr/moonchat/releases/download/jadekaninchen-v0.2.0/Jadekaninchen-0.2.0-win-x64.zip\",\"installerUrl\":\"https://github.com/flssr/moonchat/releases/download/jadekaninchen-v0.2.0/Jadekaninchen-Setup-0.2.0.exe\",\"installerSha256\":\"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\",\"installerSize\":45000,\"releaseNotesUrl\":\"https://github.com/flssr/moonchat/releases/tag/jadekaninchen-v0.2.0\",\"futureFlag\":true}";
    let (result, _) = run_check(200, body, "0.1.0", None, None);
    let model = result.to_model();
    assert_eq!(model.status, "available");
    assert_eq!(model.latest_version, "0.2.0");
    assert_eq!(
        model.sha256.as_deref(),
        Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    );
    assert_eq!(model.size, Some(42000));
    assert_eq!(
        model.installer_url.as_deref(),
        Some("https://github.com/flssr/moonchat/releases/download/jadekaninchen-v0.2.0/Jadekaninchen-Setup-0.2.0.exe")
    );
    assert_eq!(
        model.installer_sha256.as_deref(),
        Some("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
    );
    assert_eq!(model.installer_size, Some(45000));
}

#[test]
fn filters_untrusted_release_notes_url_and_keeps_allowlisted_host() {
    let untrusted_body = r#"{"version":"0.2.0","url":"https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip","releaseNotesUrl":"https://evil.example.com/fake-setup.exe"}"#;
    let (untrusted_result, _) = run_check(200, untrusted_body, "0.1.0", None, None);
    match untrusted_result {
        UpdateCheckResult::Available {
            release_notes_url, ..
        } => assert_eq!(release_notes_url, None),
        other => panic!("expected available, got {other:?}"),
    }

    let userinfo_body = r#"{"version":"0.2.0","url":"https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip","releaseNotesUrl":"https://evil.example.com@github.com/flssr/moonchat/releases/tag/v0.2.0"}"#;
    let (userinfo_result, _) = run_check(200, userinfo_body, "0.1.0", None, None);
    match userinfo_result {
        UpdateCheckResult::Available {
            release_notes_url, ..
        } => assert_eq!(release_notes_url, None),
        other => panic!("expected available, got {other:?}"),
    }

    let trusted_body = r#"{"version":"0.2.0","url":"https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen.zip","releaseNotesUrl":"https://github.com/flssr/moonchat/releases/tag/jadekaninchen-v0.2.0"}"#;
    let (trusted_result, _) = run_check(200, trusted_body, "0.1.0", None, None);
    match trusted_result {
        UpdateCheckResult::Available {
            release_notes_url, ..
        } => assert_eq!(
            release_notes_url.as_deref(),
            Some("https://github.com/flssr/moonchat/releases/tag/jadekaninchen-v0.2.0")
        ),
        other => panic!("expected available, got {other:?}"),
    }
}

#[test]
fn canary_channel_offers_prerelease_for_same_core_semver() {
    let body = r#"{"schemaVersion":1,"channel":"canary","version":"0.1.0-canary.42","url":"https://github.com/flssr/moonchat/releases/download/canary/Jadekaninchen.zip","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}"#;
    let result = check_for_updates_with_channel(
        "0.1.0",
        UpdateChannel::Canary,
        Some(CANARY_UPDATE_FEED_URL),
        |_url, _ua| {
            Ok(FeedResponse {
                status: 200,
                body: body.into(),
            })
        },
    );
    assert_eq!(result.status(), "available");
}
