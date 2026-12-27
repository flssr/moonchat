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

  StreamSubscription<UpdateState>? _updateSub;
  UpdateState? _updateState;
  int? _imageCacheBytes;
  bool _cacheSizeError = false;
  String? _cacheError;
  bool _clearingCache = false;
  bool _cacheCleared = false;

  @override
  void initState() {
    super.initState();
    final AppUpdate? update = widget.update;
    if (update != null) {
      _updateState = update.state;
      _updateSub = update.states.listen((UpdateState next) {
        if (mounted) {
          setState(() => _updateState = next);
        }
      });
    }
    if (widget.onLoadImageCacheSize != null) {
      unawaited(_refreshImageCacheSize());
    }
  }

  @override
  void dispose() {
    unawaited(_updateSub?.cancel());
    super.dispose();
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

  Future<void> _checkUpdate() async {
    final AppUpdate update = widget.update!;
    await update.check();
  }

  Future<void> _startUpdate() async {
    final AppUpdate update = widget.update!;
    await update.startUpdate();
  }

  void _cancelUpdate() {
    widget.update?.cancel();
  }

  void _setUpdateChannel(UpdateChannel channel) {
    final AppUpdate? update = widget.update;
    if (update == null) {
      return;
    }
    update.setChannel(channel);
    setState(() => _updateState = update.state);
  }

  String? _formatUpdateStatus(UpdateState state) {
    return switch (state.stage) {
      UpdateStage.idle => null,
      UpdateStage.checking => _t('正在检查更新...'),
      UpdateStage.upToDate => _t('已是最新版本'),
      UpdateStage.available => _t(
        '发现新版本 {version}',
      ).replaceAll('{version}', state.latestVersion ?? ''),
      UpdateStage.downloading => _formatDownloadProgress(state),
      UpdateStage.verifying => _t('正在校验安装包完整性...'),
      UpdateStage.installing => _t('正在安装更新，即将自动重启...'),
      UpdateStage.readyToRestart => _t('更新已就绪，即将重启...'),
      UpdateStage.error => _formatUpdateError(state),
    };
  }

  String _formatDownloadProgress(UpdateState state) {
    final String version = state.latestVersion ?? '';
    final String received = formatByteSize(state.receivedBytes);
    final int? total = state.totalBytes;
    if (total != null && total > 0) {
      final int percent = ((state.receivedBytes * 100) / total)
          .clamp(0, 100)
          .round();
      return _t('正在下载 {version} · {percent}% ({received} / {total})')
          .replaceAll('{version}', version)
          .replaceAll('{percent}', '$percent')
          .replaceAll('{received}', received)
          .replaceAll('{total}', formatByteSize(total));
    }
    return _t('正在下载 {version} · {received}')
        .replaceAll('{version}', version)
        .replaceAll('{received}', received);
  }

  String _formatUpdateError(UpdateState state) {
    return switch (state.errorKind) {
      UpdateErrorKind.network => _t('更新失败：网络异常或超时'),
      UpdateErrorKind.httpStatus => _t('更新失败：服务器返回异常'),
      UpdateErrorKind.invalidManifest => _t('更新失败：更新清单无效或缺少校验信息'),
      UpdateErrorKind.insecureUrl => _t('更新失败：仅允许通过 HTTPS 下载更新'),
      UpdateErrorKind.hashMismatch => _t('校验失败：下载文件 SHA-256 不一致，已拒绝安装并清理临时文件'),
      UpdateErrorKind.sizeMismatch => _t('校验失败：下载文件大小异常，已取消安装'),
      UpdateErrorKind.cancelled => _t('已取消更新下载'),
      UpdateErrorKind.diskError => _t('更新失败：本地目录无法写入'),
      UpdateErrorKind.applyFailed => _t('安装更新失败，已回退保持当前版本可用'),
      UpdateErrorKind.unavailable => _t('当前环境不支持自动更新'),
      null => _t('暂时无法检查更新'),
    };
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
              if (widget.update != null) ..._buildUpdateSection(p),
            ],
          ),
        ),
      ),
    );
  }

  List<Widget> _buildUpdateSection(MoonPalette p) {
    final AppUpdate update = widget.update!;
    final UpdateState state = _updateState ?? update.state;
    final String? statusText = _formatUpdateStatus(state);
    final bool showProgress =
        state.stage == UpdateStage.downloading ||
        state.stage == UpdateStage.verifying ||
        state.stage == UpdateStage.installing;
    final bool isError = state.stage == UpdateStage.error;

    return <Widget>[
      const SizedBox(height: 22),
      Text(_t('版本'), style: _labelStyle(p)),
      const SizedBox(height: 6),
      Row(
        children: <Widget>[
          Expanded(
            child: Text(
              '${_t('当前版本')} ${update.currentVersion ?? _t('未知')}',
              style: TextStyle(fontSize: 13, color: p.ink),
            ),
          ),
          TextButton(
            key: const ValueKey<String>('settings-check-update'),
            onPressed: state.isBusy || state.stage == UpdateStage.readyToRestart
                ? null
                : _checkUpdate,
            style: TextButton.styleFrom(
              foregroundColor: p.accent,
              visualDensity: VisualDensity.compact,
            ),
            child: Text(_t('检查更新')),
          ),
        ],
      ),
      const SizedBox(height: 6),
      Row(
        children: <Widget>[
          Text(_t('更新通道'), style: TextStyle(fontSize: 12, color: p.ink3)),
          const SizedBox(width: 10),
          MoonChoicePill(
            label: _t('正式版'),
            selected: state.channel == UpdateChannel.stable,
            onTap: () => _setUpdateChannel(UpdateChannel.stable),
          ),
          const SizedBox(width: 8),
          MoonChoicePill(
            label: _t('测试版'),
            selected: state.channel == UpdateChannel.canary,
            onTap: () => _setUpdateChannel(UpdateChannel.canary),
          ),
        ],
      ),
      if (statusText != null) ...<Widget>[
        const SizedBox(height: 8),
        Text(
          statusText,
          key: const ValueKey<String>('settings-update-status'),
          style: TextStyle(fontSize: 12, color: isError ? p.accent : p.ink3),
        ),
      ],
      if (showProgress) ...<Widget>[
        const SizedBox(height: 6),
        LinearProgressIndicator(
          key: const ValueKey<String>('settings-update-progress'),
          value: state.stage == UpdateStage.downloading ? state.progress : null,
          color: p.accent,
          backgroundColor: p.line,
          minHeight: 4,
        ),
      ],
      if (state.stage == UpdateStage.available ||
          state.canCancel ||
          (isError && state.canRetry)) ...<Widget>[
        const SizedBox(height: 4),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: <Widget>[
            if (state.canCancel)
              TextButton(
                key: const ValueKey<String>('settings-cancel-update'),
                onPressed: _cancelUpdate,
                style: TextButton.styleFrom(
                  foregroundColor: p.ink3,
                  visualDensity: VisualDensity.compact,
                ),
                child: Text(_t('取消')),
              ),
            if (state.stage == UpdateStage.available)
              TextButton(
                key: const ValueKey<String>('settings-apply-update'),
                onPressed: _startUpdate,
                style: TextButton.styleFrom(
                  foregroundColor: p.accent,
                  visualDensity: VisualDensity.compact,
                ),
                child: Text(_t('立即更新')),
              ),
            if (isError && state.canRetry)
              TextButton(
                key: const ValueKey<String>('settings-retry-update'),
                onPressed: state.latestVersion != null
                    ? _startUpdate
                    : _checkUpdate,
                style: TextButton.styleFrom(
                  foregroundColor: p.accent,
                  visualDensity: VisualDensity.compact,
                ),
                child: Text(_t('重试')),
              ),
          ],
        ),
      ],
    ];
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
