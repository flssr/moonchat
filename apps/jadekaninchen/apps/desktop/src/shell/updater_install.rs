//! In-app download, SHA-256 verification, staging cleanup and Windows in-place apply.
//!
//! Artifacts are streamed to a `.part` file under `{home}/updater/staging`, verified
//! against the manifest SHA-256 before renaming, and handed to a detached PowerShell
//! helper that stops the app/daemon locks, backs up the install directory, applies
//! or silently installs the update, rolls back on failure, and relaunches the app.

use super::launcher_assets::resolve_runtime_assets;
use super::updater::{is_allowed_update_url, resolve_update_redirect};
use super::updater_sha256::{is_valid_sha256_hex, Sha256};
use crate::model::UpdateCheckResult;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_REDIRECTS: usize = 10;
const MAX_ARTIFACT_BYTES: u64 = 512 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const PROGRESS_STEP_BYTES: u64 = 64 * 1024;
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpdateArtifactKind {
    PortableZip,
    InstallerExe,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedUpdateTarget {
    pub version: String,
    pub kind: UpdateArtifactKind,
    pub url: String,
    pub sha256: String,
    pub size: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DownloadPhase {
    Downloading {
        received_bytes: u64,
        total_bytes: Option<u64>,
    },
    Verifying,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UpdateApplyError {
    Cancelled,
    InsecureUrl(String),
    InvalidManifest(String),
    HttpStatus(u16),
    Network(String),
    SizeMismatch(String),
    HashMismatch { expected: String, actual: String },
    Disk(String),
    Unsupported(String),
    ApplyFailed(String),
}

impl std::fmt::Display for UpdateApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            UpdateApplyError::Cancelled => write!(f, "Update download cancelled"),
            UpdateApplyError::InsecureUrl(msg)
            | UpdateApplyError::InvalidManifest(msg)
            | UpdateApplyError::Network(msg)
            | UpdateApplyError::SizeMismatch(msg)
            | UpdateApplyError::Disk(msg)
            | UpdateApplyError::Unsupported(msg)
            | UpdateApplyError::ApplyFailed(msg) => write!(f, "{msg}"),
            UpdateApplyError::HttpStatus(code) => write!(f, "HTTP {code}"),
            UpdateApplyError::HashMismatch { expected, actual } => {
                write!(f, "SHA-256 mismatch: got {actual}, expected {expected}")
            }
        }
    }
}

pub fn updater_staging_dir(home_dir: &Path) -> PathBuf {
    home_dir.join("updater").join("staging")
}

pub fn updater_result_file(home_dir: &Path) -> PathBuf {
    home_dir.join("updater").join("last-result.json")
}

pub fn detect_inno_installation(app_dir: &Path) -> bool {
    app_dir.join("unins000.exe").is_file()
}

pub fn can_apply_in_place(exe_path: &Path) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let Some(app_dir) = exe_path.parent() else {
        return false;
    };
    resolve_runtime_assets(exe_path).packaged || detect_inno_installation(app_dir)
}

/// Selects installer or portable zip and rejects manifests lacking HTTPS URL or valid SHA-256.
pub fn select_update_artifact(
    result: &UpdateCheckResult,
    app_dir: &Path,
) -> Result<VerifiedUpdateTarget, UpdateApplyError> {
    if result.status != "available" || result.latest_version.trim().is_empty() {
        return Err(UpdateApplyError::InvalidManifest(
            "No available update selected".into(),
        ));
    }
    let is_installed = detect_inno_installation(app_dir);
    if is_installed {
        if let (Some(url), Some(sha)) = (
            result.installer_url.as_deref().map(str::trim),
            result.installer_sha256.as_deref().map(str::trim),
        ) {
            if !url.is_empty() && is_valid_sha256_hex(sha) {
                if !is_allowed_update_url(url) {
                    return Err(UpdateApplyError::InsecureUrl(format!(
                        "Installer URL must use https:// on a trusted host: {url}"
                    )));
                }
                return Ok(VerifiedUpdateTarget {
                    version: result.latest_version.trim().to_string(),
                    kind: UpdateArtifactKind::InstallerExe,
                    url: url.to_string(),
                    sha256: sha.to_ascii_lowercase(),
                    size: result.installer_size.filter(|&n| n > 0),
                });
            }
        }
    }
    let url = result
        .download_url
        .as_deref()
        .map(str::trim)
        .unwrap_or_default();
    let sha = result.sha256.as_deref().map(str::trim).unwrap_or_default();
    if url.is_empty() || !is_valid_sha256_hex(sha) {
        return Err(UpdateApplyError::InvalidManifest(
            "Update manifest is missing a verified download URL or SHA-256 digest".into(),
        ));
    }
    if !is_allowed_update_url(url) {
        return Err(UpdateApplyError::InsecureUrl(format!(
            "Download URL must use https:// on a trusted host: {url}"
        )));
    }
    Ok(VerifiedUpdateTarget {
        version: result.latest_version.trim().to_string(),
        kind: UpdateArtifactKind::PortableZip,
        url: url.to_string(),
        sha256: sha.to_ascii_lowercase(),
        size: result.size.filter(|&n| n > 0),
    })
}

