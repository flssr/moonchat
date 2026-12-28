import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:mondchat/update_channel.dart';
import 'package:mondchat/updater_io.dart';

/// Callback that spawns the detached apply helper after in-app verification succeeds.
typedef LaunchApplyHelper = Future<void> Function({
  required File scriptFile,
  required File stagedArtifact,
  required UpdateArtifactKind artifactKind,
  required String expectedSha256,
  required String targetVersion,
  required int targetBuild,
  required UpdateChannel targetChannel,
  required File resultFile,
  required Directory appDir,
});

/// Windows desktop updater: checks Schema v1 manifests, downloads & verifies SHA-256
/// in-app with real-time progress, and hands verified artifacts to a detached rollback-capable
/// helper for in-place replacement and auto-restart.
class DesktopUpdate implements AppUpdate {
  DesktopUpdate({
    Directory? appDir,
    this.stagingDirOverride,
    UpdateHttpTransport? transport,
    LaunchApplyHelper? launchApplyHelper,
    Future<void> Function()? onRequestExit,
    this.feedUrlOverride,
    bool allowInsecureForTesting = false,
  }) : _appDir = appDir ?? File(Platform.resolvedExecutable).parent,
       _transport =
           transport ??
           IoUpdateHttpTransport(
             allowInsecureForTesting: allowInsecureForTesting,
           ),
       _launchApplyHelper = launchApplyHelper ?? _defaultLaunchApplyHelper,
       _onRequestExit = onRequestExit ?? _defaultRequestExit,
       _allowInsecureForTesting = allowInsecureForTesting {
    final String sep = Platform.pathSeparator;
    _updaterDir = Directory('${_appDir.path}${sep}updater');
    _scriptFile = File('${_updaterDir.path}${sep}update-mondchat.ps1');
    _channel = _loadChannel();
    _state = UpdateState(
      stage: UpdateStage.idle,
      channel: _channel,
      currentVersion: currentVersion,
    );
  }

  final Directory _appDir;
  final Directory? stagingDirOverride;
  final UpdateHttpTransport _transport;
  final LaunchApplyHelper _launchApplyHelper;
  final Future<void> Function() _onRequestExit;
  final String? feedUrlOverride;
  final bool _allowInsecureForTesting;

  late final Directory _updaterDir;
  late final File _scriptFile;
  final StreamController<UpdateState> _controller =
      StreamController<UpdateState>.broadcast();

  late UpdateChannel _channel;
  late UpdateState _state;
  UpdateManifest? _lastManifest;
  UpdateCancelToken? _cancelToken;
  bool _disposed = false;

  static String? _readTrimmed(File file) {
    try {
      return file.existsSync() ? file.readAsStringSync().trim() : null;
    } catch (_) {
      return null;
    }
  }

  String? get _versionRaw => _readTrimmed(
    File('${_updaterDir.path}${Platform.pathSeparator}version.txt'),
  );

  int get _build =>
      int.tryParse(
        _readTrimmed(
              File('${_updaterDir.path}${Platform.pathSeparator}build.txt'),
            ) ??
            '',
      ) ??
      0;

  UpdateChannel get _installedChannel {
    final String? saved = _readTrimmed(
      File('${_updaterDir.path}${Platform.pathSeparator}channel.txt'),
    );
    if (saved != null && saved.isNotEmpty) {
      return UpdateChannel.fromName(saved);
    }
    final String raw = _versionRaw ?? '';
    return raw.contains('-canary.')
        ? UpdateChannel.canary
        : UpdateChannel.stable;
  }

  UpdateChannel _loadChannel() {
    final String? saved = _readTrimmed(
      File('${_updaterDir.path}${Platform.pathSeparator}channel.txt'),
    );
    if (saved != null && saved.isNotEmpty) {
      return UpdateChannel.fromName(saved);
    }
    return _installedChannel;
  }

