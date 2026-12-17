import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/profile_panel.dart';

class _MemoryStore implements SettingsStore {
  MoonSettings settings = MoonSettings.defaults;
  Map<int, String> avatars = <int, String>{};
  String? lastEmail;

  @override
  MoonSettings load() => settings;

  @override
  void save(MoonSettings next) => settings = next;

  @override
  Map<int, String> loadAvatars() => avatars;

  @override
  void saveAvatars(Map<int, String> next) => avatars = next;

  @override
  String? loadLastEmail() => lastEmail;

  @override
  void saveLastEmail(String email) => lastEmail = email;
}

http.Response _json(int status, Object body) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

AppState _state(MockClient client) => AppState(
  api: ApiClient(baseUrl: 'http://mock.local', client: client),
  store: _MemoryStore(),
)..loginToken = 'jwt';

/// 账号已注销：资料 404、删好友也没有有效关系。
MockClient _staleAccountClient(
  List<String> requests, {
  int profileStatus = 404,
}) {
  return MockClient((http.Request req) async {
    requests.add('${req.method} ${req.url.path}');
    final String path = req.url.path;
    if (req.method == 'GET' && path == '/api/accounts/7') {
      return profileStatus == 404
          ? _json(404, <String, Object>{
              'code': 'not_found',
              'message': '账号不存在',
            })
          : _json(500, <String, Object>{
              'code': 'internal_error',
              'message': 'boom',
            });
    }
    if (req.method == 'DELETE' && path == '/api/friendships/7') {
      return _json(404, <String, Object>{
        'code': 'not_found',
        'message': '没有有效的好友关系',
      });
    }
    if (req.method == 'GET' &&
        (path == '/api/accounts/mine' ||
            path == '/api/friendships' ||
            path == '/api/rooms')) {
      return _json(200, <String, Object>{'items': <Object>[]});
    }
    return http.Response('{}', 404);
  });
}

Widget _page(AppState state) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: ProfilePanel(state: state, accountId: 7)),
);

Future<void> _settle(WidgetTester tester) async {
  for (int i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 10));
  }
}

void main() {
  test('账号已注销：删好友 404 也把本地会话收起来', () async {
    final List<String> requests = <String>[];
    final AppState state = _state(_staleAccountClient(requests));
    addTearDown(state.dispose);

    await state.removeUnavailableFriend(7);

    expect(requests, contains('DELETE /api/friendships/7'));
    expect(state.isHidden('dm:7'), isTrue);
    expect(state.profileOf(7), isNull);
  });

  testWidgets('资料 404 时给「删除好友」，点了会发删除请求', (WidgetTester tester) async {
    final List<String> requests = <String>[];
    final AppState state = _state(_staleAccountClient(requests));
    addTearDown(state.dispose);

    await tester.pumpWidget(_page(state));
    await _settle(tester);

    expect(find.text('目标不存在或状态已经变了，刷新后再试'), findsOneWidget);
    expect(find.text('删除好友'), findsOneWidget);

    await tester.tap(find.text('删除好友'));
    await _settle(tester);
    // 会话隐藏会排一次 300ms 的缓存落盘；等它跑完，测试结束时不留 pending timer。
    await tester.pump(const Duration(milliseconds: 400));
    expect(requests, contains('DELETE /api/friendships/7'));
  });

  testWidgets('资料加载失败但不是 404 时不显示删除入口', (WidgetTester tester) async {
    final List<String> requests = <String>[];
    final AppState state = _state(
      _staleAccountClient(requests, profileStatus: 500),
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(_page(state));
    await _settle(tester);

    expect(find.text('删除好友'), findsNothing);
  });
}
