import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/app.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/i18n/moon_strings.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/settings/settings_store.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/guide.dart';

class _SilentDispatch implements DispatchChannel {
  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {}

  @override
  void sendTyping(String peerAccountId) {}

  @override
  Future<void> disconnect() async {}
}

class _Biz {
  bool loginDown = false;

  late final MockClient client = MockClient((http.Request req) async {
    const Map<String, Object?> me = <String, Object?>{
      'account_id': 100000001,
      'display_name': '阿月',
      'type': 'human',
    };
    final (Object?, int) reply = switch (req.url.path) {
      '/api/auth/register' => (me, 201),
      '/api/auth/login' when loginDown => (
        <String, Object?>{'code': 'upstream_unavailable'},
        503,
      ),
      '/api/auth/login' => (
        <String, Object?>{
          'token': 'jwt',
          'expires_at': '2027-11-20T00:00:00Z',
          'account': me,
        },
        200,
      ),
      '/api/sessions' => (
        <String, Object?>{
          ...me,
          'login_token': 'jwt',
          'login_expires_at': '2027-11-20T00:00:00Z',
          'dispatch': <String, Object?>{
            'gateway_url': 'ws://dispatch.local/im',
            'credential': 'dispatch-jwt',
          },
          'expires_at': '2027-11-20T00:00:00Z',
        },
        200,
      ),
      '/api/accounts/mine' => (
        <String, Object?>{
          'items': <Object?>[me],
        },
        200,
      ),
      '/api/friendships' ||
      '/api/rooms' ||
      '/api/blocklist' => (<String, Object?>{'items': <Object?>[]}, 200),
      _ => (<String, Object?>{'code': 'not_found'}, 404),
    };
    return http.Response(
      jsonEncode(reply.$1),
      reply.$2,
      headers: <String, String>{
        'content-type': 'application/json; charset=utf-8',
      },
    );
  });
}

/// One device: the settings outlive every app start.
class _Device {
  final SettingsStore store = createSettingsStore();
  final _Biz biz = _Biz();

  Future<AppState> start(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1280, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(const SizedBox.shrink());
    final AppState state = AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: biz.client),
      dispatch: _SilentDispatch(),
      store: store,
    );
    addTearDown(state.dispose);
    await tester.pumpWidget(
      MediaQuery(
        data: const MediaQueryData(
          size: Size(1280, 800),
          disableAnimations: true,
        ),
        child: MondChatApp(state: state, store: store),
      ),
    );
    await tester.pump();
    return state;
  }

  Future<void> register(WidgetTester tester, String email) async {
    await tester.tap(find.text('注册'));
    await tester.pump();
    await tester.enterText(find.byType(TextField).at(0), '阿月');
    await tester.enterText(find.byType(TextField).at(1), email);
    await tester.enterText(find.byType(TextField).at(2), '123456');
    await tester.enterText(find.byType(TextField).at(3), 'password1');
    await tester.tap(find.text('注册并登录'));
    await _settle(tester);
  }

  Future<void> login(WidgetTester tester, String email) async {
    await tester.enterText(find.byType(TextField).at(0), email);
    await tester.enterText(find.byType(TextField).at(1), 'password1');
    await tester.tap(find.text('登录'));
    await _settle(tester);
  }
}

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 80; i++) {
    await tester.pump(const Duration(milliseconds: 25));
  }
}

Future<void> _leave(WidgetTester tester, AppState state) async {
  await tester.pumpWidget(const SizedBox.shrink());
  state.logout();
}