pub fn download_and_verify_artifact<F>(
    target: &VerifiedUpdateTarget,
    staging_dir: &Path,
    user_agent: &str,
    cancel_flag: &Arc<AtomicBool>,
    on_phase: F,
) -> Result<PathBuf, UpdateApplyError>
where
    F: FnMut(DownloadPhase),
{
    if !is_allowed_update_url(&target.url) {
        return Err(UpdateApplyError::InsecureUrl(format!(
            "Download URL must use https:// on a trusted host: {}",
            target.url
        )));
    }
    if let Some(size) = target.size {
        if size > MAX_ARTIFACT_BYTES {
            return Err(UpdateApplyError::SizeMismatch(format!(
                "Declared artifact size exceeds limit: {size}"
            )));
        }
    }
    if cancel_flag.load(Ordering::Relaxed) {
        return Err(UpdateApplyError::Cancelled);
    }

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(CONNECT_TIMEOUT)
        .timeout_read(READ_TIMEOUT)
        .redirects(0)
        .build();
    let mut current = target.url.clone();
    let mut hops = 0;
    let response = loop {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err(UpdateApplyError::Cancelled);
        }
        if !is_allowed_update_url(&current) {
            return Err(UpdateApplyError::InsecureUrl(format!(
                "Download redirect must use https:// on a trusted host: {current}"
            )));
        }
        match agent
            .get(&current)
            .set("Accept", "application/octet-stream")
            .set("User-Agent", user_agent)
            .call()
        {
            Ok(resp) => {
                let status = resp.status();
                if (300..400).contains(&status) {
                    if hops >= MAX_REDIRECTS {
                        return Err(UpdateApplyError::Network(
                            "Download exceeded redirect limit".into(),
                        ));
                    }
                    let location = resp.header("location").unwrap_or("").trim().to_string();
                    if location.is_empty() {
                        return Err(UpdateApplyError::HttpStatus(status));
                    }
                    current = resolve_update_redirect(&current, &location)
                        .map_err(UpdateApplyError::InsecureUrl)?;
                    hops += 1;
                    continue;
                }
                if !(200..300).contains(&status) {
                    return Err(UpdateApplyError::HttpStatus(status));
                }
                break resp;
            }
            Err(ureq::Error::Status(status, _)) => {
                return Err(UpdateApplyError::HttpStatus(status));
            }
            Err(ureq::Error::Transport(transport)) => {
                return Err(UpdateApplyError::Network(transport.to_string()));
            }
        }
    };

    let content_length = response
        .header("content-length")
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|&len| len > 0);
    let mut reader = response.into_reader();
    download_and_verify_from_reader(
        &mut reader,
        target,
        content_length,
        staging_dir,
        cancel_flag,
        on_phase,
    )
}

