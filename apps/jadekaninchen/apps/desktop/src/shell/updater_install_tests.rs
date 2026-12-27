use super::*;
use crate::shell::test_support::temp_dir as unique_temp_dir;
use crate::shell::updater_sha256::sha256_hex;
use std::io::{self, Cursor};

fn sample_available_result(sha256: &str, size: u64) -> UpdateCheckResult {
    UpdateCheckResult {
        status: "available".into(),
        current_version: "0.1.0".into(),
        latest_version: "0.2.0".into(),
        download_url: Some(
            "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen-0.2.0-win-x64.zip"
                .into(),
        ),
        sha256: Some(sha256.to_string()),
        size: Some(size),
        installer_url: Some(
            "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen-Setup-0.2.0.exe"
                .into(),
        ),
        installer_sha256: Some(
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
        ),
        installer_size: Some(size + 100),
        release_notes_url: Some("https://github.com/flssr/moonchat/releases/tag/v0.2.0".into()),
        channel: Some("stable".into()),
        message: None,
        checked_at: "2026-12-28T00:00:00Z".into(),
    }
}

struct CancellingReader {
    chunks: Vec<Vec<u8>>,
    index: usize,
    cancel_after: usize,
    cancel_flag: Arc<AtomicBool>,
}

impl Read for CancellingReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.index >= self.chunks.len() {
            return Ok(0);
        }
        let chunk = &self.chunks[self.index];
        let n = chunk.len().min(buf.len());
        buf[..n].copy_from_slice(&chunk[..n]);
        self.index += 1;
        if self.index == self.cancel_after {
            self.cancel_flag.store(true, Ordering::Relaxed);
        }
        Ok(n)
    }
}

