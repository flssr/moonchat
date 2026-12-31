import 'dart:ffi';
import 'dart:io';

import 'package:ffi/ffi.dart';

import 'settings/settings.dart';
import 'sound_preview.dart';

final String _bundled = <String>[
  File(Platform.resolvedExecutable).parent.path,
  'data',
  'flutter_assets',
  'assets',
  'sounds',
].join(Platform.pathSeparator);

/// The bundled file of one of [kMessageSounds].
String messageSoundFile(String style) => _fileIn(_bundled, style);

String _fileIn(String folder, String style) =>
    '$folder${Platform.pathSeparator}$style-message.wav';

/// Plays a sound file; false when it can't be played.
typedef SoundPlayer = bool Function(String file);

/// The sound of a new message, played by Windows itself from the files bundled with the app.
/// Nothing here may throw: receiving messages matters more.
class MessageSound {
  MessageSound({
    SoundPlayer? play,
    WavePlayer? playScaled,
    bool Function()? quiet,
    DateTime Function()? now,
    String? folder,
  }) : _play = play ?? _playFile,
       _playScaled = playScaled ?? playWave,
       _quiet = quiet ?? _isQuiet,
       _now = now ?? DateTime.now,
       _folder = folder ?? _bundled;

  /// Several messages at once make one sound.
  static const Duration apart = Duration(seconds: 2);

  final SoundPlayer _play;
  final WavePlayer _playScaled;
  final bool Function() _quiet;
  final DateTime Function()? _now;
  final String _folder;
  DateTime? _last;

  /// One of [kMessageSounds], or [kMessageSoundOff].
  String style = kMessageSounds.first;

  /// Percentage volume (40 / 70 / 100); below 100 plays scaled WAV bytes in memory.
  int volume = 100;

  /// Whether the notification should be silent, because this has taken care of the sound.
  bool forMessage() {
    if (style == kMessageSoundOff) {
      return true;
    }
    try {
      final DateTime now = (_now ?? DateTime.now)();
      final DateTime? last = _last;
      if (last != null && now.difference(last).abs() < apart || _quiet()) {
        return true;
      }
      _last = now;
      final String file = _fileIn(_folder, style);
      if (!kMessageSounds.contains(style) || !File(file).existsSync()) {
        return false;
      }
      if (volume < 100) {
        return _playScaled(quieter(File(file).readAsBytesSync(), volume));
      }
      return _play(file);
    } catch (_) {
      return false; // then Windows plays its own
    }
  }
}

/// Of Windows; it plays one sound at a time.
final int Function(Pointer<Utf16>, Pointer<Void>, int) playSound =
    DynamicLibrary.open('winmm.dll').lookupFunction<
      Int32 Function(Pointer<Utf16>, Pointer<Void>, Uint32),
      int Function(Pointer<Utf16>, Pointer<Void>, int)
    >('PlaySoundW');

bool _playFile(String file) {
  const int async = 0x1, noDefault = 0x2, fileName = 0x20000;
  final Pointer<Utf16> name = file.toNativeUtf16();
  try {
    return playSound(name, nullptr, async | noDefault | fileName) != 0;
  } finally {
    malloc.free(name);
  }
}

/// Locked, full screen or do not disturb: Windows shows no notification then either.
bool _isQuiet() {
  const int acceptsNotifications = 5;
  final Pointer<Int32> state = calloc<Int32>();
  try {
    final int Function(Pointer<Int32>) query =
        DynamicLibrary.open('shell32.dll').lookupFunction<
          Int32 Function(Pointer<Int32>),
          int Function(Pointer<Int32>)
        >('SHQueryUserNotificationState');
    if (query(state) == 0 && state.value != acceptsNotifications) {
      return true;
    }
    return _doNotDisturb();
  } catch (_) {
    return false;
  } finally {
    calloc.free(state);
  }
}

/// Windows has no documented way to ask. Without an answer it counts as off.
bool _doNotDisturb() {
  const int focusAssist = 0xD83063EA3BF1C75;
  final Pointer<Uint64> name = calloc<Uint64>()..value = focusAssist;
  final Pointer<Uint32> stamp = calloc<Uint32>();
  final Pointer<Uint32> state = calloc<Uint32>();
  final Pointer<Uint32> size = calloc<Uint32>()..value = 4;
  try {
    final int Function(
      Pointer<Uint64>,
      Pointer<Void>,
      Pointer<Void>,
      Pointer<Uint32>,
      Pointer<Uint32>,
      Pointer<Uint32>,
    )
    query = DynamicLibrary.open('ntdll.dll')
        .lookupFunction<
          Int32 Function(
            Pointer<Uint64>,
            Pointer<Void>,
            Pointer<Void>,
            Pointer<Uint32>,
            Pointer<Uint32>,
            Pointer<Uint32>,
          ),
          int Function(
            Pointer<Uint64>,
            Pointer<Void>,
            Pointer<Void>,
            Pointer<Uint32>,
            Pointer<Uint32>,
            Pointer<Uint32>,
          )
        >('NtQueryWnfStateData');
    return query(name, nullptr, nullptr, stamp, state, size) == 0 &&
        size.value == 4 &&
        (state.value == 1 || state.value == 2);
  } finally {
    calloc
      ..free(name)
      ..free(stamp)
      ..free(state)
      ..free(size);
  }
}