  void _saveChannelPreference(UpdateChannel value) {
    try {
      _updaterDir.createSync(recursive: true);
      File('${_updaterDir.path}${Platform.pathSeparator}channel.txt')
          .writeAsStringSync(value.name);
    } catch (_) {
      // Read-only install directory keeps preference in memory for this session.
    }
  }

  Directory _stagingDir() =>
      stagingDirOverride ?? resolveWritableStagingDir(_appDir);

  File _resultFile() =>
      File('${_stagingDir().path}${Platform.pathSeparator}last-result.json');

  String _resolveFeedUrl() {
    final String? override = feedUrlOverride?.trim();
    if (override != null && override.isNotEmpty) {
      return override;
    }
    final String? envFeed = Platform.environment['MONDCHAT_UPDATE_FEED_URL']
        ?.trim();
    if (envFeed != null && envFeed.isNotEmpty) {
      return envFeed;
    }
    return _channel.feedUrl;
  }

  void _emit(UpdateState next) {
    _state = next;
    if (!_disposed && !_controller.isClosed) {
      _controller.add(next);
    }
  }

  @override
  String? get currentVersion {
    final String? version = _versionRaw;
    return version == null || version.isEmpty
        ? null
        : '$version (build $_build)';
  }

  @override
  UpdateChannel get channel => _channel;

  @override
  UpdateState get state => _state;

  @override
  Stream<UpdateState> get states => _controller.stream;

  @override
  void setChannel(UpdateChannel channel) {
    if (_state.isBusy || _channel == channel) {
      return;
    }
    _channel = channel;
    _lastManifest = null;
    _saveChannelPreference(channel);
    _emit(
      UpdateState(
        stage: UpdateStage.idle,
        channel: _channel,
        currentVersion: currentVersion,
      ),
    );
  }

  @override
  Future<void> cleanupStaleArtifacts() async {
    try {
      final Directory staging = _stagingDir();
      cleanupStagingDirectory(staging);
      final ({UpdateErrorKind kind, String detail})? priorFailure =
          consumeLastApplyFailure(_resultFile());
      if (priorFailure != null && _state.stage == UpdateStage.idle) {
        _log('previous apply failed: ${priorFailure.detail}');
        _emit(
          UpdateState(
            stage: UpdateStage.error,
            channel: _channel,
            currentVersion: currentVersion,
            errorKind: priorFailure.kind,
            errorDetail: priorFailure.detail,
            canRetry: true,
          ),
        );
      }
    } catch (_) {
      // Startup cleanup must never prevent launching the client.
    }
  }