/// Streams bytes from any reader into a `.part` file, verifies declared size and SHA-256,
/// and deletes partial files on any error or cancellation.
pub fn download_and_verify_from_reader<R, F>(
    reader: &mut R,
    target: &VerifiedUpdateTarget,
    content_length: Option<u64>,
    staging_dir: &Path,
    cancel_flag: &Arc<AtomicBool>,
    mut on_phase: F,
) -> Result<PathBuf, UpdateApplyError>
where
    R: Read,
    F: FnMut(DownloadPhase),
{
    if let (Some(expected), Some(header_len)) = (target.size, content_length) {
        if expected != header_len {
            return Err(UpdateApplyError::SizeMismatch(format!(
                "Content-Length {header_len} does not match manifest size {expected}"
            )));
        }
    }
    let total_bytes = target.size.or(content_length);
    if let Some(total) = total_bytes {
        if total > MAX_ARTIFACT_BYTES {
            return Err(UpdateApplyError::SizeMismatch(format!(
                "Artifact size {total} exceeds limit"
            )));
        }
    }

    fs::create_dir_all(staging_dir)
        .map_err(|err| UpdateApplyError::Disk(format!("Cannot create staging dir: {err}")))?;

    let ext = match target.kind {
        UpdateArtifactKind::InstallerExe => "exe",
        UpdateArtifactKind::PortableZip => "zip",
    };
    let safe_version: String = target
        .version
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let final_path = staging_dir.join(format!("Jadekaninchen-{safe_version}.{ext}"));
    let part_path = staging_dir.join(format!("Jadekaninchen-{safe_version}.{ext}.part"));
    let _ = fs::remove_file(&part_path);
    let _ = fs::remove_file(&final_path);

    let outcome = (|| -> Result<PathBuf, UpdateApplyError> {
        let mut out = File::create(&part_path)
            .map_err(|err| UpdateApplyError::Disk(format!("Cannot create temp file: {err}")))?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 32 * 1024];
        let mut received: u64 = 0;
        let mut last_reported: u64 = 0;
        let mut last_emit = Instant::now() - PROGRESS_INTERVAL;

        on_phase(DownloadPhase::Downloading {
            received_bytes: 0,
            total_bytes,
        });

        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err(UpdateApplyError::Cancelled);
            }
            let n = reader
                .read(&mut buf)
                .map_err(|err| UpdateApplyError::Network(format!("Download interrupted: {err}")))?;
            if n == 0 {
                break;
            }
            received = received.saturating_add(n as u64);
            if received > MAX_ARTIFACT_BYTES {
                return Err(UpdateApplyError::SizeMismatch(format!(
                    "Downloaded bytes exceeded limit ({MAX_ARTIFACT_BYTES})"
                )));
            }
            if let Some(expected) = target.size {
                if received > expected {
                    return Err(UpdateApplyError::SizeMismatch(format!(
                        "Downloaded {received} bytes, exceeding manifest size {expected}"
                    )));
                }
            }
            out.write_all(&buf[..n])
                .map_err(|err| UpdateApplyError::Disk(format!("Write failed: {err}")))?;
            hasher.update(&buf[..n]);

            if received.saturating_sub(last_reported) >= PROGRESS_STEP_BYTES
                || last_emit.elapsed() >= PROGRESS_INTERVAL
            {
                last_reported = received;
                last_emit = Instant::now();
                on_phase(DownloadPhase::Downloading {
                    received_bytes: received,
                    total_bytes,
                });
            }
        }

        out.flush()
            .map_err(|err| UpdateApplyError::Disk(format!("Flush failed: {err}")))?;
        drop(out);

        if cancel_flag.load(Ordering::Relaxed) {
            return Err(UpdateApplyError::Cancelled);
        }
        on_phase(DownloadPhase::Downloading {
            received_bytes: received,
            total_bytes,
        });
        if received == 0 {
            return Err(UpdateApplyError::SizeMismatch(
                "Downloaded artifact is empty".into(),
            ));
        }
        if let Some(expected) = target.size {
            if received != expected {
                return Err(UpdateApplyError::SizeMismatch(format!(
                    "Downloaded {received} bytes, expected {expected}"
                )));
            }
        }

        on_phase(DownloadPhase::Verifying);
        let actual_sha = hasher.finalize_hex();
        let expected_sha = target.sha256.trim().to_ascii_lowercase();
        if actual_sha != expected_sha {
            return Err(UpdateApplyError::HashMismatch {
                expected: expected_sha,
                actual: actual_sha,
            });
        }
        if cancel_flag.load(Ordering::Relaxed) {
            return Err(UpdateApplyError::Cancelled);
        }

        fs::rename(&part_path, &final_path)
            .map_err(|err| UpdateApplyError::Disk(format!("Finalize rename failed: {err}")))?;
        Ok(final_path.clone())
    })();

    if outcome.is_err() {
        let _ = fs::remove_file(&part_path);
        let _ = fs::remove_file(&final_path);
    }
    outcome
}

