import 'dart:async';

import 'package:flutter/material.dart';

import '../call_sounds.dart';
import '../i18n/moon_strings.dart';
import '../image_cache.dart';
import '../settings/settings.dart';
import '../sound_preview.dart';
import '../theme.dart';
import '../update_channel.dart';
import 'settings_rows.dart';
import 'settings_update.dart';
import 'sound_settings.dart';

/// 设置：字体、界面语言、隐私入口。字体与语言立即生效。
Future<void> showSettingsDialog(
  BuildContext context, {
  required double textScale,
  required ThemeMode themeMode,
  required ValueChanged<ThemeMode> onThemeModeChanged,
  required ValueChanged<double> onTextScaleChanged,
  required ValueChanged<String> onLanguageChanged,
  bool notifyOnMessage = true,
  ValueChanged<bool>? onNotifyChanged,
  String messageSound = 'bounce',
  ValueChanged<String>? onMessageSoundChanged,
  int messageSoundVolume = 100,
  ValueChanged<int>? onMessageSoundVolumeChanged,
  CallSoundsFile? callSounds,
  WavePlayer? playSound,
  Future<void> Function()? onOpenBlocklist,
  Future<void> Function()? onDeleteAccount,
  Future<int> Function()? onLoadImageCacheSize,
  Future<void> Function()? onClearImageCache,
  AppUpdate? update,
  VoidCallback? onShowGuide,
}) async {
  await showDialog<void>(
    context: context,
    builder: (BuildContext context) => _SettingsDialog(
      textScale: textScale,
      themeMode: themeMode,
      onThemeModeChanged: onThemeModeChanged,
      onTextScaleChanged: onTextScaleChanged,
      onLanguageChanged: onLanguageChanged,
      notifyOnMessage: notifyOnMessage,
      onNotifyChanged: onNotifyChanged,
      messageSound: messageSound,
      onMessageSoundChanged: onMessageSoundChanged,
      messageSoundVolume: messageSoundVolume,
      onMessageSoundVolumeChanged: onMessageSoundVolumeChanged,
      callSounds: callSounds,
      playSound: playSound,
      onOpenBlocklist: onOpenBlocklist,
      onDeleteAccount: onDeleteAccount,
      onLoadImageCacheSize: onLoadImageCacheSize,
      onClearImageCache: onClearImageCache,
      update: update,
      onShowGuide: onShowGuide,
    ),
  );
}

class _SettingsDialog extends StatefulWidget {
  const _SettingsDialog({
    required this.textScale,
    required this.themeMode,
    required this.onThemeModeChanged,
    required this.onTextScaleChanged,
    required this.onLanguageChanged,
    required this.notifyOnMessage,
    required this.onNotifyChanged,
    required this.messageSound,
    this.onMessageSoundChanged,
    this.messageSoundVolume = 100,
    this.onMessageSoundVolumeChanged,
    this.callSounds,
    this.playSound,
    this.onOpenBlocklist,
    this.onDeleteAccount,
    this.onLoadImageCacheSize,
    this.onClearImageCache,
    this.update,
    this.onShowGuide,
  });

  final double textScale;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final ValueChanged<double> onTextScaleChanged;
  final ValueChanged<String> onLanguageChanged;
  final bool notifyOnMessage;
  final ValueChanged<bool>? onNotifyChanged;
  final String messageSound;
  final ValueChanged<String>? onMessageSoundChanged;
  final int messageSoundVolume;
  final ValueChanged<int>? onMessageSoundVolumeChanged;
  final CallSoundsFile? callSounds;

  /// Only for tests.
  final WavePlayer? playSound;
  final Future<void> Function()? onOpenBlocklist;
  final Future<void> Function()? onDeleteAccount;
  final Future<int> Function()? onLoadImageCacheSize;
  final Future<void> Function()? onClearImageCache;

  /// 桌面端才有；Web 传 null，设置里不出现版本这一块。
  final AppUpdate? update;

  /// Runs after the dialog has closed, because the guide points at the page below it.
  final VoidCallback? onShowGuide;

  @override
  State<_SettingsDialog> createState() => _SettingsDialogState();
}

class _SettingsDialogState extends State<_SettingsDialog> {
  late double _textScale = widget.textScale;
  late ThemeMode _themeMode = widget.themeMode;
  String? _language;

  int? _imageCacheBytes;
  bool _cacheSizeError = false;
  String? _cacheError;
  bool _clearingCache = false;
  bool _cacheCleared = false;

  @override
  void initState() {
    super.initState();
    if (widget.onLoadImageCacheSize != null) {
      unawaited(_refreshImageCacheSize());
    }
  }