#[test]
fn selects_installer_for_inno_and_zip_for_portable() {
    let dir = unique_temp_dir("jk-update-select");
    let valid_sha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let result = sample_available_result(valid_sha, 1024);

    let portable = select_update_artifact(&result, &dir).expect("portable selected");
    assert_eq!(portable.kind, UpdateArtifactKind::PortableZip);
    assert_eq!(portable.sha256, valid_sha);

    fs::write(dir.join("unins000.exe"), b"inno").expect("write unins");
    let installed = select_update_artifact(&result, &dir).expect("installer selected");
    assert_eq!(installed.kind, UpdateArtifactKind::InstallerExe);
    assert_eq!(
        installed.url,
        "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen-Setup-0.2.0.exe"
    );

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_missing_sha256_or_insecure_download_url() {
    let dir = unique_temp_dir("jk-update-reject");
    let mut missing_sha = sample_available_result("", 100);
    missing_sha.installer_url = None;
    missing_sha.installer_sha256 = None;
    assert!(matches!(
        select_update_artifact(&missing_sha, &dir),
        Err(UpdateApplyError::InvalidManifest(_))
    ));

    let mut http_only = sample_available_result(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        100,
    );
    http_only.download_url = Some("http://example.test/app.zip".into());
    http_only.installer_url = None;
    assert!(matches!(
        select_update_artifact(&http_only, &dir),
        Err(UpdateApplyError::InsecureUrl(_))
    ));

    let mut untrusted = sample_available_result(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        100,
    );
    untrusted.download_url = Some("https://evil.example.com/app.zip".into());
    untrusted.installer_url = None;
    assert!(matches!(
        select_update_artifact(&untrusted, &dir),
        Err(UpdateApplyError::InsecureUrl(_))
    ));

    let mut untrusted_installer = sample_available_result(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        100,
    );
    untrusted_installer.installer_url =
        Some("https://evil.example.com/Jadekaninchen-Setup.exe".into());
    fs::write(dir.join("unins000.exe"), b"inno").expect("write unins");
    assert!(matches!(
        select_update_artifact(&untrusted_installer, &dir),
        Err(UpdateApplyError::InsecureUrl(_))
    ));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_untrusted_https_download_url_before_network() {
    let dir = unique_temp_dir("jk-update-untrusted");
    let target = VerifiedUpdateTarget {
        version: "0.2.0".into(),
        kind: UpdateArtifactKind::PortableZip,
        url: "https://evil.example.com/app.zip".into(),
        sha256: "a".repeat(64),
        size: None,
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let err = download_and_verify_artifact(&target, &dir, "Jadekaninchen/0.2.0", &cancel, |_| {})
        .expect_err("untrusted host must be rejected");
    assert!(matches!(err, UpdateApplyError::InsecureUrl(_)));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn downloads_verifies_sha256_and_reports_progress() {
    let dir = unique_temp_dir("jk-update-ok");
    let payload: Vec<u8> = (0..(140 * 1024)).map(|i| (i % 251) as u8).collect();
    let expected_sha = sha256_hex(&payload);
    let target = VerifiedUpdateTarget {
        version: "0.2.0".into(),
        kind: UpdateArtifactKind::PortableZip,
        url:
            "https://github.com/flssr/moonchat/releases/download/x/Jadekaninchen-0.2.0-win-x64.zip"
                .into(),
        sha256: expected_sha,
        size: Some(payload.len() as u64),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let mut phases = Vec::new();
    let mut cursor = Cursor::new(payload.clone());
    let file = download_and_verify_from_reader(
        &mut cursor,
        &target,
        Some(payload.len() as u64),
        &dir,
        &cancel,
        |phase| phases.push(phase),
    )
    .expect("download succeeds");

    assert!(file.is_file());
    assert_eq!(fs::read(&file).expect("read artifact"), payload);
    assert!(phases.iter().any(
        |p| matches!(p, DownloadPhase::Downloading { received_bytes, .. } if *received_bytes > 0)
    ));
    assert!(phases.iter().any(|p| matches!(p, DownloadPhase::Verifying)));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_sha256_mismatch_and_deletes_partial_file() {
    let dir = unique_temp_dir("jk-update-bad-sha");
    let payload = b"tampered-payload".to_vec();
    let wrong_sha = sha256_hex(b"expected-clean-payload");
    let target = VerifiedUpdateTarget {
        version: "0.2.0".into(),
        kind: UpdateArtifactKind::PortableZip,
        url: "https://github.com/flssr/moonchat/releases/download/x/app.zip".into(),
        sha256: wrong_sha,
        size: Some(payload.len() as u64),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let mut cursor = Cursor::new(payload);
    let err =
        download_and_verify_from_reader(&mut cursor, &target, Some(16), &dir, &cancel, |_| {})
            .expect_err("must reject bad hash");
    assert!(matches!(err, UpdateApplyError::HashMismatch { .. }));
    assert_eq!(fs::read_dir(&dir).expect("read dir").count(), 0);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn rejects_size_mismatch_and_empty_stream_with_cleanup() {
    let dir = unique_temp_dir("jk-update-size");
    let payload = b"short".to_vec();
    let target = VerifiedUpdateTarget {
        version: "0.2.0".into(),
        kind: UpdateArtifactKind::PortableZip,
        url: "https://github.com/flssr/moonchat/releases/download/x/app.zip".into(),
        sha256: sha256_hex(&payload),
        size: Some(500),
    };
    let cancel = Arc::new(AtomicBool::new(false));
    let mut cursor = Cursor::new(payload);
    let err = download_and_verify_from_reader(&mut cursor, &target, None, &dir, &cancel, |_| {})
        .expect_err("short download must fail");
    assert!(matches!(err, UpdateApplyError::SizeMismatch(_)));
    assert_eq!(fs::read_dir(&dir).expect("read dir").count(), 0);

    let empty_target = VerifiedUpdateTarget {
        size: None,
        ..target
    };
    let mut empty = Cursor::new(Vec::<u8>::new());
    let err =
        download_and_verify_from_reader(&mut empty, &empty_target, None, &dir, &cancel, |_| {})
            .expect_err("empty download must fail");
    assert!(matches!(err, UpdateApplyError::SizeMismatch(_)));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cancels_mid_stream_and_cleans_part_file() {
    let dir = unique_temp_dir("jk-update-cancel");
    let cancel = Arc::new(AtomicBool::new(false));
    let mut reader = CancellingReader {
        chunks: vec![vec![1u8; 32 * 1024], vec![2u8; 32 * 1024]],
        index: 0,
        cancel_after: 1,
        cancel_flag: Arc::clone(&cancel),
    };
    let target = VerifiedUpdateTarget {
        version: "0.2.0".into(),
        kind: UpdateArtifactKind::PortableZip,
        url: "https://github.com/flssr/moonchat/releases/download/x/app.zip".into(),
        sha256: sha256_hex(&vec![1u8; 64 * 1024]),
        size: Some(64 * 1024),
    };
    let err = download_and_verify_from_reader(
        &mut reader,
        &target,
        Some(64 * 1024),
        &dir,
        &cancel,
        |_| {},
    )
    .expect_err("cancel must abort download");
    assert_eq!(err, UpdateApplyError::Cancelled);
    assert_eq!(fs::read_dir(&dir).expect("read dir").count(), 0);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn startup_cleanup_removes_stale_files_and_consumes_failure_report() {
    let home = unique_temp_dir("jk-update-cleanup");
    let staging = updater_staging_dir(&home);
    fs::create_dir_all(staging.join("unpack-1")).expect("unpack");
    fs::create_dir_all(staging.join("backup-1")).expect("backup");
    fs::write(staging.join("Jadekaninchen.zip.part"), b"half").expect("part");
    fs::write(staging.join("apply-update-1.ps1"), b"# ps").expect("ps1");
    let result_file = updater_result_file(&home);
    fs::write(
        &result_file,
        r#"{"status":"error","code":"apply_failed","message":"rolled back after lock"}"#,
    )
    .expect("result");

    let prior = cleanup_stale_update_artifacts(&home);
    assert_eq!(prior.as_deref(), Some("rolled back after lock"));
    assert_eq!(fs::read_dir(&staging).expect("staging").count(), 0);
    assert!(!result_file.exists());
    assert_eq!(cleanup_stale_update_artifacts(&home), None);

    let _ = fs::remove_dir_all(&home);
}

#[cfg(windows)]
#[test]
fn powershell_helper_applies_valid_zip_and_rolls_back_invalid_zip() {
    use std::process::Command;

    let root = unique_temp_dir("jk-update-ps");
    let app_dir = root.join("app");
    let home_dir = root.join("home");
    let staging = updater_staging_dir(&home_dir);
    fs::create_dir_all(app_dir.join("resources").join("daemon").join("dist")).expect("app layout");
    fs::create_dir_all(&staging).expect("staging");
    fs::write(app_dir.join("Jadekaninchen.exe"), b"v1-exe").expect("exe");
    fs::write(
        app_dir
            .join("resources")
            .join("daemon")
            .join("dist")
            .join("cli.js"),
        b"v1-cli",
    )
    .expect("cli");
    let user_config = home_dir.join("config.json");
    fs::write(&user_config, b"{\"keep\":true}").expect("user config");

    let script = stage_apply_script(&staging).expect("stage script");
    let raw_script = fs::read(&script).expect("read script");
    assert_eq!(&raw_script[..3], &[0xEF, 0xBB, 0xBF]);

    // 1) Invalid zip missing daemon cli.js must fail without modifying existing install.
    let bad_src = root.join("bad-src");
    fs::create_dir_all(&bad_src).expect("bad src");
    fs::write(bad_src.join("Jadekaninchen.exe"), b"broken").expect("bad exe");
    let bad_zip = staging.join("bad.zip");
    let zip_cmd = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "Compress-Archive -Path '{}\\*' -DestinationPath '{}' -Force",
                bad_src.display(),
                bad_zip.display()
            ),
        ])
        .status()
        .expect("compress bad");
    assert!(zip_cmd.success());
    let bad_sha = sha256_hex(&fs::read(&bad_zip).expect("read bad zip"));
    let result_file = updater_result_file(&home_dir);

    let bad_apply = Command::new("powershell.exe")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .arg("-AppDir")
        .arg(&app_dir)
        .arg("-StagedZip")
        .arg(&bad_zip)
        .arg("-ExpectedSha256")
        .arg(&bad_sha)
        .arg("-ResultFile")
        .arg(&result_file)
        .arg("-NoLaunch")
        .status()
        .expect("run bad apply");
    assert!(!bad_apply.success());
    assert_eq!(
        fs::read(app_dir.join("Jadekaninchen.exe")).unwrap(),
        b"v1-exe"
    );
    assert_eq!(fs::read(&user_config).unwrap(), b"{\"keep\":true}");
    assert!(result_file.is_file());
    assert!(!bad_zip.exists());

    // 2) Valid zip replaces runtime files, preserves user home, and cleans up staging.
    let good_src = root.join("good-src");
    fs::create_dir_all(good_src.join("resources").join("daemon").join("dist")).expect("good src");
    fs::write(good_src.join("Jadekaninchen.exe"), b"v2-exe").expect("v2 exe");
    fs::write(
        good_src
            .join("resources")
            .join("daemon")
            .join("dist")
            .join("cli.js"),
        b"v2-cli",
    )
    .expect("v2 cli");
    let good_zip = staging.join("good.zip");
    let zip_cmd = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "Compress-Archive -Path '{}\\*' -DestinationPath '{}' -Force",
                good_src.display(),
                good_zip.display()
            ),
        ])
        .status()
        .expect("compress good");
    assert!(zip_cmd.success());
    let good_sha = sha256_hex(&fs::read(&good_zip).expect("read good zip"));

    let good_apply = Command::new("powershell.exe")
        .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
        .arg(&script)
        .arg("-AppDir")
        .arg(&app_dir)
        .arg("-StagedZip")
        .arg(&good_zip)
        .arg("-ExpectedSha256")
        .arg(&good_sha)
        .arg("-ResultFile")
        .arg(&result_file)
        .arg("-NoLaunch")
        .output()
        .expect("run good apply");
    assert!(
        good_apply.status.success(),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&good_apply.stdout),
        String::from_utf8_lossy(&good_apply.stderr)
    );
    assert_eq!(
        fs::read(app_dir.join("Jadekaninchen.exe")).unwrap(),
        b"v2-exe"
    );
    assert_eq!(
        fs::read(
            app_dir
                .join("resources")
                .join("daemon")
                .join("dist")
                .join("cli.js")
        )
        .unwrap(),
        b"v2-cli"
    );
    assert_eq!(fs::read(&user_config).unwrap(), b"{\"keep\":true}");
    assert!(!good_zip.exists());
    assert!(!result_file.exists());

    let _ = fs::remove_dir_all(&root);
}
