import 'dart:async';

import 'package:flutter/material.dart';

import '../i18n/moon_strings.dart';
import '../image_cache.dart';
import '../settings/settings.dart';
import '../theme.dart';
import '../update_channel.dart';
import 'widgets.dart';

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
  Future<void> Function()? onOpenBlocklist,
  Future<void> Function()? onDeleteAccount,
  Future<int> Function()? onLoadImageCacheSize,
  Future<void> Function()? onClearImageCache,
  AppUpdate? update,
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
      onOpenBlocklist: onOpenBlocklist,
      onDeleteAccount: onDeleteAccount,
      onLoadImageCacheSize: onLoadImageCacheSize,
      onClearImageCache: onClearImageCache,
      update: update,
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
    this.onOpenBlocklist,
    this.onDeleteAccount,
    this.onLoadImageCacheSize,
    this.onClearImageCache,
    this.update,
  });

  final double textScale;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final ValueChanged<double> onTextScaleChanged;
  final ValueChanged<String> onLanguageChanged;
  final bool notifyOnMessage;
  final ValueChanged<bool>? onNotifyChanged;
  final Future<void> Function()? onOpenBlocklist;
  final Future<void> Function()? onDeleteAccount;
  final Future<int> Function()? onLoadImageCacheSize;
  final Future<void> Function()? onClearImageCache;

  /// 桌面端才有；Web 传 null，设置里不出现版本这一块。
  final AppUpdate? update;

  @override
  State<_SettingsDialog> createState() => _SettingsDialogState();
}

class _SettingsDialogState extends State<_SettingsDialog> {
  late double _textScale = widget.textScale;
  late bool _notify = widget.notifyOnMessage;
  late ThemeMode _themeMode = widget.themeMode;
  String? _language;

  bool _checking = false;
  bool _applying = false;
  String? _updateText;
  bool _updateReady = false;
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

  static const List<(double, String)> _sizes = kTextScaleOptions;

  static const List<(String, String)> _languages = kMoonLanguages;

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

  void _setNotify(bool value) {
    setState(() => _notify = value);
    widget.onNotifyChanged?.call(value);
  }

  /// 检查结果由桌面壳给出，文案在这里拼，保证四种语言都有译文。
  Future<void> _checkUpdate() async {
    final AppUpdate update = widget.update!;
    setState(() {
      _checking = true;
      _updateText = null;
      _updateReady = false;
    });
    final (UpdateKind kind, String? latest) = await update.check();
    if (!mounted) {
      return;
    }
    setState(() {
      _checking = false;
      _updateReady = kind == UpdateKind.available;
      _updateText = switch (kind) {
        UpdateKind.upToDate => _t('已是最新版本'),
        UpdateKind.available => _t(
          '发现新版本 {version}',
        ).replaceAll('{version}', latest ?? ''),
        UpdateKind.unavailable => _t('暂时无法检查更新'),
      };
    });
  }

