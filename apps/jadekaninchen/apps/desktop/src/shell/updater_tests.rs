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
    current_build: Option<u64>,
    feed_url: Option<&str>,
    env_feed_url: Option<&str>,
) -> (UpdateCheckResult, Option<Captured>) {
    let captured = Rc::new(RefCell::new(None));
    let sink = Rc::clone(&captured);
    let body_owned = body.to_string();
    let result = check_for_updates_with(
        current_version,
        current_build,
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
        r#"{"version":"0.2.0","build":7,"url":"https://example.test/dl","sha256":"abc","size":123,"releaseNotes":"notes"}"#,
    )
    .expect("manifest parses");
    assert_eq!(manifest.version.as_deref(), Some("0.2.0"));
    assert_eq!(manifest.build, Some(7));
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
        None,
        Some("https://example.test/latest.json"),
        None,
    );
    let captured = captured.expect("fetcher called");
    assert!(captured
        .url
        .starts_with("https://example.test/latest.json?t="));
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
        r#"{"version":"0.2.0","url":"https://example.test/dl","releaseNotes":"Fixes"}"#,
        "0.1.0",
        None,
        Some("https://example.test/latest.json?channel=beta"),
        None,
    );
    let captured = captured.expect("fetcher called");
    assert!(captured
        .url
        .starts_with("https://example.test/latest.json?channel=beta&t="));
    assert_eq!(captured.user_agent, "Jadekaninchen/0.1.0");
    assert_eq!(result.status(), "available");
    match result {
        UpdateCheckResult::Available {
            current_version,
            latest_version,
            download_url,
            release_notes,
            checked_at,
        } => {
            assert_eq!(current_version, "0.1.0");
            assert_eq!(latest_version, "0.2.0");
            assert_eq!(download_url, "https://example.test/dl");
            assert_eq!(release_notes.as_deref(), Some("Fixes"));
            assert!(!checked_at.is_empty());
        }
        other => panic!("expected available, got {other:?}"),
    }
}

#[test]
fn available_falls_back_to_release_page_without_https_url() {
    for body in [
        r#"{"version":"0.2.0"}"#,
        r#"{"version":"0.2.0","url":"http://insecure.test/dl"}"#,
    ] {
        let (result, _) = run_check(200, body, "0.1.0", None, None, None);
        match result {
            UpdateCheckResult::Available {
                download_url,
                release_notes,
                ..
            } => {
                assert_eq!(download_url, "https://github.com/flssr/moonchat/releases");
                assert_eq!(release_notes, None);
            }
            other => panic!("expected available, got {other:?}"),
        }
    }
}

#[test]
fn newer_build_with_same_version_is_available() {
    let manifest = r#"{"version":"0.1.0","build":12}"#;
    let (available, _) = run_check(200, manifest, "0.1.0", Some(11), None, None);
    assert!(matches!(available, UpdateCheckResult::Available { .. }));
    let (up_to_date, _) = run_check(200, manifest, "0.1.0", Some(12), None, None);
    assert!(matches!(up_to_date, UpdateCheckResult::UpToDate { .. }));
    let (no_current_build, _) = run_check(200, manifest, "0.1.0", None, None, None);
    assert!(matches!(
        no_current_build,
        UpdateCheckResult::UpToDate { .. }
    ));
}

#[test]
fn maps_http_and_manifest_errors() {
    let (http_error, _) = run_check(404, "Not Found", "0.1.0", None, None, None);
    match http_error {
        UpdateCheckResult::Error { message, .. } => assert_eq!(message, "HTTP 404"),
        other => panic!("expected error, got {other:?}"),
    }

    let (missing_version, _) = run_check(200, r#"{"build":1}"#, "0.1.0", None, None, None);
    match missing_version {
        UpdateCheckResult::Error { message, .. } => {
            assert_eq!(message, "Update manifest is missing the version field");
        }
        other => panic!("expected error, got {other:?}"),
    }

    let (blank_version, _) = run_check(200, r#"{"version":"   "}"#, "0.1.0", None, None, None);
    match blank_version {
        UpdateCheckResult::Error { message, .. } => {
            assert_eq!(message, "Update manifest is missing the version field");
        }
        other => panic!("expected error, got {other:?}"),
    }

    let (bad_json, _) = run_check(200, "{oops", "0.1.0", None, None, None);
    match bad_json {
        UpdateCheckResult::Error { message, .. } => {
            assert!(message.contains("Invalid update manifest JSON"));
        }
        other => panic!("expected error, got {other:?}"),
    }

    let result = check_for_updates_with(
        "0.1.0",
        None,
        Some("https://example.test/latest.json"),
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
        None,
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
        resolve_update_redirect("https://example.com/a/b.json", "/cdn/latest.json").unwrap(),
        "https://example.com/cdn/latest.json"
    );
    assert!(
        resolve_update_redirect("https://example.com/a.json", "http://example.com/a.json").is_err()
    );
    assert!(resolve_update_redirect("https://example.com/a.json", "//evil.test/a.json").is_err());
}

#[test]
fn feed_priority_and_current_version_defaults() {
    let (from_env, captured) = run_check(
        200,
        r#"{"version":"0.0.0"}"#,
        "",
        None,
        None,
        Some("https://env.test/latest.json"),
    );
    let captured = captured.expect("fetcher called");
    assert!(captured.url.starts_with("https://env.test/latest.json?t="));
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
        None,
        Some("https://explicit.test/latest.json"),
        Some("https://env.test/latest.json"),
    );
    assert!(explicit
        .expect("fetcher called")
        .url
        .starts_with("https://explicit.test/latest.json?t="));

    let (_, default_feed) = run_check(200, r#"{"version":"0.0.0"}"#, "0.1.0", None, None, None);
    assert!(default_feed
        .expect("fetcher called")
        .url
        .starts_with(DEFAULT_UPDATE_FEED_URL));
}

#[test]
fn converts_result_to_model_dto() {
    let (up_to_date, _) = run_check(200, r#"{"version":"0.1.0"}"#, "0.1.0", None, None, None);
    let model = up_to_date.to_model();
    assert_eq!(model.status, "up-to-date");
    assert_eq!(model.latest_version, "0.1.0");
    assert_eq!(model.download_url, None);

    let (available, _) = run_check(
        200,
        r#"{"version":"0.2.0","url":"https://example.test/dl"}"#,
        "0.1.0",
        None,
        None,
        None,
    );
    let model = available.to_model();
    assert_eq!(model.status, "available");
    assert_eq!(
        model.download_url.as_deref(),
        Some("https://example.test/dl")
    );

    let (error, _) = run_check(500, "", "0.1.0", None, None, None);
    let model = error.to_model();
    assert_eq!(model.status, "error");
    assert_eq!(model.message.as_deref(), Some("HTTP 500"));
}