/// Writes a UTF-8 BOM PowerShell 5.1 apply helper into staging.
pub fn stage_apply_script(staging_dir: &Path) -> Result<PathBuf, UpdateApplyError> {
    fs::create_dir_all(staging_dir)
        .map_err(|err| UpdateApplyError::Disk(format!("Cannot create staging dir: {err}")))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let script_path = staging_dir.join(format!("apply-update-{stamp}.ps1"));
    let mut bytes = Vec::with_capacity(3 + WINDOWS_APPLY_SCRIPT.len());
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(WINDOWS_APPLY_SCRIPT.as_bytes());
    fs::write(&script_path, bytes)
        .map_err(|err| UpdateApplyError::Disk(format!("Cannot write apply script: {err}")))?;
    Ok(script_path)
}

pub fn spawn_apply_helper(
    script_path: &Path,
    staged_artifact: &Path,
    target: &VerifiedUpdateTarget,
    app_dir: &Path,
    home_dir: &Path,
    parent_pid: u32,
) -> Result<(), UpdateApplyError> {
    #[cfg(not(windows))]
    {
        let _ = (
            script_path,
            staged_artifact,
            target,
            app_dir,
            home_dir,
            parent_pid,
        );
        Err(UpdateApplyError::Unsupported(
            "In-place update apply is only supported on Windows".into(),
        ))
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;

        let result_file = updater_result_file(home_dir);
        let _ = fs::remove_file(&result_file);
        let flag = match target.kind {
            UpdateArtifactKind::InstallerExe => "-StagedInstaller",
            UpdateArtifactKind::PortableZip => "-StagedZip",
        };
        let mut command = Command::new("powershell.exe");
        command
            .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-WindowStyle",
                "Hidden",
                "-File",
            ])
            .arg(script_path)
            .arg("-AppDir")
            .arg(app_dir)
            .arg(flag)
            .arg(staged_artifact)
            .arg("-ExpectedSha256")
            .arg(&target.sha256)
            .arg("-ParentPid")
            .arg(parent_pid.to_string())
            .arg("-ResultFile")
            .arg(&result_file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command.spawn().map_err(|err| {
            UpdateApplyError::ApplyFailed(format!("Failed to start update helper: {err}"))
        })?;
        Ok(())
    }
}

/// Cleans stale staging files and returns any post-exit failure reported by a previous helper.
pub fn cleanup_stale_update_artifacts(home_dir: &Path) -> Option<String> {
    let staging = updater_staging_dir(home_dir);
    if let Ok(entries) = fs::read_dir(&staging) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let removable = name.ends_with(".part")
                || name.starts_with("unpack-")
                || name.starts_with("backup-")
                || name.starts_with("apply-update-")
                || name.ends_with(".zip")
                || name.ends_with(".exe");
            if !removable {
                continue;
            }
            let path = entry.path();
            if path.is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
    }

    let result_file = updater_result_file(home_dir);
    let raw = fs::read_to_string(&result_file).ok()?;
    let _ = fs::remove_file(&result_file);
    let cleaned = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let value: serde_json::Value = serde_json::from_str(cleaned).ok()?;
    if value.get("status").and_then(serde_json::Value::as_str) == Some("ok") {
        return None;
    }
    value
        .get("message")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|msg| !msg.is_empty())
        .map(str::to_string)
}

