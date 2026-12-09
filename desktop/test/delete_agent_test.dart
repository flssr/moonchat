import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/message_cache.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/home_shell.dart';
import 'package:mondchat/ui/widgets.dart';

class _MemorySessionStore implements SessionStore {
  StoredSession? _session;

  @override
  StoredSession? load() => _session;

  @override
  void save(StoredSession session) => _session = session;

  @override
  void clear() => _session = null;
}

class _MemoryCacheStore implements MessageCacheStore {
  @override
  Map<String, dynamic>? load(int accountId) => null;

  @override
  void save(int accountId, Map<String, dynamic> data) {}

  @override
  void clear(int accountId) {}
}

class _MemorySettingsStore implements SettingsStore {
  MoonSettings settings = MoonSettings.defaults;
  Map<int, String> avatars = <int, String>{};
  String? lastEmail;

  @override
  MoonSettings load() => settings;

  @override
  void save(MoonSettings value) => settings = value;

  @override
  Map<int, String> loadAvatars() => avatars;

  @override
  void saveAvatars(Map<int, String> value) => avatars = value;

  @override
  String? loadLastEmail() => lastEmail;

  @override
  void saveLastEmail(String email) => lastEmail = email;
}

const Account _human = Account(accountId: 1, type: 'human', displayName: '阿月');
const Account _agent = Account(
  accountId: 2,
  type: 'agent',
  displayName: '小助手',
  avatar: 'avatars/builtin/agent-3.webp',
);

http.Response _json(String body) => http.Response(
  body,
  200,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

AppState _readyState({
  required http.Client client,
  Account account = _human,
  List<Account> accounts = const <Account>[_human, _agent],
  _MemorySettingsStore? store,
}) {
  return AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: client),
      session: _MemorySessionStore(),
      cache: _MemoryCacheStore(),
      store: store ?? _MemorySettingsStore(),
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = accounts;
}

Future<void> _pumpShell(WidgetTester tester, AppState state) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      locale: const Locale('zh', 'CN'),
      supportedLocales: const <Locale>[Locale('zh', 'CN')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: HomeShell(
        state: state,
        onToggleTheme: (_) {},
        brightness: Brightness.light,
        textScale: 1.0,
        themeMode: ThemeMode.system,
        onThemeModeChanged: (_) {},
        onTextScaleChanged: (_) {},
        onLanguageChanged: (_) {},
      ),
    ),
  );
  await tester.pump();
}

