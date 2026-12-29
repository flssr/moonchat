import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/image_cache.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/home_shell.dart';
import 'package:mondchat/ui/settings_rows.dart';
import 'package:mondchat/update_channel.dart';

class _FakeImageCache implements LocalImageCache {
  _FakeImageCache(this.bytes);

  int bytes;
  bool cleared = false;
  int clearCalls = 0;
  Completer<int>? totalBytesGate;
  Object? totalBytesError;
  Object? clearError;

  @override
  Future<void> initialize() async {}

  @override
  Future<File?> getFile(ImageCacheKey key) async => null;

  @override
  Future<File?> put(
    ImageCacheKey key,
    Uint8List data, {
    int? maxEntryBytes,
  }) async => null;

  @override
  Future<void> evict(ImageCacheKey key) async {}

  @override
  Future<void> clearAll() async {
    clearCalls++;
    final Object? error = clearError;
    if (error != null) {
      throw error;
    }
    cleared = true;
    bytes = 0;
  }

  @override
  Future<int> totalBytes() {
    final Object? error = totalBytesError;
    if (error != null) {
      return Future<int>.error(error);
    }
    final Completer<int>? gate = totalBytesGate;
    if (gate != null) {
      return gate.future;
    }
    return Future<int>.value(bytes);
  }

  @override
  Future<void> flush() async {}
}

/// Fake updater driving scripted states without spawning PowerShell.
class _FakeUpdate implements AppUpdate {
  _FakeUpdate(this._latest, {UpdateState? initialState, this.onStartUpdate})
    : _state =
          initialState ??
          const UpdateState(
            stage: UpdateStage.idle,
            channel: UpdateChannel.stable,
            currentVersion: '1.1.1 (build 3)',
          );

  /// Null means already up to date.
  final String? _latest;
  final Future<void> Function(_FakeUpdate self)? onStartUpdate;
  final StreamController<UpdateState> _controller =
      StreamController<UpdateState>.broadcast();

  UpdateState _state;
  int checks = 0;
  int starts = 0;
  int cancels = 0;

  void emit(UpdateState next) {
    _state = next;
    _controller.add(next);
  }

  @override
  String? get currentVersion => '1.1.1 (build 3)';

  @override
  UpdateChannel get channel => _state.channel;

  @override
  UpdateState get state => _state;

  @override
  Stream<UpdateState> get states => _controller.stream;

  @override
  void setChannel(UpdateChannel channel) {
    emit(
      UpdateState(
        stage: UpdateStage.idle,
        channel: channel,
        currentVersion: currentVersion,
      ),
    );
  }

  @override
  Future<UpdateState> check() async {
    checks++;
    final UpdateState next = _latest == null
        ? UpdateState(
            stage: UpdateStage.upToDate,
            channel: _state.channel,
            currentVersion: currentVersion,
            latestVersion: '1.1.1',
          )
        : UpdateState(
            stage: UpdateStage.available,
            channel: _state.channel,
            currentVersion: currentVersion,
            latestVersion: _latest,
          );
    emit(next);
    return next;
  }

  @override
  Future<void> startUpdate() async {
    starts++;
    if (onStartUpdate != null) {
      await onStartUpdate!(this);
      return;
    }
    emit(
      UpdateState(
        stage: UpdateStage.readyToRestart,
        channel: _state.channel,
        currentVersion: currentVersion,
        latestVersion: _latest,
      ),
    );
  }

  @override
  void cancel() {
    cancels++;
    emit(
      UpdateState(
        stage: UpdateStage.error,
        channel: _state.channel,
        currentVersion: currentVersion,
        latestVersion: _latest,
        errorKind: UpdateErrorKind.cancelled,
        canRetry: true,
      ),
    );
  }

  @override
  Future<void> cleanupStaleArtifacts() async {}

  @override
  void dispose() {
    unawaited(_controller.close());
  }
}

AppState _state() {
  final Account account = const Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient(
          (_) async => throw StateError('no request expected'),
        ),
      ),
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = <Account>[account];
}

