import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import 'settings/settings.dart';
import 'video_call.dart';

/// What the user hears around a video call: when an AI calls, and while calling one.
@immutable
class CallSounds {
  const CallSounds({
    this.ring = 'bounce',
    this.wait = 'bounce',
    this.volume = 70,
  });

  /// One of [kMessageSounds], or [kMessageSoundOff].
  final String ring;
  final String wait;

  /// Of both, 0 to 100.
  final int volume;

  /// Anything missing or wrong becomes the default, each by itself.
  factory CallSounds.fromJson(Object? json) {
    final Map<Object?, Object?> map = json is Map ? json : const {};
    String style(Object? value) =>
        value == kMessageSoundOff || kMessageSounds.contains(value)
        ? value! as String
        : kMessageSounds.first;
    final Object? volume = map['volume'];
    return CallSounds(
      ring: style(map['ring']),
      wait: style(map['wait']),
      volume: volume is int ? volume.clamp(0, 100) : 70,
    );
  }

  Map<String, Object?> toJson() => <String, Object?>{
    'ring': ring,
    'wait': wait,
    'volume': volume,
  };

  CallSounds copyWith({String? ring, String? wait, int? volume}) => CallSounds(
    ring: ring ?? this.ring,
    wait: wait ?? this.wait,
    volume: volume ?? this.volume,
  );
}

/// `sounds.json` beside the call program, which reads it before each ring and call, also while
/// this app is closed. Only this app writes it.
class CallSoundsFile {
  const CallSoundsFile(this.folder);

  /// Null in builds without a call program.
  static CallSoundsFile? ofProgram(VideoCallLauncher launcher) =>
      launcher.available
      ? CallSoundsFile(File(launcher.program).parent.parent.path)
      : null;

  final String folder;

  File get _file => File('$folder${Platform.pathSeparator}sounds.json');

  /// The sound files of the call program.
  String wav(String name) =>
      '$folder${Platform.pathSeparator}sounds${Platform.pathSeparator}$name.wav';

  CallSounds load() {
    try {
      return CallSounds.fromJson(jsonDecode(_file.readAsStringSync()));
    } catch (_) {
      return const CallSounds();
    }
  }

  /// False when it couldn't be saved. The call program never sees half a file.
  bool save(CallSounds sounds) {
    final File fresh = File('$folder${Platform.pathSeparator}sounds.json.new');
    try {
      fresh.writeAsStringSync(jsonEncode(sounds.toJson()), flush: true);
      for (int left = 5; ; left--) {
        try {
          fresh.renameSync(_file.path);
          return true;
        } on FileSystemException {
          if (left == 0) {
            rethrow;
          }
          sleep(const Duration(milliseconds: 20)); // just being read
        }
      }
    } catch (_) {
      try {
        fresh.deleteSync();
      } catch (_) {}
      return false;
    }
  }
}
