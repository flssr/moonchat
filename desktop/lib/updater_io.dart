import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:mondchat/api/json.dart';
import 'package:mondchat/update_channel.dart';

const int kMaxUpdateRedirects = 10;
const int kMaxUpdateArtifactBytes = 512 * 1024 * 1024;
const Duration kUpdateConnectTimeout = Duration(seconds: 15);
const Duration kUpdateReadTimeout = Duration(seconds: 30);
const int kProgressEmitStepBytes = 64 * 1024;
const Duration kProgressEmitInterval = Duration(milliseconds: 100);

final RegExp _sha256HexRe = RegExp(r'^[0-9a-fA-F]{64}$');

const String _extraAllowedUpdateHosts = String.fromEnvironment(
  'MONDCHAT_UPDATE_ALLOWED_HOSTS',
  defaultValue: '',
);

const Set<String> _defaultAllowedUpdateHosts = <String>{
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
};

final Set<String> _allowedUpdateHosts = <String>{
  ..._defaultAllowedUpdateHosts,
  ..._extraAllowedUpdateHosts
      .split(',')
      .map((String host) => host.trim().toLowerCase())
      .where((String host) => host.isNotEmpty),
};

bool _isAllowedUpdateHost(Uri uri) =>
    _allowedUpdateHosts.contains(uri.host.toLowerCase());

class UpdateFailure implements Exception {
  const UpdateFailure(this.kind, this.detail);

  final UpdateErrorKind kind;
  final String detail;

  @override
  String toString() => 'UpdateFailure($kind): $detail';
}

class UpdateCancelToken {
  bool _cancelled = false;
  void Function()? _onCancel;

  bool get isCancelled => _cancelled;

  void bind(void Function() onCancel) {
    _onCancel = onCancel;
    if (_cancelled) {
      onCancel();
    }
  }

  void cancel() {
    if (_cancelled) {
      return;
    }
    _cancelled = true;
    _onCancel?.call();
  }
}

class UpdateStreamResponse {
  const UpdateStreamResponse({
    required this.statusCode,
    required this.stream,
    this.contentLength,
    this.onAbort,
  });

  final int statusCode;
  final int? contentLength;
  final Stream<List<int>> stream;
  final void Function()? onAbort;
}

abstract interface class UpdateHttpTransport {
  Future<({int statusCode, String body})> fetchText(
    Uri uri, {
    required String userAgent,
  });

  Future<UpdateStreamResponse> openDownload(
    Uri uri, {
    required String userAgent,
  });
}

bool isValidSha256Hex(String? raw) =>
    raw != null && _sha256HexRe.hasMatch(raw.trim());

/// Enforces HTTPS on a trusted host for every request and redirect hop unless explicitly bypassed in tests.
Uri validateUpdateUri(Uri uri, {bool allowInsecure = false}) {
  if (allowInsecure && (uri.scheme == 'http' || uri.scheme == 'https')) {
    return uri;
  }
  if (uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      !_isAllowedUpdateHost(uri)) {
    throw UpdateFailure(
      UpdateErrorKind.insecureUrl,
      'Update URL must use https:// on a trusted host: $uri',
    );
  }
  return uri;
}

Uri resolveUpdateRedirectUri(
  Uri current,
  String location, {
  bool allowInsecure = false,
}) {
  final String trimmed = location.trim();
  if (trimmed.isEmpty) {
    throw const UpdateFailure(
      UpdateErrorKind.httpStatus,
      'Redirect response missing Location header',
    );
  }
  final Uri resolved = current.resolve(trimmed);
  return validateUpdateUri(resolved, allowInsecure: allowInsecure);
}

UpdateManifest parseMondchatManifest(String rawBody) {
  final String cleaned = rawBody.startsWith('\uFEFF')
      ? rawBody.substring(1)
      : rawBody;
  final Object? decoded;
  try {
    decoded = jsonDecode(cleaned);
  } catch (error) {
    throw UpdateFailure(
      UpdateErrorKind.invalidManifest,
      'Invalid manifest JSON: $error',
    );
  }
  final JsonMap? map = asJsonMap(decoded);
  if (map == null) {
    throw const UpdateFailure(
      UpdateErrorKind.invalidManifest,
      'Manifest root must be a JSON object',
    );
  }
  final String version = _optString(map['version']) ?? '';
  if (version.isEmpty) {
    throw const UpdateFailure(
      UpdateErrorKind.invalidManifest,
      'Manifest missing version field',
    );
  }
  final int build = _optInt(map['build']) ?? 0;
  return UpdateManifest(
    schemaVersion: _optInt(map['schemaVersion']),
    product: _optString(map['product']),
    channel: _optString(map['channel']),
    version: version,
    build: build < 0 ? 0 : build,
    publishedAt: _optString(map['publishedAt']),
    url: _optString(map['url']),
    sha256: _optString(map['sha256']),
    size: _optInt(map['size']),
    installerUrl: _optString(map['installerUrl']),
    installerSha256: _optString(map['installerSha256']),
    installerSize: _optInt(map['installerSize']),
    releaseNotesUrl: _optString(map['releaseNotesUrl']),
  );
}