  @override
  Future<UpdateState> check() async {
    if (_state.isBusy) {
      return _state;
    }
    _lastManifest = null;
    _emit(
      UpdateState(
        stage: UpdateStage.checking,
        channel: _channel,
        currentVersion: currentVersion,
      ),
    );

    try {
      final String rawFeed = _resolveFeedUrl();
      final Uri baseUri = validateUpdateUri(
        Uri.parse(rawFeed),
        allowInsecure: _allowInsecureForTesting,
      );
      final Uri requestUri = baseUri.replace(
        queryParameters: <String, String>{
          ...baseUri.queryParameters,
          't': '${DateTime.now().millisecondsSinceEpoch}',
        },
      );
      final ({int statusCode, String body}) response = await _transport
          .fetchText(
            requestUri,
            userAgent: 'MondChat/${_versionRaw ?? '0.0.0'}',
          );
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw UpdateFailure(
          UpdateErrorKind.httpStatus,
          'HTTP ${response.statusCode}',
        );
      }
      final UpdateManifest manifest = parseMondchatManifest(response.body);
      final bool available = isUpdateAvailable(
        manifest: manifest,
        currentBuild: _build,
        currentVersionText: _versionRaw,
        installedChannel: _installedChannel,
        targetChannel: _channel,
      );
      if (!available) {
        _emit(
          UpdateState(
            stage: UpdateStage.upToDate,
            channel: _channel,
            currentVersion: currentVersion,
            latestVersion: manifest.version,
          ),
        );
        return _state;
      }

      final bool isInstalled = detectInnoInstallation(_appDir);
      final UpdateArtifact artifact = selectVerifiedArtifact(
        manifest,
        isInstalled: isInstalled,
        allowInsecure: _allowInsecureForTesting,
      );
      _lastManifest = manifest;
      _emit(
        UpdateState(
          stage: UpdateStage.available,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          totalBytes: artifact.size,
          artifactKind: artifact.kind,
        ),
      );
      return _state;
    } on UpdateFailure catch (failure) {
      _log('check failed (${failure.kind}): ${failure.detail}');
      _emit(
        UpdateState(
          stage: UpdateStage.error,
          channel: _channel,
          currentVersion: currentVersion,
          errorKind: failure.kind,
          errorDetail: failure.detail,
          canRetry: true,
        ),
      );
      return _state;
    } catch (error) {
      _log('check failed: $error');
      _emit(
        UpdateState(
          stage: UpdateStage.error,
          channel: _channel,
          currentVersion: currentVersion,
          errorKind: UpdateErrorKind.unavailable,
          errorDetail: '$error',
          canRetry: true,
        ),
      );
      return _state;
    }
  }

  @override
  Future<void> startUpdate() async {
    if (_state.isBusy) {
      return;
    }
    UpdateManifest? manifest = _lastManifest;
    if (manifest == null) {
      final UpdateState checked = await check();
      if (checked.stage != UpdateStage.available) {
        return;
      }
      manifest = _lastManifest;
      if (manifest == null) {
        return;
      }
    }

    final UpdateCancelToken token = UpdateCancelToken();
    _cancelToken = token;
    File? verifiedArtifact;
    try {
      final bool isInstalled = detectInnoInstallation(_appDir);
      final UpdateArtifact artifact = selectVerifiedArtifact(
        manifest,
        isInstalled: isInstalled,
        allowInsecure: _allowInsecureForTesting,
      );
      final Directory staging = _stagingDir();
      final String ext = artifact.kind == UpdateArtifactKind.installerExe
          ? 'exe'
          : 'zip';
      final String safeVer = manifest.version.replaceAll(
        RegExp(r'[^0-9A-Za-z._-]'),
        '_',
      );
      final String fileName = 'MondChat-$safeVer-${manifest.build}.$ext';

      _log(
        'download start: version=${manifest.version} kind=${artifact.kind.name} url=${artifact.url}',
      );
      _emit(
        UpdateState(
          stage: UpdateStage.downloading,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          receivedBytes: 0,
          totalBytes: artifact.size,
          artifactKind: artifact.kind,
          canCancel: true,
        ),
      );

      verifiedArtifact = await downloadAndVerifyArtifact(
        transport: _transport,
        artifact: artifact,
        stagingDir: staging,
        fileName: fileName,
        userAgent: 'MondChat/${_versionRaw ?? '0.0.0'}',
        cancelToken: token,
        allowInsecureForTesting: _allowInsecureForTesting,
        onProgress: (int received, int? total) {
          if (token.isCancelled) {
            return;
          }
          _emit(
            UpdateState(
              stage: UpdateStage.downloading,
              channel: _channel,
              currentVersion: currentVersion,
              latestVersion: manifest!.version,
              receivedBytes: received,
              totalBytes: total,
              artifactKind: artifact.kind,
              canCancel: true,
            ),
          );
        },
        onVerifying: () {
          _emit(
            UpdateState(
              stage: UpdateStage.verifying,
              channel: _channel,
              currentVersion: currentVersion,
              latestVersion: manifest!.version,
              receivedBytes: _state.receivedBytes,
              totalBytes: _state.totalBytes,
              artifactKind: artifact.kind,
              canCancel: false,
            ),
          );
        },
      );

      _log('verified artifact: ${verifiedArtifact.path}');
      _emit(
        UpdateState(
          stage: UpdateStage.installing,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          receivedBytes: _state.receivedBytes,
          totalBytes: _state.totalBytes,
          artifactKind: artifact.kind,
          canCancel: false,
        ),
      );

      final File helperScript = _prepareApplyScript(staging);
      final File resultFile = _resultFile();
      if (resultFile.existsSync()) {
        try {
          resultFile.deleteSync();
        } catch (_) {
          // Best-effort clear of stale result marker before launching helper.
        }
      }

      await _launchApplyHelper(
        scriptFile: helperScript,
        stagedArtifact: verifiedArtifact,
        artifactKind: artifact.kind,
        expectedSha256: artifact.sha256,
        targetVersion: manifest.version,
        targetBuild: manifest.build,
        targetChannel: _channel,
        resultFile: resultFile,
        appDir: _appDir,
      );

      _emit(
        UpdateState(
          stage: UpdateStage.readyToRestart,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          receivedBytes: _state.receivedBytes,
          totalBytes: _state.totalBytes,
          artifactKind: artifact.kind,
        ),
      );
      _log('apply helper launched; requesting graceful exit');
      await _onRequestExit();
    } on UpdateFailure catch (failure) {
      _log('update failed (${failure.kind}): ${failure.detail}');
      if (verifiedArtifact != null &&
          failure.kind != UpdateErrorKind.cancelled) {
        try {
          if (verifiedArtifact.existsSync()) {
            verifiedArtifact.deleteSync();
          }
        } catch (_) {
          // Best-effort cleanup of unused staged file on launch failure.
        }
      }
      _emit(
        UpdateState(
          stage: UpdateStage.error,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          artifactKind: _state.artifactKind,
          errorKind: failure.kind,
          errorDetail: failure.detail,
          canRetry: true,
        ),
      );
    } catch (error) {
      _log('update failed: $error');
      _emit(
        UpdateState(
          stage: UpdateStage.error,
          channel: _channel,
          currentVersion: currentVersion,
          latestVersion: manifest.version,
          artifactKind: _state.artifactKind,
          errorKind: UpdateErrorKind.applyFailed,
          errorDetail: '$error',
          canRetry: true,
        ),
      );
    } finally {
      if (identical(_cancelToken, token)) {
        _cancelToken = null;
      }
    }
  }

  @override
  void cancel() {
    _cancelToken?.cancel();
  }

  @override
  void dispose() {
    _disposed = true;
    _cancelToken?.cancel();
    unawaited(_controller.close());
  }

  /// Copies the updater script into staging so PowerShell never holds a lock on
  /// `{app}\updater\update-mondchat.ps1` while the new build overwrites it.
  File _prepareApplyScript(Directory staging) {
    final String sep = Platform.pathSeparator;
    final File target = File(
      '${staging.path}${sep}apply-update-${DateTime.now().millisecondsSinceEpoch}.ps1',
    );
    if (_scriptFile.existsSync()) {
      final String content = _scriptFile.readAsStringSync();
      if (content.contains('-StagedZip') &&
          content.contains('-StagedInstaller')) {
        _scriptFile.copySync(target.path);
        return target;
      }
    }
    final List<int> bomUtf8 = <int>[
      0xEF,
      0xBB,
      0xBF,
      ...utf8.encode(_embeddedApplyScript),
    ];
    target.writeAsBytesSync(bomUtf8, flush: true);
    return target;
  }

  void _log(String line) {
    try {
      _updaterDir.createSync(recursive: true);
      File('${_updaterDir.path}${Platform.pathSeparator}update.log')
          .writeAsStringSync(
            '${DateTime.now().toIso8601String()} [app] $line\n',
            mode: FileMode.append,
          );
    } catch (_) {
      // Logging failure must not abort an update.
    }
  }
}

