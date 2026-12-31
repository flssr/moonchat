import 'dart:io';

import 'package:flutter/material.dart';

import '../call_sounds.dart';
import '../message_sound.dart';
import '../settings/settings.dart';
import '../sound_preview.dart';
import '../theme.dart';
import 'settings_rows.dart';

const List<(int, String)> _volumes = <(int, String)>[
  (40, '低'),
  (70, '中'),
  (100, '高'),
];

/// Notifications and every sound: of new messages, of calls from an AI, and while calling one.
class SoundSettings extends StatefulWidget {
  const SoundSettings({
    super.key,
    required this.t,
    required this.notify,
    required this.onNotify,
    required this.messageSound,
    required this.onMessageSound,
    this.messageSoundVolume = 100,
    this.onMessageSoundVolume,
    required this.callSounds,
    this.play,
  });

  final String Function(String zh) t;
  final bool notify;
  final ValueChanged<bool> onNotify;
  final String messageSound;

  /// Null where there is no message sound to choose.
  final ValueChanged<String>? onMessageSound;
  final int messageSoundVolume;
  final ValueChanged<int>? onMessageSoundVolume;

  /// Null in builds without calls.
  final CallSoundsFile? callSounds;

  /// Only for tests.
  final WavePlayer? play;

  @override
  State<SoundSettings> createState() => _SoundSettingsState();
}

class _SoundSettingsState extends State<SoundSettings> {
  late final SoundPreview _preview = SoundPreview(play: widget.play);
  late bool _notify = widget.notify;
  late String _message = widget.messageSound;
  late int _messageVolume = widget.messageSoundVolume;
  late CallSounds _calls = widget.callSounds?.load() ?? const CallSounds();
  String? _problem;

  @override
  void dispose() {
    _preview.dispose();
    super.dispose();
  }

  void _autoPreview(String file, int volume) {
    if (!File(file).existsSync()) {
      _preview.stop();
      return;
    }
    _preview.play(file, volume: volume);
  }

  void _setNotify(bool value) {
    _preview.stop();
    setState(() => _notify = value);
    widget.onNotify(value);
  }

  void _setMessage(String style) {
    setState(() {
      _message = style;
      _problem = null;
    });
    widget.onMessageSound!(style);
    if (style == kMessageSoundOff) {
      _preview.stop();
    } else {
      _autoPreview(messageSoundFile(style), _messageVolume);
    }
  }

  void _setMessageVolume(int volume) {
    setState(() {
      _messageVolume = volume;
      _problem = null;
    });
    widget.onMessageSoundVolume?.call(volume);
    if (_message != kMessageSoundOff) {
      _autoPreview(messageSoundFile(_message), volume);
    }
  }

  void _setCalls(CallSounds sounds, {String? previewFile}) {
    final bool saved = widget.callSounds!.save(sounds);
    setState(() {
      _problem = saved ? null : '操作失败，请重试';
      if (saved) {
        _calls = sounds;
      }
    });
    if (!saved || previewFile == null) {
      _preview.stop();
      return;
    }
    _autoPreview(previewFile, sounds.volume);
  }

  void _listen(String file, int volume) {
    final bool played = _preview.toggle(file, volume: volume);
    setState(() => _problem = played ? null : '这个声音放不出来');
  }