int compareSemverCore(String a, String b) {
  final List<int> pa = _parseSemverParts(a);
  final List<int> pb = _parseSemverParts(b);
  for (int i = 0; i < 3; i++) {
    if (pa[i] != pb[i]) {
      return pa[i] > pb[i] ? 1 : -1;
    }
  }
  return 0;
}

/// Evaluates whether a remote manifest offers an update for the current install.
/// Cross-channel switches compare version strings because stable and canary build
/// number namespaces are intentionally disjoint.
bool isUpdateAvailable({
  required UpdateManifest manifest,
  required int currentBuild,
  required String? currentVersionText,
  required UpdateChannel installedChannel,
  required UpdateChannel targetChannel,
}) {
  if (installedChannel != targetChannel) {
    final String installed = (currentVersionText ?? '').trim();
    return installed.isEmpty || manifest.version != installed;
  }
  if (manifest.build > 0 && currentBuild > 0) {
    return manifest.build > currentBuild;
  }
  final String installed = (currentVersionText ?? '').trim();
  if (installed.isEmpty) {
    return manifest.build > currentBuild;
  }
  final int semverCmp = compareSemverCore(manifest.version, installed);
  if (semverCmp != 0) {
    return semverCmp > 0;
  }
  return manifest.build > currentBuild;
}

/// Detects an Inno Setup installation vs a portable zip extraction.
bool detectInnoInstallation(Directory appDir) {
  final String sep = Platform.pathSeparator;
  return File('${appDir.path}${sep}unins000.exe').existsSync() ||
      File('${appDir.path}${sep}uninstall.exe').existsSync();
}

/// Picks installer or portable zip while requiring both HTTPS URL and valid SHA-256.
UpdateArtifact selectVerifiedArtifact(
  UpdateManifest manifest, {
  required bool isInstalled,
  bool allowInsecure = false,
}) {
  if (isInstalled &&
      manifest.installerUrl != null &&
      isValidSha256Hex(manifest.installerSha256)) {
    final Uri uri = validateUpdateUri(
      Uri.parse(manifest.installerUrl!),
      allowInsecure: allowInsecure,
    );
    return UpdateArtifact(
      kind: UpdateArtifactKind.installerExe,
      url: uri.toString(),
      sha256: manifest.installerSha256!.trim().toLowerCase(),
      size: _positiveInt(manifest.installerSize),
    );
  }
  if (manifest.url != null && isValidSha256Hex(manifest.sha256)) {
    final Uri uri = validateUpdateUri(
      Uri.parse(manifest.url!),
      allowInsecure: allowInsecure,
    );
    return UpdateArtifact(
      kind: UpdateArtifactKind.portableZip,
      url: uri.toString(),
      sha256: manifest.sha256!.trim().toLowerCase(),
      size: _positiveInt(manifest.size),
    );
  }
  throw const UpdateFailure(
    UpdateErrorKind.invalidManifest,
    'Manifest missing HTTPS download URL or valid SHA-256 digest',
  );
}

class IoUpdateHttpTransport implements UpdateHttpTransport {
  IoUpdateHttpTransport({
    this.connectTimeout = kUpdateConnectTimeout,
    this.readTimeout = kUpdateReadTimeout,
    this.allowInsecureForTesting = false,
  });

  final Duration connectTimeout;
  final Duration readTimeout;
  final bool allowInsecureForTesting;

  @override
  Future<({int statusCode, String body})> fetchText(
    Uri uri, {
    required String userAgent,
  }) async {
    final HttpClient client = HttpClient()..connectionTimeout = connectTimeout;
    try {
      final HttpClientResponse response = await _sendWithRedirects(
        client,
        uri,
        userAgent: userAgent,
        accept: 'application/json',
      );
      final String body = await response
          .transform(utf8.decoder)
          .join()
          .timeout(readTimeout);
      return (statusCode: response.statusCode, body: body);
    } on UpdateFailure {
      rethrow;
    } on TimeoutException catch (error) {
      throw UpdateFailure(UpdateErrorKind.network, 'Request timed out: $error');
    } catch (error) {
      throw UpdateFailure(UpdateErrorKind.network, '$error');
    } finally {
      client.close(force: true);
    }
  }