Future<void> _defaultLaunchApplyHelper({
  required File scriptFile,
  required File stagedArtifact,
  required UpdateArtifactKind artifactKind,
  required String expectedSha256,
  required String targetVersion,
  required int targetBuild,
  required UpdateChannel targetChannel,
  required File resultFile,
  required Directory appDir,
}) async {
  if (!Platform.isWindows) {
    throw const UpdateFailure(
      UpdateErrorKind.unavailable,
      'In-place update apply is only supported on Windows',
    );
  }
  final List<String> args = <String>[
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-File',
    scriptFile.path,
    '-AppDir',
    appDir.path,
    if (artifactKind == UpdateArtifactKind.installerExe) ...<String>[
      '-StagedInstaller',
      stagedArtifact.path,
    ] else ...<String>['-StagedZip', stagedArtifact.path],
    '-ExpectedSha256',
    expectedSha256,
    '-ParentPid',
    '$pid',
    '-TargetVersion',
    targetVersion,
    '-TargetBuild',
    '$targetBuild',
    '-TargetChannel',
    targetChannel.name,
    '-ResultFile',
    resultFile.path,
  ];
  // Strip inherited PSModulePath so Windows PowerShell 5.1 initializes its own module paths
  // even when MondChat was launched from PowerShell 7 (pwsh).
  final Map<String, String> env = <String, String>{
    for (final MapEntry<String, String> entry in Platform.environment.entries)
      if (entry.key.toLowerCase() != 'psmodulepath') entry.key: entry.value,
  };
  await Process.start(
    'powershell.exe',
    args,
    workingDirectory: stagedArtifact.parent.path,
    environment: env,
    includeParentEnvironment: false,
    mode: ProcessStartMode.detached,
  );
}