void main() {
  testWidgets('注册后首次登录出现引导，逐页切换界面，看完后不再出现', (WidgetTester tester) async {
    final _Device device = _Device();
    AppState state = await device.start(tester);
    await device.register(tester, 'New@Example.com');

    expect(find.text('欢迎来到 MondChat'), findsOneWidget);
    final List<(String, String)> pages = <(String, String)>[
      ('私聊和群聊都在这里', 'messages'),
      ('加好友和建群', 'contacts'),
      ('创建你的 AI 伙伴', 'account'),
      ('让朋友认出你', 'account'),
      ('调成你喜欢的样子', 'messages'),
      ('准备好了', 'messages'),
    ];
    for (final (String title, String view) in pages) {
      await tester.tap(find.text('下一步'));
      await _settle(tester);
      expect(find.text(title), findsOneWidget);
      expect(state.view, view);
    }
    expect(device.store.load().guideEmail, 'new@example.com');
    await tester.tap(find.text('创建 AI 伙伴'));
    await _settle(tester);
    expect(find.byType(GuideOverlay), findsNothing);
    expect(state.view, 'account');
    expect(device.store.load().guideEmail, isNull);

    await _leave(tester, state);
    state = await device.start(tester);
    await device.login(tester, 'new@example.com');
    expect(state.isReady, isTrue);
    expect(find.byType(GuideOverlay), findsNothing);
    await _leave(tester, state);
  });

  testWidgets('注册成功但登录失败，重启后首次登录仍出现引导', (WidgetTester tester) async {
    final _Device device = _Device()..biz.loginDown = true;
    AppState state = await device.start(tester);
    await device.register(tester, 'new@example.com');
    expect(state.isReady, isFalse);

    device.biz.loginDown = false;
    state = await device.start(tester);
    await device.login(tester, 'other@example.com');
    expect(state.isReady, isTrue);
    expect(find.byType(GuideOverlay), findsNothing, reason: '别的账号不触发');

    await _leave(tester, state);
    state = await device.start(tester);
    await device.login(tester, 'new@example.com');
    expect(find.byType(GuideOverlay), findsOneWidget);
    await _leave(tester, state);
  });

  testWidgets('老账号登录不打扰；设置里可以重新看，键盘可以翻页和跳过', (WidgetTester tester) async {
    final _Device device = _Device();
    final AppState state = await device.start(tester);
    await device.login(tester, 'old@example.com');
    expect(find.byType(GuideOverlay), findsNothing);

    await tester.tap(find.byTooltip('设置'));
    await _settle(tester);
    await tester.ensureVisible(find.text('重新看一遍'));
    await tester.tap(find.text('重新看一遍'));
    await _settle(tester);
    expect(find.text('欢迎来到 MondChat'), findsOneWidget);

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await _settle(tester);
    expect(find.text('加好友和建群'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await _settle(tester);
    expect(find.text('私聊和群聊都在这里'), findsOneWidget);

    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await _settle(tester);
    expect(find.byType(GuideOverlay), findsNothing);
    await _leave(tester, state);
  });

  testWidgets('最小窗口加大字号，四种语言的每一页都放得下', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(960, 600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    for (final (String code, String _) in kMoonLanguages) {
      final GuideAnchors anchors = GuideAnchors();
      bool closed = false;
      await tester.pumpWidget(
        MaterialApp(
          key: ValueKey<String>(code),
          theme: buildMoonTheme(Brightness.light),
          locale: Locale(code),
          supportedLocales: <Locale>[Locale(code)],
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          builder: (BuildContext context, Widget? child) => MediaQuery(
            data: MediaQuery.of(context)
                .copyWith(textScaler: const TextScaler.linear(1.12)),
            child: child!,
          ),
          home: Stack(
            children: <Widget>[
              for (final (int i, GlobalKey key) in <GlobalKey>[
                anchors.profile,
                anchors.messages,
                anchors.contacts,
                anchors.account,
              ].indexed)
                Positioned(
                  top: 8 + 44.0 * i,
                  child: SizedBox(key: key, width: 56, height: 44),
                ),
              Positioned(
                bottom: 100,
                child: SizedBox(key: anchors.settings, width: 56, height: 44),
              ),
              GuideOverlay(
                anchors: anchors,
                onShowView: (_) {},
                onClose: () => closed = true,
              ),
            ],
          ),
        ),
      );
      while (find.text(moonText(code, '下一步')).evaluate().isNotEmpty) {
        await tester.pump();
        final Rect button = tester.getRect(find.text(moonText(code, '下一步')));
        expect(button.bottom, lessThan(600), reason: code);
        await tester.tap(find.text(moonText(code, '下一步')));
        await tester.pump();
      }
      await tester.pump();
      await tester.tap(find.text(moonText(code, '开始使用')));
      expect(closed, isTrue, reason: code);
    }
  });
}