  @override
  Future<UpdateStreamResponse> openDownload(
    Uri uri, {
    required String userAgent,
  }) async {
    // Disable autoUncompress so received byte counts match Content-Length and file size.
    final HttpClient client = HttpClient()
      ..connectionTimeout = connectTimeout
      ..autoUncompress = false;
    try {
      final HttpClientResponse response = await _sendWithRedirects(
        client,
        uri,
        userAgent: userAgent,
        accept: 'application/octet-stream',
      );
      final int? contentLength = response.contentLength >= 0
          ? response.contentLength
          : null;
      final Stream<List<int>> wrapped = _wrapClientStream(
        response,
        client,
        readTimeout,
      );
      return UpdateStreamResponse(
        statusCode: response.statusCode,
        contentLength: contentLength,
        stream: wrapped,
        onAbort: () => client.close(force: true),
      );
    } catch (error) {
      client.close(force: true);
      if (error is UpdateFailure) {
        rethrow;
      }
      if (error is TimeoutException) {
        throw UpdateFailure(
          UpdateErrorKind.network,
          'Download timed out: $error',
        );
      }
      throw UpdateFailure(UpdateErrorKind.network, '$error');
    }
  }

  Future<HttpClientResponse> _sendWithRedirects(
    HttpClient client,
    Uri initial, {
    required String userAgent,
    required String accept,
  }) async {
    Uri current = validateUpdateUri(
      initial,
      allowInsecure: allowInsecureForTesting,
    );
    for (int hop = 0; hop <= kMaxUpdateRedirects; hop++) {
      final HttpClientRequest request = await client
          .getUrl(current)
          .timeout(connectTimeout);
      request.followRedirects = false;
      request.headers.set(HttpHeaders.userAgentHeader, userAgent);
      request.headers.set(HttpHeaders.acceptHeader, accept);
      final HttpClientResponse response = await request.close().timeout(
        readTimeout,
      );
      final int code = response.statusCode;
      if (code == HttpStatus.movedPermanently ||
          code == HttpStatus.found ||
          code == HttpStatus.seeOther ||
          code == HttpStatus.temporaryRedirect ||
          code == HttpStatus.permanentRedirect) {
        await response.drain<void>();
        final String location =
            response.headers.value(HttpHeaders.locationHeader) ?? '';
        current = resolveUpdateRedirectUri(
          current,
          location,
          allowInsecure: allowInsecureForTesting,
        );
        continue;
      }
      return response;
    }
    throw const UpdateFailure(
      UpdateErrorKind.httpStatus,
      'Exceeded maximum redirect hops',
    );
  }
}

Stream<List<int>> _wrapClientStream(
  HttpClientResponse response,
  HttpClient client,
  Duration readTimeout,
) async* {
  try {
    await for (final List<int> chunk in response.timeout(readTimeout)) {
      yield chunk;
    }
  } finally {
    client.close(force: true);
  }
}