Future<void> _defaultRequestExit() async {
  await Future<void>.delayed(const Duration(milliseconds: 150));
  exit(0);
}

/// Self-contained fallback helper used only when upgrading from an older portable unzip
/// whose bundled `update-mondchat.ps1` predates staged/rollback flags.
const String _embeddedApplyScript = r'''
param(
    [string]$AppDir = '',
    [string]$StagedZip = '',
    [string]$StagedInstaller = '',
    [string]$ExpectedSha256 = '',
    [int]$ParentPid = 0,
    [string]$TargetVersion = '',
    [int]$TargetBuild = 0,
    [string]$TargetChannel = 'stable',
    [string]$ResultFile = '',
    [switch]$NoLaunch
)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSVersion.Major -le 5) {
    # Isolate Windows PowerShell 5.1 from inherited PowerShell 7 PSModulePath entries.
    $env:PSModulePath = [IO.Path]::Combine($PSHOME, 'Modules')
}
$appRaw = if (-not [string]::IsNullOrWhiteSpace($AppDir)) { $AppDir } else { Split-Path -Parent $PSScriptRoot }
$app = [IO.Path]::GetFullPath($appRaw)
$exe = Join-Path $app 'MondChat.exe'
$updaterDir = Join-Path $app 'updater'

function Get-FileSha256Hex([string]$path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($path)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Write-Result([string]$status, [string]$code, [string]$message) {
    if ([string]::IsNullOrWhiteSpace($ResultFile)) { return }
    try {
        $parent = Split-Path -Parent $ResultFile
        if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force $parent | Out-Null }
        $payload = @{ status = $status; code = $code; message = $message } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText($ResultFile, $payload, [Text.UTF8Encoding]::new($false))
    } catch {}
}

function Wait-AppExit {
    if ($ParentPid -gt 0) {
        for ($i = 0; $i -lt 60; $i++) {
            if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    $running = Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" }
    if ($running) { $running | Stop-Process -Force -ErrorAction SilentlyContinue }
    for ($i = 0; $i -lt 40; $i++) {
        if (-not (Get-Process MondChat -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" })) { break }
        Start-Sleep -Milliseconds 250
    }
}

$artifact = if (-not [string]::IsNullOrWhiteSpace($StagedInstaller)) { $StagedInstaller } else { $StagedZip }
if ([string]::IsNullOrWhiteSpace($artifact) -or -not (Test-Path $artifact)) {
    Write-Result 'error' 'missing_artifact' 'Staged update file not found'
    exit 1
}
$actual = Get-FileSha256Hex $artifact
if ([string]::IsNullOrWhiteSpace($ExpectedSha256) -or $actual -ne $ExpectedSha256.ToLower()) {
    Remove-Item $artifact -Force -ErrorAction SilentlyContinue
    Write-Result 'error' 'hash_mismatch' "SHA-256 verification failed: $actual"
    exit 1
}

Wait-AppExit

if (-not [string]::IsNullOrWhiteSpace($StagedInstaller)) {
    $proc = Start-Process -FilePath $StagedInstaller -ArgumentList @('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/CLOSEAPPLICATIONS','/FORCECLOSEAPPLICATIONS',"/DIR=$app") -Wait -PassThru
    Remove-Item $StagedInstaller -Force -ErrorAction SilentlyContinue
    if ($proc.ExitCode -ne 0) {
        Write-Result 'error' 'installer_failed' "Installer exited with code $($proc.ExitCode)"
        if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $app }
        exit 1
    }
    if (-not (Test-Path $updaterDir)) { New-Item -ItemType Directory -Force $updaterDir | Out-Null }
    Set-Content -Path (Join-Path $updaterDir 'channel.txt') -Value $TargetChannel -Encoding utf8
    if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $app }
    exit 0
}

$work = Split-Path -Parent $StagedZip
$stamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$unpack = Join-Path $work "unpack-$stamp"
$backup = Join-Path $work "backup-$stamp"
try {
    Expand-Archive -Path $StagedZip -DestinationPath $unpack -Force
    if (-not (Test-Path (Join-Path $unpack 'MondChat.exe'))) {
        throw 'Unpacked archive is missing MondChat.exe'
    }
    New-Item -ItemType Directory -Force $backup | Out-Null
    & robocopy $app $backup /E /R:3 /W:1 /NFL /NDL /NJH /NJS /XD (Join-Path $app 'MondChat') (Join-Path $updaterDir 'staging') | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Backup failed with robocopy code $LASTEXITCODE" }

    & robocopy $unpack $app /E /R:5 /W:1 /NFL /NDL /NJH /NJS /XD (Join-Path $app 'MondChat') (Join-Path $updaterDir 'staging') | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Apply failed with robocopy code $LASTEXITCODE" }

    if (-not (Test-Path $updaterDir)) { New-Item -ItemType Directory -Force $updaterDir | Out-Null }
    if (-not [string]::IsNullOrWhiteSpace($TargetVersion)) { Set-Content -Path (Join-Path $updaterDir 'version.txt') -Value $TargetVersion -Encoding utf8 }
    if ($TargetBuild -gt 0) { Set-Content -Path (Join-Path $updaterDir 'build.txt') -Value $TargetBuild -Encoding utf8 }
    Set-Content -Path (Join-Path $updaterDir 'channel.txt') -Value $TargetChannel -Encoding utf8

    Remove-Item $StagedZip -Force -ErrorAction SilentlyContinue
    Remove-Item $unpack -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item $backup -Recurse -Force -ErrorAction SilentlyContinue
    if ($ResultFile -and (Test-Path $ResultFile)) { Remove-Item $ResultFile -Force -ErrorAction SilentlyContinue }
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $app }
    exit 0
} catch {
    $errMsg = $_.Exception.Message
    if (Test-Path $backup) {
        & robocopy $backup $app /E /R:5 /W:1 /NFL /NDL /NJH /NJS /XD (Join-Path $app 'MondChat') (Join-Path $updaterDir 'staging') | Out-Null
    }
    Remove-Item $StagedZip -Force -ErrorAction SilentlyContinue
    Remove-Item $unpack -Recurse -Force -ErrorAction SilentlyContinue
    Write-Result 'error' 'apply_failed' "Update failed and rolled back: $errMsg"
    if (-not $NoLaunch -and (Test-Path $exe)) { Start-Process -FilePath $exe -WorkingDirectory $app }
    exit 1
}
''';
