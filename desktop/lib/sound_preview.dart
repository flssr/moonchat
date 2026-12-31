import 'dart:ffi';
import 'dart:io';
import 'dart:math';

import 'package:ffi/ffi.dart';
import 'package:flutter/foundation.dart';

import 'message_sound.dart';
import 'util/timer_registry.dart';

/// Plays a whole sound file from memory, or ends what plays now when given null.
typedef WavePlayer = bool Function(Uint8List? wave);

/// Lets the user hear a sound in the settings, one at a time. The value is the file that plays.
class SoundPreview extends ValueNotifier<String?> {
  SoundPreview({WavePlayer? play}) : _play = play ?? playWave, super(null);

  final WavePlayer _play;
  static const String _endKey = 'end';
  final TimerRegistry _timers = TimerRegistry();

  /// Plays a file once; when it plays already, ends it. False when it can't be played.
  bool toggle(String file, {int volume = 100}) {
    if (value == file) {
      stop();
      return true;
    }
    return play(file, volume: volume);
  }

  /// Replaces any active preview with [file] at [volume].
  bool play(String file, {int volume = 100}) {
    stop();
    try {
      final Uint8List wave = quieter(File(file).readAsBytesSync(), volume);
      if (!_play(wave)) {
        return false;
      }
      value = file;
      _timers.schedule(_endKey, lengthOf(wave), stop);
      return true;
    } catch (_) {
      return false;
    }
  }

  void stop() {
    _timers.cancel(_endKey);
    if (value != null) {
      _play(null);
      value = null;
    }
  }

  @override
  void dispose() {
    stop();
    _timers.dispose();
    super.dispose();
  }
}

const int _header =
    44; // of the bundled files: 16 bits a sample, nothing but fmt and data

@visibleForTesting
Duration lengthOf(Uint8List wave) => Duration(
  milliseconds:
      (wave.length - _header) *
      1000 ~/
      ByteData.sublistView(wave).getUint32(28, Endian.little),
);

/// 0 to 100 as heard, which is not how samples scale.
Uint8List quieter(Uint8List wave, int volume) {
  final double level = pow(volume.clamp(0, 100) / 100, 2).toDouble();
  final Uint8List result = Uint8List.fromList(wave);
  final ByteData data = ByteData.sublistView(result);
  for (int i = _header; i + 1 < result.length; i += 2) {
    final int sample = data.getInt16(i, Endian.little);
    data.setInt16(i, (sample * level).truncate(), Endian.little);
  }
  return result;
}

Pointer<Uint8> _playing = nullptr;

/// Through Windows itself, which reads the memory until the sound ends.
bool playWave(Uint8List? wave) {
  const int async = 0x1, noDefault = 0x2, memory = 0x4;
  playSound(nullptr, nullptr, 0);
  if (_playing != nullptr) {
    malloc.free(_playing);
    _playing = nullptr;
  }
  if (wave == null) {
    return true;
  }
  _playing = malloc<Uint8>(wave.length);
  _playing.asTypedList(wave.length).setAll(0, wave);
  return playSound(_playing.cast(), nullptr, async | noDefault | memory) != 0;
}
