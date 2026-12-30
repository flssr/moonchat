import 'dart:async';

import 'package:flutter/material.dart';

import '../image_cache.dart';
import '../theme.dart';
import '../update_channel.dart';
import 'settings_rows.dart';

/// The version of the app, looking for a newer one, and its channel.
class SettingsUpdate extends StatefulWidget {
  const SettingsUpdate({super.key, required this.update, required this.t});

  final AppUpdate update;
  final String Function(String zh) t;

  @override
  State<SettingsUpdate> createState() => _SettingsUpdateState();
}

class _SettingsUpdateState extends State<SettingsUpdate> {
  late UpdateState _state = widget.update.state;
  late final StreamSubscription<UpdateState> _changes;

  @override
  void initState() {
    super.initState();
    _changes = widget.update.states.listen((UpdateState next) {
      if (mounted) {
        setState(() => _state = next);
      }
    });
  }

  @override
  void dispose() {
    unawaited(_changes.cancel());
    super.dispose();
  }

  String _t(String zh) => widget.t(zh);

  void _setChannel(UpdateChannel channel) {
    widget.update.setChannel(channel);
    setState(() => _state = widget.update.state);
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
    final AppUpdate update = widget.update;
    final UpdateState state = _state;
    final bool isError = state.stage == UpdateStage.error;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: <Widget>[
        SettingsRow(
          label: '${_t('当前版本')} ${update.currentVersion ?? _t('未知')}',
          control: SettingsAction(
            key: const ValueKey<String>('settings-check-update'),
            label: _t('检查更新'),
            onPressed: state.isBusy || state.stage == UpdateStage.readyToRestart
                ? null
                : () => unawaited(update.check()),
          ),
        ),
        ..._progress(p, state, isError),
        Divider(color: p.line, height: 1),
        SettingsRow(
          label: _t('更新通道'),
          control: SettingsChoice<UpdateChannel>(
            options: <(UpdateChannel, String)>[
              (UpdateChannel.stable, _t('正式版')),
              (UpdateChannel.canary, _t('测试版')),
            ],
            selected: (UpdateChannel channel) => channel == state.channel,
            onChanged: _setChannel,
          ),
        ),
      ],
    );
  }

  List<Widget> _progress(MoonPalette p, UpdateState state, bool isError) {
    final String? status = _formatUpdateStatus(state);
    final bool working =
        state.stage == UpdateStage.downloading ||
        state.stage == UpdateStage.verifying ||
        state.stage == UpdateStage.installing;
    final List<Widget> actions = <Widget>[
      if (state.canCancel)
        SettingsAction(
          key: const ValueKey<String>('settings-cancel-update'),
          label: _t('取消'),
          quiet: true,
          onPressed: widget.update.cancel,
        ),
      if (state.stage == UpdateStage.available)
        SettingsAction(
          key: const ValueKey<String>('settings-apply-update'),
          label: _t('立即更新'),
          onPressed: () => unawaited(widget.update.startUpdate()),
        ),
      if (isError && state.canRetry)
        SettingsAction(
          key: const ValueKey<String>('settings-retry-update'),
          label: _t('重试'),
          onPressed: () => unawaited(
            state.latestVersion != null
                ? widget.update.startUpdate()
                : widget.update.check(),
          ),
        ),
    ];
    return <Widget>[
      if (status != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 8),
          child: Text(
            status,
            key: const ValueKey<String>('settings-update-status'),
            style: TextStyle(fontSize: 12, color: isError ? p.accent : p.ink3),
          ),
        ),
      if (working)
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
          child: LinearProgressIndicator(
            key: const ValueKey<String>('settings-update-progress'),
            value: state.stage == UpdateStage.downloading
                ? state.progress
                : null,
            color: p.accent,
            backgroundColor: p.line,
            minHeight: 4,
          ),
        ),
      if (actions.isNotEmpty)
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 0, 14, 8),
          child: Wrap(alignment: WrapAlignment.end, children: actions),
        ),
    ];
  }
}