void main() {
  test('删除 agent：DELETE 本人名下账号，清本地行、好友与头像', () async {
    final _MemorySettingsStore store = _MemorySettingsStore()
      ..avatars = <int, String>{
        1: 'avatars/builtin/human-4.webp',
        2: 'avatars/builtin/agent-3.webp',
      };
    final List<String> requests = <String>[];
    bool deleted = false;
    final AppState state = _readyState(
      store: store,
      client: MockClient((http.Request request) async {
        requests.add('${request.method} ${request.url.path}');
        if (request.method == 'DELETE' &&
            request.url.path == '/api/agent-accounts/2') {
          deleted = true;
          return http.Response('', 204);
        }
        if (request.method == 'GET' &&
            request.url.path == '/api/accounts/mine') {
          return _json(
            deleted
                ? '{"items":[{"account_id":1,"type":"human","display_name":"阿月","avatar":"avatars/builtin/human-4.webp"}]}'
                : '{"items":[{"account_id":1,"type":"human","display_name":"阿月","avatar":"avatars/builtin/human-4.webp"},'
                      '{"account_id":2,"type":"agent","display_name":"小助手","avatar":"avatars/builtin/agent-3.webp"}]}',
          );
        }
        if (request.method == 'GET' && request.url.path == '/api/friendships') {
          return _json('{"items":[]}');
        }
        if (request.method == 'GET' && request.url.path == '/api/rooms') {
          return _json('{"items":[]}');
        }
        if (request.method == 'GET' && request.url.path == '/api/blocklist') {
          return _json('{"items":[],"page":1,"size":100,"total":0}');
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    await state.deleteAgent(2);

    expect(requests, contains('DELETE /api/agent-accounts/2'));
    expect(state.accounts.map((Account a) => a.accountId), <int>[1]);
    expect(state.friends, isEmpty);
    expect(state.avatarOf(2), isNull);
    expect(store.avatars, <int, String>{1: 'avatars/builtin/human-4.webp'});
  });

  test('切在 agent 上时不能删除 agent，也不发请求', () async {
    bool requested = false;
    final AppState state = _readyState(
      account: _agent,
      accounts: const <Account>[_human, _agent],
      client: MockClient((_) async {
        requested = true;
        return http.Response('', 204);
      }),
    );
    addTearDown(state.dispose);

    await expectLater(
      state.deleteAgent(2),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'forbidden',
        ),
      ),
    );
    expect(requested, isFalse);
    expect(state.accounts.length, 2);
  });

  test('删除失败保留本地账号行', () async {
    final AppState state = _readyState(
      client: MockClient((http.Request request) async {
        return http.Response(
          '{"code":"forbidden","message":"这个账号不在你名下"}',
          403,
          headers: <String, String>{'content-type': 'application/json'},
        );
      }),
    );
    addTearDown(state.dispose);

    await expectLater(
      state.deleteAgent(2),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'forbidden',
        ),
      ),
    );
    expect(state.accounts.map((Account a) => a.accountId), <int>[1, 2]);
  });

  testWidgets('账号页删除 agent：确认后调用接口并移除行', (WidgetTester tester) async {
    bool deleted = false;
    final List<String> requests = <String>[];
    final AppState state = _readyState(
      client: MockClient((http.Request request) async {
        requests.add('${request.method} ${request.url.path}');
        if (request.method == 'DELETE' &&
            request.url.path == '/api/agent-accounts/2') {
          deleted = true;
          return http.Response('', 204);
        }
        if (request.method == 'GET' &&
            request.url.path == '/api/accounts/mine') {
          return _json(
            deleted
                ? '{"items":[{"account_id":1,"type":"human","display_name":"阿月","avatar":"avatars/builtin/human-4.webp"}]}'
                : '{"items":[{"account_id":1,"type":"human","display_name":"阿月","avatar":"avatars/builtin/human-4.webp"},'
                      '{"account_id":2,"type":"agent","display_name":"小助手","avatar":"avatars/builtin/agent-3.webp"}]}',
          );
        }
        if (request.method == 'GET' && request.url.path == '/api/friendships') {
          return _json('{"items":[]}');
        }
        if (request.method == 'GET' && request.url.path == '/api/rooms') {
          return _json('{"items":[]}');
        }
        if (request.method == 'GET' && request.url.path == '/api/blocklist') {
          return _json('{"items":[],"page":1,"size":100,"total":0}');
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    await _pumpShell(tester, state);
    await tester.tap(find.byTooltip('账号'));
    await tester.pumpAndSettle();

    expect(find.text('小助手'), findsOneWidget);
    await tester.tap(find.byTooltip('删除 agent'));
    await tester.pumpAndSettle();
    expect(find.text('删除 agent'), findsOneWidget);
    expect(find.textContaining('确认删除 小助手？'), findsOneWidget);

    await tester.tap(find.widgetWithText(MoonButton, '删除'));
    await tester.pumpAndSettle();

    expect(requests, contains('DELETE /api/agent-accounts/2'));
    expect(find.text('小助手'), findsNothing);
    expect(find.text('阿月'), findsWidgets);
  });

  testWidgets('切在 agent 上时账号页不显示删除入口', (WidgetTester tester) async {
    final AppState state = _readyState(
      account: _agent,
      accounts: const <Account>[_human, _agent],
      client: MockClient((_) async => http.Response('{}', 404)),
    );
    addTearDown(state.dispose);

    await _pumpShell(tester, state);
    await tester.tap(find.byTooltip('账号'));
    await tester.pumpAndSettle();

    expect(find.byTooltip('删除 agent'), findsNothing);
  });
}