Future<void> _pumpShell(
  WidgetTester tester,
  AppState state, {
  required ValueChanged<double> onTextScale,
  required ValueChanged<String> onLanguage,
  ValueChanged<ThemeMode>? onThemeMode,
  Locale locale = const Locale('zh', 'CN'),
  AppUpdate? update,
}) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      locale: locale,
      supportedLocales: const <Locale>[
        Locale('zh', 'CN'),
        Locale('en'),
        Locale('ja'),
        Locale('de'),
      ],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: HomeShell(
        state: state,
        onToggleTheme: (_) {},
        brightness: Brightness.light,
        textScale: 1.0,
        themeMode: ThemeMode.system,
        onThemeModeChanged: onThemeMode ?? (_) {},
        onTextScaleChanged: onTextScale,
        onLanguageChanged: onLanguage,
        update: update,
      ),
    ),
  );
  await tester.pump();
}

void main() {
  testWidgets('设置页列出字体、语言与隐私', (WidgetTester tester) async {
    final AppState state = _state();
    addTearDown(state.dispose);
    final List<double> scales = <double>[];
    final List<String> languages = <String>[];
    final List<ThemeMode> themes = <ThemeMode>[];

    await _pumpShell(
      tester,
      state,
      onTextScale: scales.add,
      onLanguage: languages.add,
      onThemeMode: themes.add,
    );
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    expect(find.text('设置'), findsOneWidget);
    expect(find.text('字体'), findsOneWidget);
    expect(find.text('语言'), findsOneWidget);
    expect(find.text('隐私'), findsOneWidget);
    expect(find.text('黑名单管理'), findsOneWidget);
    expect(find.text('我的友情关系'), findsOneWidget);
    expect(find.text('敬请期待'), findsOneWidget);
    // 黑名单入口已接上：点开是一个列表弹窗，不再是「待接入」占位。
    expect(find.text('待接入'), findsNothing);
    await tester.tap(find.text('黑名单管理'));
    await tester.pumpAndSettle();
    expect(find.text('黑名单管理'), findsNWidgets(2));
    // 这个用例的 API 客户端拒绝一切请求：弹窗应落到错误态而不是崩掉。
    expect(find.text('连不上服务器'), findsOneWidget);
    await tester.tap(find.byTooltip('关闭').last);
    await tester.pumpAndSettle();

    await tester.tap(find.text('小'));
    await tester.pump();
    expect(scales, <double>[0.9]);

    // 主题三档都在，且「跟随系统」真的能选回来（之前只有导航栏二态切换）。
    expect(find.text('主题'), findsOneWidget);
    expect(find.text('浅色'), findsOneWidget);
    expect(find.text('深色'), findsOneWidget);
    await tester.tap(find.text('跟随系统'));
    await tester.pump();
    expect(themes, <ThemeMode>[ThemeMode.system]);

    await tester.tap(find.text('English'));
    await tester.pumpAndSettle();
    expect(languages, <String>['en']);
    expect(find.text('Settings'), findsOneWidget);
    expect(find.text('Blocklist'), findsOneWidget);
  });

  testWidgets('导航栏文案跟随 languageCode', (WidgetTester tester) async {
    final AppState state = _state();
    addTearDown(state.dispose);

    await _pumpShell(
      tester,
      state,
      onTextScale: (_) {},
      onLanguage: (_) {},
      locale: const Locale('en'),
    );

    expect(find.byTooltip('Settings'), findsOneWidget);
    expect(find.byTooltip('Messages'), findsOneWidget);
    expect(find.byTooltip('Sign out'), findsOneWidget);
  });

  testWidgets('设置里显示当前版本，检查到新版本后可以更新', (WidgetTester tester) async {
    final AppState state = _state();
    addTearDown(state.dispose);
    final _FakeUpdate update = _FakeUpdate('1.1.2');

    await _pumpShell(
      tester,
      state,
      onTextScale: (_) {},
      onLanguage: (_) {},
      update: update,
    );
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    expect(find.text('当前版本 1.1.1 (build 3)'), findsOneWidget);
    expect(find.text('立即更新'), findsNothing);

    await tester.ensureVisible(find.text('检查更新'));
    await tester.tap(find.text('检查更新'));
    await tester.pumpAndSettle();

    expect(update.checks, 1);
    expect(find.text('发现新版本 1.1.2'), findsOneWidget);

    await tester.ensureVisible(find.text('立即更新'));
    await tester.tap(find.text('立即更新'));
    await tester.pumpAndSettle();

    expect(update.starts, 1);
    expect(find.text('更新已就绪，即将重启...'), findsOneWidget);
  });

  testWidgets('更新下载展示进度并支持取消与重试', (WidgetTester tester) async {
    final AppState state = _state();
    addTearDown(state.dispose);
    final _FakeUpdate update = _FakeUpdate(
      '1.3.0',
      onStartUpdate: (_FakeUpdate self) async {
        self.emit(
          const UpdateState(
            stage: UpdateStage.downloading,
            channel: UpdateChannel.stable,
            currentVersion: '1.1.1 (build 3)',
            latestVersion: '1.3.0',
            receivedBytes: 512 * 1024,
            totalBytes: 1024 * 1024,
            canCancel: true,
          ),
        );
      },
    );
    addTearDown(update.dispose);

    await _pumpShell(
      tester,
      state,
      onTextScale: (_) {},
      onLanguage: (_) {},
      update: update,
    );
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('检查更新'));
    await tester.tap(find.text('检查更新'));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('立即更新'));
    await tester.tap(find.text('立即更新'));
    await tester.pump();

    expect(
      find.byKey(const ValueKey<String>('settings-update-progress')),
      findsOneWidget,
    );
    expect(find.textContaining('50%'), findsOneWidget);
    expect(find.text('取消'), findsOneWidget);

    await tester.tap(find.text('取消'));
    await tester.pump();
    expect(update.cancels, 1);
    expect(find.text('已取消更新下载'), findsOneWidget);
    expect(find.text('重试'), findsOneWidget);

    // Retry restarts download; SHA-256 mismatch surfaces explicit verification error.
    update.emit(
      const UpdateState(
        stage: UpdateStage.error,
        channel: UpdateChannel.stable,
        currentVersion: '1.1.1 (build 3)',
        latestVersion: '1.3.0',
        errorKind: UpdateErrorKind.hashMismatch,
        canRetry: true,
      ),
    );
    await tester.pump();
    expect(find.text('校验失败：下载文件 SHA-256 不一致，已拒绝安装并清理临时文件'), findsOneWidget);

    // Channel pill switches between stable and canary.
    await tester.ensureVisible(find.text('测试版'));
    await tester.tap(find.text('测试版'));
    await tester.pump();
    expect(update.channel, UpdateChannel.canary);
  });

  testWidgets('已是最新时只提示，不出现更新按钮', (WidgetTester tester) async {
    final AppState state = _state();
    addTearDown(state.dispose);

    await _pumpShell(
      tester,
      state,
      onTextScale: (_) {},
      onLanguage: (_) {},
      update: _FakeUpdate(null),
    );
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('检查更新'));
    await tester.tap(find.text('检查更新'));
    await tester.pumpAndSettle();

    expect(find.text('已是最新版本'), findsOneWidget);
    expect(find.text('立即更新'), findsNothing);
  });

  testWidgets('设置页展示图片缓存大小并支持一键清理', (WidgetTester tester) async {
    final _FakeImageCache fakeCache = _FakeImageCache(2 * 1024 * 1024);

    final AppState state =
        AppState(
            api: ApiClient(
              baseUrl: 'http://mock.local',
              client: MockClient(
                (_) async => throw StateError('no request expected'),
              ),
            ),
            imageCache: fakeCache,
          )
          ..loginToken = 'login-jwt'
          ..identityToken = 'login-jwt'
          ..phase = AuthPhase.ready
          ..account = const Account(
            accountId: 1,
            type: 'human',
            displayName: '阿月',
          )
          ..accounts = const <Account>[
            Account(accountId: 1, type: 'human', displayName: '阿月'),
          ];
    addTearDown(state.dispose);

    await _pumpShell(tester, state, onTextScale: (_) {}, onLanguage: (_) {});
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    expect(find.text('存储与更新'), findsOneWidget);
    expect(find.text('图片缓存'), findsOneWidget);
    expect(find.text('2.0 MB'), findsOneWidget);

    final Finder clearBtn = find.byKey(
      const ValueKey<String>('settings-clear-image-cache'),
    );
    await tester.ensureVisible(clearBtn);
    await tester.tap(clearBtn);
    await tester.pumpAndSettle();

    expect(find.text('0 B · 已清理'), findsOneWidget);
    expect(fakeCache.cleared, isTrue);
    expect(await fakeCache.totalBytes(), 0);
  });

  testWidgets('图片缓存大小加载中显示占位，完成后显示实际大小', (WidgetTester tester) async {
    final _FakeImageCache fakeCache = _FakeImageCache(0)
      ..totalBytesGate = Completer<int>();
    final AppState state =
        AppState(
            api: ApiClient(
              baseUrl: 'http://mock.local',
              client: MockClient(
                (_) async => throw StateError('no request expected'),
              ),
            ),
            imageCache: fakeCache,
          )
          ..loginToken = 'login-jwt'
          ..identityToken = 'login-jwt'
          ..phase = AuthPhase.ready
          ..account = const Account(
            accountId: 1,
            type: 'human',
            displayName: '阿月',
          )
          ..accounts = const <Account>[
            Account(accountId: 1, type: 'human', displayName: '阿月'),
          ];
    addTearDown(state.dispose);

    await _pumpShell(tester, state, onTextScale: (_) {}, onLanguage: (_) {});
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    // 首次统计完成前不能把「0 B」当成真实占用。
    expect(find.text('加载中'), findsOneWidget);
    expect(find.text('0 B'), findsNothing);

    fakeCache.totalBytesGate!.complete(1024);
    await tester.pumpAndSettle();
    expect(find.text('1.0 KB'), findsOneWidget);
  });

  testWidgets('图片缓存大小读取失败显示未知，清理失败提示并恢复按钮', (WidgetTester tester) async {
    final _FakeImageCache fakeCache = _FakeImageCache(1024)
      ..totalBytesError = StateError('io');
    final AppState state =
        AppState(
            api: ApiClient(
              baseUrl: 'http://mock.local',
              client: MockClient(
                (_) async => throw StateError('no request expected'),
              ),
            ),
            imageCache: fakeCache,
          )
          ..loginToken = 'login-jwt'
          ..identityToken = 'login-jwt'
          ..phase = AuthPhase.ready
          ..account = const Account(
            accountId: 1,
            type: 'human',
            displayName: '阿月',
          )
          ..accounts = const <Account>[
            Account(accountId: 1, type: 'human', displayName: '阿月'),
          ];
    addTearDown(state.dispose);

    await _pumpShell(tester, state, onTextScale: (_) {}, onLanguage: (_) {});
    await tester.tap(find.byTooltip('设置'));
    await tester.pumpAndSettle();

    expect(find.text('未知'), findsOneWidget);

    fakeCache
      ..totalBytesError = null
      ..clearError = StateError('clear failed');
    final Finder clearBtn = find.byKey(
      const ValueKey<String>('settings-clear-image-cache'),
    );
    await tester.ensureVisible(clearBtn);
    await tester.tap(clearBtn);
    await tester.pumpAndSettle();

    expect(find.text('操作失败，请重试'), findsOneWidget);
    expect(fakeCache.clearCalls, 1);
    final SettingsAction button = tester.widget<SettingsAction>(clearBtn);
    expect(button.onPressed, isNotNull);
  });
}
