import 'package:flutter/foundation.dart';

/// Update release track for desktop builds.
enum UpdateChannel {
  stable,
  canary;

  String get feedUrl => switch (this) {
    UpdateChannel.stable =>
      'https://github.com/flssr/moonchat/releases/download/preview/latest.json',
    UpdateChannel.canary => 'https://github.com/flssr/moonchat/releases/download/mondchat-canary/latest.json',
  };

  static UpdateChannel fromName(String? raw) => switch (raw?.trim()) {
    'canary' => UpdateChannel.canary,
    _ => UpdateChannel.stable,
  };
}

/// Lifecycle phase of an in-app desktop update.
enum UpdateStage {
  idle,
  checking,
  upToDate,
  available,
  downloading,
  verifying,
  installing,
  readyToRestart,
  error,
}

/// Packaging format selected for the current installation.
enum UpdateArtifactKind { portableZip, installerExe }

/// Structured failure reason so UI can render localized messages without parsing prose.
enum UpdateErrorKind {
  network,
  httpStatus,
  invalidManifest,
  insecureUrl,
  hashMismatch,
  sizeMismatch,
  cancelled,
  diskError,
  applyFailed,
  unavailable,
}

@immutable
class UpdateArtifact {
  const UpdateArtifact({
    required this.kind,
    required this.url,
    required this.sha256,
    this.size,
  });

  final UpdateArtifactKind kind;
  final String url;
  final String sha256;
  final int? size;
}

@immutable
class UpdateManifest {
  const UpdateManifest({
    required this.version,
    required this.build,
    this.schemaVersion,
    this.product,
    this.channel,
    this.publishedAt,
    this.url,
    this.sha256,
    this.size,
    this.installerUrl,
    this.installerSha256,
    this.installerSize,
    this.releaseNotesUrl,
  });

  final int? schemaVersion;
  final String? product;
  final String? channel;
  final String version;
  final int build;
  final String? publishedAt;
  final String? url;
  final String? sha256;
  final int? size;
  final String? installerUrl;
  final String? installerSha256;
  final int? installerSize;
  final String? releaseNotesUrl;
}

@immutable
class UpdateState {
  const UpdateState({
    required this.stage,
    required this.channel,
    this.currentVersion,
    this.latestVersion,
    this.receivedBytes = 0,
    this.totalBytes,
    this.artifactKind,
    this.errorKind,
    this.errorDetail,
    this.canCancel = false,
    this.canRetry = false,
  });

  final UpdateStage stage;
  final UpdateChannel channel;
  final String? currentVersion;
  final String? latestVersion;
  final int receivedBytes;
  final int? totalBytes;
  final UpdateArtifactKind? artifactKind;
  final UpdateErrorKind? errorKind;
  final String? errorDetail;
  final bool canCancel;
  final bool canRetry;

  bool get isBusy =>
      stage == UpdateStage.checking ||
      stage == UpdateStage.downloading ||
      stage == UpdateStage.verifying ||
      stage == UpdateStage.installing;

  double? get progress {
    final int? total = totalBytes;
    if (total == null || total <= 0) {
      return null;
    }
    return (receivedBytes / total).clamp(0.0, 1.0);
  }

  UpdateState copyWith({
    UpdateStage? stage,
    UpdateChannel? channel,
    String? currentVersion,
    bool clearCurrentVersion = false,
    String? latestVersion,
    bool clearLatestVersion = false,
    int? receivedBytes,
    int? totalBytes,
    bool clearTotalBytes = false,
    UpdateArtifactKind? artifactKind,
    bool clearArtifactKind = false,
    UpdateErrorKind? errorKind,
    bool clearError = false,
    String? errorDetail,
    bool? canCancel,
    bool? canRetry,
  }) => UpdateState(
    stage: stage ?? this.stage,
    channel: channel ?? this.channel,
    currentVersion: clearCurrentVersion
        ? null
        : (currentVersion ?? this.currentVersion),
    latestVersion: clearLatestVersion
        ? null
        : (latestVersion ?? this.latestVersion),
    receivedBytes: receivedBytes ?? this.receivedBytes,
    totalBytes: clearTotalBytes ? null : (totalBytes ?? this.totalBytes),
    artifactKind: clearArtifactKind
        ? null
        : (artifactKind ?? this.artifactKind),
    errorKind: clearError ? null : (errorKind ?? this.errorKind),
    errorDetail: clearError ? null : (errorDetail ?? this.errorDetail),
    canCancel: canCancel ?? this.canCancel,
    canRetry: canRetry ?? this.canRetry,
  );
}

/// Desktop-only update contract; web builds pass null so Settings hides the section.
abstract class AppUpdate {
  String? get currentVersion;

  UpdateChannel get channel;

  UpdateState get state;

  Stream<UpdateState> get states;

  void setChannel(UpdateChannel channel);

  Future<UpdateState> check();

  Future<void> startUpdate();

  void cancel();

  Future<void> cleanupStaleArtifacts();

  void dispose();
}
