import 'package:flutter/material.dart';

import '../api/json.dart';
import '../i18n/moon_strings.dart';

/// 设置页的三档字号，UI 与持久化校验共用。
const double kTextScaleEpsilon = 0.001;

const List<(double, String)> kTextScaleOptions = <(double, String)>[
  (0.9, '小'),
  (1.0, '中'),
  (1.12, '大'),
];

/// The sounds for new messages; the files are `assets/sounds/<name>-message.wav`.
const List<String> kMessageSounds = <String>['bounce', 'bubble', 'pixel'];
const String kMessageSoundOff = 'off';
const List<int> kMessageSoundVolumes = <int>[40, 70, 100];

double? canonicalTextScale(double value) {
  for (final (double option, String _) in kTextScaleOptions) {
    if ((option - value).abs() < kTextScaleEpsilon) {
      return option;
    }
  }
  return null;
}

@immutable
class MoonSettings {
  const MoonSettings({
    this.textScale = 1.0,
    this.languageCode = 'zh',
    this.themeMode = ThemeMode.system,
    this.notifyOnMessage = true,
    this.messageSound = 'bounce',
    this.messageSoundVolume = 100,
    this.guideEmail,
  });

  static const MoonSettings defaults = MoonSettings();

  final double textScale;
  final String languageCode;
  final ThemeMode themeMode;

  final bool notifyOnMessage;

  /// One of [kMessageSounds], or [kMessageSoundOff].
  final String messageSound;

  /// One of [kMessageSoundVolumes].
  final int messageSoundVolume;

  /// The email registered on this device that has not finished the first-run guide yet.
  final String? guideEmail;

  /// 本地偏好是信任边界：只接受三档字号、四门语言和三种主题，其他值回默认。
  factory MoonSettings.fromJson(JsonMap json) {
    final Object? rawScaleValue = json['text_scale'];
    final double rawScale = rawScaleValue is num
        ? rawScaleValue.toDouble()
        : 1.0;
    final double scale = canonicalTextScale(rawScale) ?? 1.0;

    final Object? rawLanguageValue = json['language'];
    final String rawLanguage = rawLanguageValue is String
        ? rawLanguageValue
        : 'zh';
    final String language =
        kMoonLanguages.any(((String, String) item) => item.$1 == rawLanguage)
        ? rawLanguage
        : 'zh';

    final Object? rawTheme = json['theme'];
    final ThemeMode theme = switch (rawTheme) {
      'light' => ThemeMode.light,
      'dark' => ThemeMode.dark,
      _ => ThemeMode.system,
    };
    final Object? rawSound = json['message_sound'];
    final Object? rawVolume = json['message_sound_volume'];
    final int volume =
        rawVolume is num && kMessageSoundVolumes.contains(rawVolume.toInt())
        ? rawVolume.toInt()
        : 100;
    final Object? rawGuide = json['guide_email'];
    return MoonSettings(
      textScale: scale,
      languageCode: language,
      themeMode: theme,
      notifyOnMessage: json['notify'] != false,
      messageSound:
          rawSound == kMessageSoundOff || kMessageSounds.contains(rawSound)
          ? rawSound! as String
          : kMessageSounds.first,
      messageSoundVolume: volume,
      guideEmail: rawGuide is String && rawGuide.isNotEmpty ? rawGuide : null,
    );
  }

  Map<String, Object?> toJson() => <String, Object?>{
    'text_scale': textScale,
    'language': languageCode,
    'theme': switch (themeMode) {
      ThemeMode.light => 'light',
      ThemeMode.dark => 'dark',
      ThemeMode.system => 'system',
    },
    'notify': notifyOnMessage,
    'message_sound': messageSound,
    'message_sound_volume': messageSoundVolume,
    if (guideEmail != null) 'guide_email': guideEmail,
  };
}

abstract interface class SettingsStore {
  MoonSettings load();
  void save(MoonSettings settings);

  /// 头像偏好：账号 id → 默认头像 key（`avatars.dart`）。服务端还没有这一列（issue #10），
  /// 所以跟着设备走，不跟账号走。
  Map<int, String> loadAvatars();
  void saveAvatars(Map<int, String> avatars);

  /// 上次登录用的邮箱：不是敏感信息，未勾选“记住我”也保留，登录页用它预填。
  String? loadLastEmail();
  void saveLastEmail(String email);
}
