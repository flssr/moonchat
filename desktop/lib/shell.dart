import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:window_manager/window_manager.dart';

import 'title_bar.dart';

/// Closing always quits: an earlier hide-to-tray path could leave Windows 11
/// users with no visible window or icon to restore from.
class DesktopShell extends StatefulWidget {
  const DesktopShell({super.key, required this.state, required this.child});

  final AppState state;
  final Widget child;

  @override
  State<DesktopShell> createState() => _DesktopShellState();
}

class _DesktopShellState extends State<DesktopShell> with WindowListener {
  bool _quitting = false;

  @override
  void initState() {
    super.initState();
    windowManager.addListener(this);
    windowManager.setPreventClose(true);
    widget.state.setWindowFocused(true);
  }

  @override
  void dispose() {
    windowManager.removeListener(this);
    super.dispose();
  }

  Future<void> _quit() async {
    _quitting = true;
    // 先同步把会话缓存落盘，再硬退出：窗口 manager 的关闭链路在 Windows 上要等
    // 插件回调，用户体感是“点了没反应”，直接 exit 比逐层 close 快。
    widget.state.flushCache();
    try {
      await windowManager.setPreventClose(false);
    } catch (_) {
      // 已经关了也无所谓。
    }
    unawaited(windowManager.destroy());
    exit(0);
  }

  @override
  void onWindowClose() {
    if (!_quitting) {
      // 不走确认框：关闭就是退出，先落盘缓存再快速退。
      unawaited(_quit());
    }
  }

  @override
  void onWindowFocus() => widget.state.setWindowFocused(true);

  @override
  void onWindowBlur() => widget.state.setWindowFocused(false);

  @override
  Widget build(BuildContext context) {
    return Column(
      children: <Widget>[
        DesktopTitleBar(onClose: _quit),
        Expanded(child: widget.child),
      ],
    );
  }
}