/// Downloads an artifact to a `.part` file, verifies declared size and SHA-256,
/// and atomically renames to the final path only after all checks succeed.
Future<File> downloadAndVerifyArtifact({
  required UpdateHttpTransport transport,
  required UpdateArtifact artifact,
  required Directory stagingDir,
  required String fileName,
  required String userAgent,
  required UpdateCancelToken cancelToken,
  required void Function(int receivedBytes, int? totalBytes) onProgress,
  required void Function() onVerifying,
  bool allowInsecureForTesting = false,
}) async {
  final Uri uri = validateUpdateUri(
    Uri.parse(artifact.url),
    allowInsecure: allowInsecureForTesting,
  );
  if (artifact.size != null && artifact.size! > kMaxUpdateArtifactBytes) {
    throw UpdateFailure(
      UpdateErrorKind.sizeMismatch,
      'Declared artifact size exceeds limit: ${artifact.size}',
    );
  }
  try {
    stagingDir.createSync(recursive: true);
  } catch (error) {
    throw UpdateFailure(
      UpdateErrorKind.diskError,
      'Cannot create staging directory: $error',
    );
  }

  final String sep = Platform.pathSeparator;
  final File partFile = File('${stagingDir.path}$sep$fileName.part');
  final File finalFile = File('${stagingDir.path}$sep$fileName');
  _tryDeleteFile(partFile);
  _tryDeleteFile(finalFile);

  if (cancelToken.isCancelled) {
    throw const UpdateFailure(
      UpdateErrorKind.cancelled,
      'Download cancelled before start',
    );
  }

  final UpdateStreamResponse response = await transport.openDownload(
    uri,
    userAgent: userAgent,
  );
  if (response.onAbort != null) {
    cancelToken.bind(response.onAbort!);
  }

  if (response.statusCode < 200 || response.statusCode >= 300) {
    response.onAbort?.call();
    throw UpdateFailure(
      UpdateErrorKind.httpStatus,
      'HTTP ${response.statusCode}',
    );
  }

  final int? expectedSize = artifact.size;
  final int? headerSize = response.contentLength;
  if (expectedSize != null &&
      headerSize != null &&
      headerSize > 0 &&
      headerSize != expectedSize) {
    response.onAbort?.call();
    throw UpdateFailure(
      UpdateErrorKind.sizeMismatch,
      'Content-Length $headerSize does not match manifest size $expectedSize',
    );
  }
  final int? totalBytes = expectedSize ?? headerSize;
  if (totalBytes != null && totalBytes > kMaxUpdateArtifactBytes) {
    response.onAbort?.call();
    throw UpdateFailure(
      UpdateErrorKind.sizeMismatch,
      'Artifact size $totalBytes exceeds limit',
    );
  }

  IOSink? sink;
  int received = 0;
  int lastReportedBytes = 0;
  DateTime lastReportedAt = DateTime.fromMillisecondsSinceEpoch(0);
  onProgress(0, totalBytes);

  try {
    sink = partFile.openWrite();
    await for (final List<int> chunk in response.stream) {
      if (cancelToken.isCancelled) {
        throw const UpdateFailure(
          UpdateErrorKind.cancelled,
          'Download cancelled',
        );
      }
      if (chunk.isEmpty) {
        continue;
      }
      received += chunk.length;
      if (received > kMaxUpdateArtifactBytes) {
        throw UpdateFailure(
          UpdateErrorKind.sizeMismatch,
          'Download exceeded maximum allowed size ($kMaxUpdateArtifactBytes)',
        );
      }
      if (expectedSize != null && received > expectedSize) {
        throw UpdateFailure(
          UpdateErrorKind.sizeMismatch,
          'Downloaded bytes ($received) exceeded manifest size ($expectedSize)',
        );
      }
      sink.add(chunk);
      final DateTime now = DateTime.now();
      if (received - lastReportedBytes >= kProgressEmitStepBytes ||
          now.difference(lastReportedAt) >= kProgressEmitInterval) {
        lastReportedBytes = received;
        lastReportedAt = now;
        onProgress(received, totalBytes);
      }
    }
    await sink.flush();
    await sink.close();
    sink = null;

    if (cancelToken.isCancelled) {
      throw const UpdateFailure(
        UpdateErrorKind.cancelled,
        'Download cancelled',
      );
    }
    onProgress(received, totalBytes);

    if (received == 0) {
      throw const UpdateFailure(
        UpdateErrorKind.sizeMismatch,
        'Downloaded file is empty',
      );
    }
    if (expectedSize != null && received != expectedSize) {
      throw UpdateFailure(
        UpdateErrorKind.sizeMismatch,
        'Downloaded $received bytes, expected $expectedSize',
      );
    }

    onVerifying();
    final String actualSha256 = await computeFileSha256(partFile);
    if (actualSha256 != artifact.sha256.toLowerCase()) {
      throw UpdateFailure(
        UpdateErrorKind.hashMismatch,
        'SHA-256 mismatch: got $actualSha256, expected ${artifact.sha256.toLowerCase()}',
      );
    }

    if (cancelToken.isCancelled) {
      throw const UpdateFailure(
        UpdateErrorKind.cancelled,
        'Download cancelled',
      );
    }

    return partFile.renameSync(finalFile.path);
  } catch (error) {
    if (sink != null) {
      try {
        await sink.close();
      } catch (_) {
        // Best-effort close before removing partial file.
      }
    }
    response.onAbort?.call();
    _tryDeleteFile(partFile);
    _tryDeleteFile(finalFile);
    if (cancelToken.isCancelled) {
      throw const UpdateFailure(
        UpdateErrorKind.cancelled,
        'Download cancelled',
      );
    }
    if (error is UpdateFailure) {
      rethrow;
    }
    if (error is TimeoutException) {
      throw UpdateFailure(
        UpdateErrorKind.network,
        'Download timed out: $error',
      );
    }
    if (error is FileSystemException) {
      throw UpdateFailure(UpdateErrorKind.diskError, '$error');
    }
    throw UpdateFailure(UpdateErrorKind.network, '$error');
  }
}

Future<String> computeFileSha256(File file) async {
  final Digest digest = await sha256.bind(file.openRead()).first;
  return digest.toString().toLowerCase();
}

