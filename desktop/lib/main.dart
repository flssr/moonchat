import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:local_notifier/local_notifier.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/app.dart';
import 'package:mondchat/image_cache.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:window_manager/window_manager.dart';

import 'notifier.dart';
import 'shell.dart';
import 'storage.dart';
import 'updater.dart';

/// Desktop builds have no same-origin server, so the API base must be absolute.
/// Release CI injects the production endpoint at compile time; local builds
/// default to loopback.
const String _apiBase = String.fromEnvironment(
  'MONDCHAT_API_BASE',
  defaultValue: 'http://127.0.0.1:8080',
);

/// 无边框窗口里的自定义标题栏：在 MaterialApp 的 builder 内插入，
/// 这样标题栏能用应用自己的主题色；下面的内容铺满剩余区域。
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await windowManager.ensureInitialized();
  try {
    await localNotifier.setup(appName: 'MondChat');
  } catch (_) {
    // 通知初始化失败不能挡住启动。
  }
  const WindowOptions options = WindowOptions(
    size: Size(1280, 800),
    minimumSize: Size(960, 640),
    center: true,
    backgroundColor: Colors.transparent,
    // 去掉系统标题栏，窗口控件由 DesktopTitleBar 画；窗口仍然可缩放。
    titleBarStyle: TitleBarStyle.hidden,
  );
  unawaited(
    windowManager.waitUntilReadyToShow(options, () async {
      await windowManager.show();
      await windowManager.focus();
    }),
  );

  final DesktopSettingsStore settings = DesktopSettingsStore();
  final DiskImageCache imageCache = DiskImageCache(
    legacyCleanupDirs: legacyImageCacheDirs(),
    // 标准缓存目录不可写时（受限令牌、便携启动）跟设置放同一个目录，
    // 否则缓存静默失效，登录页头像和表情每次启动都要重新下载。
    fallbackRootDir: () async {
      final Directory? root = settings.dataDir;
      return root == null
          ? null
          : Directory('${root.path}${Platform.pathSeparator}image_cache');
    },
  );
  // 启动异步完成磁盘对账、损坏清理与 LRU 裁剪，不阻塞首帧渲染。
  unawaited(imageCache.initialize());
  // AppState 的生命周期就是进程本身，桌面入口自己持有，不交给 MondChatApp 释放。
  final AppState state = AppState(
    api: ApiClient(baseUrl: _apiBase),
    store: settings,
    session: DesktopSessionStore(),
    cache: DesktopMessageCacheStore(),
    stickerCache: DesktopStickerCacheStore(),
    imageCache: imageCache,
    notifier: DesktopNotifier(),
  );
  final DesktopUpdate updater = DesktopUpdate(
    onRequestExit: () async {
      await Future<void>.delayed(const Duration(milliseconds: 120));
      try {
        await windowManager.destroy();
      } catch (_) {
        // Exit immediately even if the window handle is already torn down.
      }
      exit(0);
    },
  );
  unawaited(updater.cleanupStaleArtifacts());
  runApp(
    MondChatApp(
      state: state,
      store: settings,
      chrome: (BuildContext context, Widget child) =>
          DesktopShell(state: state, child: child),
      edgeToEdge: true,
      update: updater,
    ),
  );
}