const WINDOWS_APPLY_SCRIPT: &str = r#"param(
    [Parameter(Mandatory = $true)][string]$AppDir,
    [string]$StagedZip = '',
    [string]$StagedInstaller = '',
    [Parameter(Mandatory = $true)][string]$ExpectedSha256,
    [int]$ParentPid = 0,
    [string]$ResultFile = '',
    [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $AppDir 'Jadekaninchen.exe'
$nodeDir = Join-Path $AppDir 'resources\node'

function Write-ApplyResult([string]$status, [string]$code, [string]$message) {
    if ([string]::IsNullOrWhiteSpace($ResultFile)) { return }
    try {
        $parent = Split-Path -Parent $ResultFile
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
        $payload = @{ status = $status; code = $code; message = $message } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($ResultFile, $payload, [Text.UTF8Encoding]::new($false))
    } catch {}
}

function Wait-AppAndDaemonExit {
    if ($ParentPid -gt 0) {
        for ($i = 0; $i -lt 80; $i++) {
            if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    $appProcs = Get-Process Jadekaninchen -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$AppDir*" }
    if ($appProcs) { $appProcs | Stop-Process -Force -ErrorAction SilentlyContinue }
    $nodeProcs = Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$nodeDir*" }
    if ($nodeProcs) { $nodeProcs | Stop-Process -Force -ErrorAction SilentlyContinue }
    for ($i = 0; $i -lt 40; $i++) {
        $stillApp = Get-Process Jadekaninchen -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$AppDir*" }
        $stillNode = Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$nodeDir*" }
        if (-not $stillApp -and -not $stillNode) { break }
        Start-Sleep -Milliseconds 250
    }
}

$artifact = if (-not [string]::IsNullOrWhiteSpace($StagedInstaller)) { $StagedInstaller } else { $StagedZip }
if ([string]::IsNullOrWhiteSpace($artifact) -or -not (Test-Path $artifact)) {
    Write-ApplyResult 'error' 'missing_artifact' 'Staged update artifact not found'
    exit 1
}
$actual = (Get-FileHash $artifact -Algorithm SHA256).Hash.ToLower()
if ($actual -ne $ExpectedSha256.Trim().ToLower()) {
    Remove-Item $artifact -Force -ErrorAction SilentlyContinue
    Write-ApplyResult 'error' 'hash_mismatch' "SHA-256 verification failed: $actual"
    exit 1
}

Wait-AppAndDaemonExit

if (-not [string]::IsNullOrWhiteSpace($StagedInstaller)) {
    $installerLog = Join-Path (Split-Path -Parent $StagedInstaller) 'installer.log'
    $proc = Start-Process -FilePath $StagedInstaller -ArgumentList @(
        '/VERYSILENT',
        '/SUPPRESSMSGBOXES',
        '/NORESTART',
        '/CLOSEAPPLICATIONS',
        '/FORCECLOSEAPPLICATIONS',
        "/DIR=$AppDir",
        "/LOG=$installerLog"
    ) -Wait -PassThru
    Remove-Item $StagedInstaller -Force -ErrorAction SilentlyContinue
    if ($proc.ExitCode -ne 0) {
        Write-ApplyResult 'error' 'installer_failed' "Installer exited with code $($proc.ExitCode); existing version kept intact"
        if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $AppDir }
        exit 1
    }
    if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $AppDir }
    exit 0
}

$work = Split-Path -Parent $StagedZip
$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$unpack = Join-Path $work "unpack-$stamp"
$backup = Join-Path $work "backup-$stamp"

try {
    Expand-Archive -Path $StagedZip -DestinationPath $unpack -Force
    if (-not (Test-Path (Join-Path $unpack 'Jadekaninchen.exe')) -or -not (Test-Path (Join-Path $unpack 'resources\daemon\dist\cli.js'))) {
        throw 'Unpacked archive is missing required Jadekaninchen runtime files'
    }
    New-Item -ItemType Directory -Force $backup | Out-Null
    & robocopy $AppDir $backup /E /R:3 /W:1 /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Backup failed with robocopy code $LASTEXITCODE" }

    & robocopy $unpack $AppDir /E /R:5 /W:1 /NFL /NDL /NJH /NJS | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Replace failed with robocopy code $LASTEXITCODE" }

    Remove-Item $StagedZip -Force -ErrorAction SilentlyContinue
    Remove-Item $unpack -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
    if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $AppDir }
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    if (Test-Path $backup) {
        & robocopy $backup $AppDir /E /R:5 /W:1 /NFL /NDL /NJH /NJS | Out-Null
    }
    Remove-Item $StagedZip -Force -ErrorAction SilentlyContinue
    Remove-Item $unpack -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
    Write-ApplyResult 'error' 'apply_failed' "Update failed and rolled back: $errMsg"
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $AppDir }
    exit 1
}
"#;

#[cfg(test)]
#[path = "updater_install_tests.rs"]
mod tests;