  /// 点「立即更新」后由更新脚本接手：它会等本进程退出再覆盖文件并重启，
  /// 所以这里只负责拉起脚本，不弹二次确认。
  Future<void> _applyUpdate() async {
    setState(() {
      _applying = true;
      _updateText = _t('正在更新，客户端会重启');
    });
    try {
      await widget.update!.apply();
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() {
        _applying = false;
        _updateReady = false;
        _updateText = _t('更新没有启动，请重试');
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final double maxHeight = MediaQuery.sizeOf(context).height * 0.86;
    return Dialog(
      backgroundColor: p.surface,
      insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: p.line),
      ),
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: 440, maxHeight: maxHeight),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 16, 24, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Row(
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
              const SizedBox(height: 8),
              Text(_t('字体'), style: _labelStyle(p)),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: <Widget>[
                  for (final (double value, String label) in _sizes)
                    MoonChoicePill(
                      label: _t(label),
                      selected: (_textScale - value).abs() < kTextScaleEpsilon,
                      onTap: () => _setTextScale(value),
                    ),
                ],
              ),
              const SizedBox(height: 22),
              Text(_t('语言'), style: _labelStyle(p)),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: <Widget>[
                  for (final (String code, String label) in _languages)
                    MoonChoicePill(
                      label: label,
                      selected: _language == code,
                      onTap: () => _setLanguage(code),
                    ),
                ],
              ),
              const SizedBox(height: 22),
              Text(_t('主题'), style: _labelStyle(p)),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: <Widget>[
                  for (final (ThemeMode mode, String label)
                      in <(ThemeMode, String)>[
                        (ThemeMode.light, '浅色'),
                        (ThemeMode.dark, '深色'),
                        (ThemeMode.system, '跟随系统'),
                      ])
                    MoonChoicePill(
                      label: _t(label),
                      selected: _themeMode == mode,
                      onTap: () => _setThemeMode(mode),
                    ),
                ],
              ),
              const SizedBox(height: 22),
              Text(_t('消息通知'), style: _labelStyle(p)),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: <Widget>[
                  MoonChoicePill(
                    label: _t('收到消息并且提示'),
                    selected: _notify,
                    onTap: () => _setNotify(true),
                  ),
                  MoonChoicePill(
                    label: _t('收到消息不提示'),
                    selected: !_notify,
                    onTap: () => _setNotify(false),
                  ),
                ],
              ),
              const SizedBox(height: 22),
              Text(_t('隐私'), style: _labelStyle(p)),
              const SizedBox(height: 4),
              _PrivacyRow(
                label: _t('黑名单管理'),
                onTap: widget.onOpenBlocklist,
                trailing: Icon(Icons.chevron_right, size: 16, color: p.ink3),
              ),
              Divider(color: p.line, height: 1),
              _PrivacyRow(
                label: _t('我的友情关系'),
                trailing: MoonTag(text: _t('敬请期待')),
              ),
              if (widget.onClearImageCache != null) ...<Widget>[
                const SizedBox(height: 12),
                Text(_t('存储'), style: _labelStyle(p)),
                const SizedBox(height: 4),
                _PrivacyRow(
                  label: _t('图片缓存'),
                  trailing: Row(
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
                      TextButton(
                        key: const ValueKey<String>(
                          'settings-clear-image-cache',
                        ),
                        onPressed: _clearingCache ? null : _clearImageCache,
                        style: TextButton.styleFrom(
                          foregroundColor: p.accent,
                          visualDensity: VisualDensity.compact,
                        ),
                        child: Text(_t('清理')),
                      ),
                    ],
                  ),
                ),
                if (_cacheError != null)
                  Text(
                    _cacheError!,
                    style: TextStyle(fontSize: 12, color: p.accent),
                  ),
              ],
              if (widget.onDeleteAccount != null) ...<Widget>[
                const SizedBox(height: 12),
                Text(_t('账号'), style: _labelStyle(p)),
                const SizedBox(height: 4),
                _PrivacyRow(
                  label: _t('注销账号'),
                  danger: true,
                  onTap: widget.onDeleteAccount,
                  trailing: Icon(Icons.chevron_right, size: 16, color: p.ink3),
                ),
              ],
              if (widget.update != null) ...<Widget>[
                const SizedBox(height: 22),
                Text(_t('版本'), style: _labelStyle(p)),
                const SizedBox(height: 4),
                Row(
                  children: <Widget>[
                    Expanded(
                      child: Text(
                        '${_t('当前版本')} ${widget.update!.currentVersion ?? _t('未知')}',
                        style: TextStyle(fontSize: 13, color: p.ink),
                      ),
                    ),
                    TextButton(
                      onPressed: _checking || _applying ? null : _checkUpdate,
                      style: TextButton.styleFrom(
                        foregroundColor: p.accent,
                        visualDensity: VisualDensity.compact,
                      ),
                      child: Text(_t('检查更新')),
                    ),
                  ],
                ),
                if (_updateText != null)
                  Text(
                    _updateText!,
                    style: TextStyle(fontSize: 12, color: p.ink3),
                  ),
                if (_updateReady)
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed: _applying ? null : _applyUpdate,
                      style: TextButton.styleFrom(foregroundColor: p.accent),
                      child: Text(_t('立即更新')),
                    ),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  TextStyle _labelStyle(MoonPalette p) => TextStyle(
    fontSize: 10,
    letterSpacing: 1.1,
    color: p.ink3,
    fontFamilyFallback: kMonoFallback,
  );
}

class _PrivacyRow extends StatelessWidget {
  const _PrivacyRow({
    required this.label,
    required this.trailing,
    this.onTap,
    this.danger = false,
  });

  final String label;
  final Widget trailing;
  final VoidCallback? onTap;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return InkWell(
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          children: <Widget>[
            Expanded(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 13,
                  color: danger ? p.accent : p.ink,
                ),
              ),
            ),
            trailing,
          ],
        ),
      ),
    );
  }
}