  Future<void> _refreshImageCacheSize() async {
    try {
      final int bytes = await widget.onLoadImageCacheSize!();
      if (mounted) {
        setState(() {
          _imageCacheBytes = bytes;
          _cacheSizeError = false;
          // 清理后又有新图片落盘时，恢复显示真实大小而不是一直停在「已清理」。
          if (bytes > 0) {
            _cacheCleared = false;
          }
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() => _cacheSizeError = true);
      }
    }
  }

  Future<void> _clearImageCache() async {
    if (widget.onClearImageCache == null || _clearingCache) {
      return;
    }
    setState(() {
      _clearingCache = true;
      _cacheCleared = false;
      _cacheError = null;
    });
    try {
      await widget.onClearImageCache!();
      final int bytes = widget.onLoadImageCacheSize != null
          ? await widget.onLoadImageCacheSize!()
          : 0;
      if (mounted) {
        setState(() {
          _imageCacheBytes = bytes;
          _cacheSizeError = false;
          _clearingCache = false;
          _cacheCleared = true;
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _clearingCache = false;
          _cacheCleared = false;
          _cacheError = _t('操作失败，请重试');
        });
      }
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // 只在第一次拿当前语言；之后的重建不覆盖用户刚点的选项。
    _language ??= Localizations.localeOf(context).languageCode;
  }

  String _t(String zh) => moonText(_language!, zh);

  void _setTextScale(double value) {
    setState(() => _textScale = value);
    widget.onTextScaleChanged(value);
  }

  void _setLanguage(String value) {
    setState(() => _language = value);
    widget.onLanguageChanged(value);
  }

  void _setThemeMode(ThemeMode mode) {
    setState(() => _themeMode = mode);
    widget.onThemeModeChanged(mode);
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final double maxHeight = MediaQuery.sizeOf(context).height * 0.86;
    return Dialog(
      backgroundColor: p.surface,
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: p.line),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: 560, maxHeight: maxHeight),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(22, 14, 14, 10),
              child: Row(
                children: <Widget>[
                  Text(
                    _t('设置'),
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w600,
                      color: p.ink,
                    ),
                  ),
                  const Spacer(),
                  IconButton(
                    tooltip: _t('关闭'),
                    visualDensity: VisualDensity.compact,
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(Icons.close, size: 16, color: p.ink3),
                  ),
                ],
              ),
            ),
            Divider(color: p.line, height: 1),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(20, 18, 20, 4),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: _groups(p),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _groups(MoonPalette p) => <Widget>[
    SettingsGroup(
      title: _t('外观'),
      children: <Widget>[
        SettingsRow(
          label: _t('主题'),
          control: SettingsChoice<ThemeMode>(
            options: <(ThemeMode, String)>[
              (ThemeMode.light, _t('浅色')),
              (ThemeMode.dark, _t('深色')),
              (ThemeMode.system, _t('跟随系统')),
            ],
            selected: (ThemeMode mode) => mode == _themeMode,
            onChanged: _setThemeMode,
          ),
        ),
        SettingsRow(
          label: _t('字体'),
          control: SettingsChoice<double>(
            name: _t('字体'),
            options: <(double, String)>[
              for (final (double value, String label) in kTextScaleOptions)
                (value, _t(label)),
            ],
            selected: (double value) =>
                (_textScale - value).abs() < kTextScaleEpsilon,
            onChanged: _setTextScale,
          ),
        ),
        SettingsRow(
          label: _t('语言'),
          control: SettingsChoice<String>(
            options: kMoonLanguages,
            selected: (String code) => code == _language,
            onChanged: _setLanguage,
          ),
        ),
      ],
    ),
    SoundSettings(
      t: _t,
      notify: widget.notifyOnMessage,
      onNotify: (bool value) => widget.onNotifyChanged?.call(value),
      messageSound: widget.messageSound,
      onMessageSound: widget.onMessageSoundChanged,
      messageSoundVolume: widget.messageSoundVolume,
      onMessageSoundVolume: widget.onMessageSoundVolumeChanged,
      callSounds: widget.callSounds,
      play: widget.playSound,
    ),
    SettingsGroup(
      title: _t('隐私'),
      children: <Widget>[
        SettingsRow(
          label: _t('黑名单管理'),
          onTap: widget.onOpenBlocklist,
          small: true,
          control: Icon(Icons.chevron_right, size: 16, color: p.ink3),
        ),
      ],
    ),
    if (widget.onClearImageCache != null || widget.update != null)
      SettingsGroup(
        title: _t('存储与更新'),
        children: <Widget>[
          if (widget.onClearImageCache != null) _imageCache(p),
          if (widget.update != null)
            SettingsUpdate(update: widget.update!, t: _t),
        ],
      ),
    if (widget.onShowGuide != null)
      SettingsGroup(
        title: _t('新手引导'),
        children: <Widget>[
          SettingsRow(
            label: _t('重新看一遍'),
            onTap: () {
              Navigator.of(context).pop();
              widget.onShowGuide!();
            },
            small: true,
            control: Icon(Icons.chevron_right, size: 16, color: p.ink3),
          ),
        ],
      ),
    if (widget.onDeleteAccount != null)
      SettingsGroup(
        title: _t('账号'),
        children: <Widget>[
          SettingsRow(
            label: _t('注销账号'),
            danger: true,
            onTap: widget.onDeleteAccount,
            small: true,
            control: Icon(Icons.chevron_right, size: 16, color: p.ink3),
          ),
        ],
      ),
  ];

  Widget _imageCache(MoonPalette p) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: <Widget>[
      SettingsRow(
        label: _t('图片缓存'),
        control: Row(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Text(
              _imageCacheBytes == null
                  ? _t(_cacheSizeError ? '未知' : '加载中')
                  : _cacheCleared
                  ? '${formatByteSize(_imageCacheBytes!)} · ${_t('已清理')}'
                  : formatByteSize(_imageCacheBytes!),
              style: TextStyle(fontSize: 12, color: p.ink3),
            ),
            const SizedBox(width: 8),
            SettingsAction(
              key: const ValueKey<String>('settings-clear-image-cache'),
              label: _t('清理'),
              onPressed: _clearingCache ? null : _clearImageCache,
            ),
          ],
        ),
      ),
      if (_cacheError != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
          child: Text(
            _cacheError!,
            style: TextStyle(fontSize: 12, color: p.accent),
          ),
        ),
    ],
  );
}