/// Resolves a writable staging folder, preferring `{app}\updater\staging` and falling back
/// to user-writable appdata when `{app}` is read-only.
Directory resolveWritableStagingDir(
  Directory appDir, {
  List<Directory>? fallbackDirs,
}) {
  final String sep = Platform.pathSeparator;
  final List<Directory> candidates = <Directory>[
    Directory('${appDir.path}${sep}updater${sep}staging'),
    ...?fallbackDirs,
    if ((Platform.environment['LOCALAPPDATA'] ?? '').isNotEmpty)
      Directory(
        '${Platform.environment['LOCALAPPDATA']}${sep}MondChat${sep}updater${sep}staging',
      ),
    Directory(
      '${Directory.systemTemp.path}${sep}MondChat-updater${sep}staging',
    ),
  ];
  for (final Directory dir in candidates) {
    if (_canWriteDirectory(dir)) {
      return dir;
    }
  }
  throw const UpdateFailure(
    UpdateErrorKind.diskError,
    'No writable staging directory available for updates',
  );
}

/// Removes leftover partial downloads, unpacked payloads, backups, and helper scripts.
void cleanupStagingDirectory(Directory stagingDir) {
  if (!stagingDir.existsSync()) {
    return;
  }
  try {
    for (final FileSystemEntity entity in stagingDir.listSync()) {
      final String name = entity.uri.pathSegments
          .where((String segment) => segment.isNotEmpty)
          .last;
      final bool isRemovable =
          name.endsWith('.part') ||
          name.startsWith('unpack-') ||
          name.startsWith('backup-') ||
          name.startsWith('apply-update-') ||
          name.endsWith('.zip') ||
          name.endsWith('.exe');
      if (!isRemovable) {
        continue;
      }
      try {
        entity.deleteSync(recursive: true);
      } catch (_) {
        // Ignore files locked by another process; next launch retries cleanup.
      }
    }
  } catch (_) {
    // Cleanup is best-effort and must never crash startup.
  }
}

/// Reads and consumes a post-exit failure report written by the detached apply script.
({UpdateErrorKind kind, String detail})? consumeLastApplyFailure(
  File resultFile,
) {
  if (!resultFile.existsSync()) {
    return null;
  }
  try {
    final String raw = resultFile.readAsStringSync();
    _tryDeleteFile(resultFile);
    final String cleaned = raw.startsWith('\uFEFF') ? raw.substring(1) : raw;
    final JsonMap? json = asJsonMap(jsonDecode(cleaned));
    if (json == null || json['status'] == 'ok') {
      return null;
    }
    final String detail = _optString(json['message']) ?? 'Apply script failed';
    final String code = _optString(json['code']) ?? '';
    final UpdateErrorKind kind = code == 'hash_mismatch'
        ? UpdateErrorKind.hashMismatch
        : UpdateErrorKind.applyFailed;
    return (kind: kind, detail: detail);
  } catch (_) {
    _tryDeleteFile(resultFile);
    return null;
  }
}

bool _canWriteDirectory(Directory dir) {
  try {
    dir.createSync(recursive: true);
    final File probe = File(
      '${dir.path}${Platform.pathSeparator}.write-probe-$pid',
    );
    probe.writeAsStringSync('');
    probe.deleteSync();
    return true;
  } catch (_) {
    return false;
  }
}

void _tryDeleteFile(File file) {
  try {
    if (file.existsSync()) {
      file.deleteSync();
    }
  } catch (_) {
    // Best-effort cleanup.
  }
}

String? _optString(Object? value) {
  if (value is! String) {
    return null;
  }
  final String trimmed = value.trim();
  return trimmed.isEmpty ? null : trimmed;
}

int? _optInt(Object? value) {
  if (value is int) {
    return value;
  }
  if (value is num) {
    return value.toInt();
  }
  if (value is String) {
    return int.tryParse(value.trim());
  }
  return null;
}

int? _positiveInt(int? value) => value != null && value > 0 ? value : null;

List<int> _parseSemverParts(String version) {
  String trimmed = version.trim();
  if (trimmed.startsWith('v') || trimmed.startsWith('V')) {
    trimmed = trimmed.substring(1);
  }
  final String core = trimmed.split(RegExp(r'[-+]')).first;
  final List<String> segments = core.split('.');
  final List<int> parts = <int>[0, 0, 0];
  for (int i = 0; i < 3 && i < segments.length; i++) {
    final RegExpMatch? digits = RegExp(r'^\d+').firstMatch(segments[i].trim());
    parts[i] = digits == null ? 0 : (int.tryParse(digits.group(0)!) ?? 0);
  }
  return parts;
}