  Widget _sound({
    required String key,
    required String label,
    String? about,
    required String style,
    required ValueChanged<String>? onChanged,
    required String Function(String style) file,
    int volume = 100,
  }) {
    final String Function(String) t = widget.t;
    final bool off = style == kMessageSoundOff;
    return SettingsRow(
      label: t(label),
      about: about == null ? null : t(about),
      control: Row(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Flexible(
            child: SettingsChoice<String>(
              key: ValueKey<String>('$key-sound'),
              name: t(label),
              options: <(String, String)>[
                ('bounce', t('蹦蹦')),
                ('bubble', t('泡泡')),
                ('pixel', t('像素')),
                (kMessageSoundOff, t('静音')),
              ],
              selected: (String value) => value == style,
              onChanged: onChanged,
            ),
          ),
          const SizedBox(width: 4),
          ValueListenableBuilder<String?>(
            valueListenable: _preview,
            builder: (BuildContext context, String? playing, _) {
              final bool plays = !off && playing == file(style);
              return IconButton(
                key: ValueKey<String>('$key-sound-try'),
                tooltip: '${t(plays ? '停止' : '试听')}: ${t(label)}',
                visualDensity: VisualDensity.compact,
                color: context.moon.ink2,
                onPressed: off || onChanged == null
                    ? null
                    : () => _listen(file(style), volume),
                icon: Icon(
                  plays ? Icons.stop_rounded : Icons.play_arrow_rounded,
                  size: 20,
                ),
              );
            },
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final String Function(String) t = widget.t;
    final CallSoundsFile? calls = widget.callSounds;
    final bool callsSilent =
        _calls.ring == kMessageSoundOff && _calls.wait == kMessageSoundOff;
    return SettingsGroup(
      title: t('通知与声音'),
      children: <Widget>[
        MergeSemantics(
          child: SettingsRow(
            label: t('消息通知'),
            small: true,
            about: t('收到消息时弹出桌面通知'),
            control: Switch(
              key: const ValueKey<String>('settings-notify'),
              value: _notify,
              materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
              onChanged: _setNotify,
            ),
          ),
        ),
        if (widget.onMessageSound != null) ...<Widget>[
          _sound(
            key: 'message',
            label: '消息提示音',
            style: _message,
            onChanged: _notify ? _setMessage : null,
            file: messageSoundFile,
            volume: _messageVolume,
          ),
          SettingsRow(
            label: t('消息提示音音量'),
            control: SettingsChoice<int>(
              key: const ValueKey<String>('message-volume'),
              name: t('消息提示音音量'),
              options: <(int, String)>[
                for (final (int volume, String label) in _volumes)
                  (volume, t(label)),
              ],
              selected: (int volume) => volume == _messageVolume,
              onChanged: _notify && _message != kMessageSoundOff
                  ? _setMessageVolume
                  : null,
            ),
          ),
        ],
        if (calls != null) ...<Widget>[
          _sound(
            key: 'ring',
            label: '来电铃声',
            about: 'AI 打来时响',
            style: _calls.ring,
            onChanged: (String style) => _setCalls(
              _calls.copyWith(ring: style),
              previewFile: style == kMessageSoundOff
                  ? null
                  : calls.wav('$style-ring'),
            ),
            file: (String style) => calls.wav('$style-ring'),
            volume: _calls.volume,
          ),
          _sound(
            key: 'wait',
            label: '等待音',
            about: '你打过去时，接通前播放；这时麦克风不收音',
            style: _calls.wait,
            onChanged: (String style) => _setCalls(
              _calls.copyWith(wait: style),
              previewFile: style == kMessageSoundOff
                  ? null
                  : calls.wav('$style-wait'),
            ),
            file: (String style) => calls.wav('$style-wait'),
            volume: _calls.volume,
          ),
          SettingsRow(
            label: t('来电和等待音的音量'),
            control: SettingsChoice<int>(
              key: const ValueKey<String>('call-volume'),
              name: t('来电和等待音的音量'),
              options: <(int, String)>[
                for (final (int volume, String label) in _volumes)
                  (volume, t(label)),
              ],
              selected: (int volume) => volume == _calls.volume,
              onChanged: callsSilent
                  ? null
                  : (int volume) => _setCalls(
                      _calls.copyWith(volume: volume),
                      previewFile: _calls.ring != kMessageSoundOff
                          ? calls.wav('${_calls.ring}-ring')
                          : calls.wav('${_calls.wait}-wait'),
                    ),
            ),
          ),
        ],
        if (_problem != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            child: Text(
              t(_problem!),
              style: TextStyle(fontSize: 12, color: context.moon.accent),
            ),
          ),
      ],
    );
  }
}
