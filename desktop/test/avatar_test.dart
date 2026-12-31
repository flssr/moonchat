import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/avatars.dart';
import 'package:mondchat/image_processor.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/home_shell.dart';
import 'package:mondchat/ui/login_screen.dart';
import 'package:mondchat/ui/widgets.dart';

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

http.Response _ok(String body) => http.Response(
  body,
  200,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

const String _human1 = 'avatars/builtin/human-1.webp';
const String _human2 = 'avatars/builtin/human-2.webp';
const String _agent2 = 'avatars/builtin/agent-2.webp';
const String _agent3 = 'avatars/builtin/agent-3.webp';

AppState _state(_MemoryStore store, {List<String>? requests}) {
  final Account account = Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          requests?.add('${req.method} ${req.url.path}');
          if (req.method == 'GET' && req.url.path == '/api/accounts/me') {
            return _ok(
              '{"account_id":1,"display_name":"阿月","gender":"private",'
              '"birthday":null,"avatar":null,"updated_at":"2026-11-12T00:00:00Z"}',
            );
          }
          if (req.method == 'GET' && req.url.path == '/api/accounts/2') {
            return _ok(
              '{"account_id":2,"display_name":"小助手","avatar":"$_agent3","is_friend":false}',
            );
          }
          if (req.method == 'PUT' &&
              req.url.path == '/api/accounts/me/avatar') {
            final Map<String, dynamic> body =
                jsonDecode(req.body) as Map<String, dynamic>;
            final Object? value = body['avatar'];
            return _ok('{"avatar":${value == null ? 'null' : '"$value"'}}');
          }
          return http.Response('{}', 404);
        }),
      ),
      store: store,
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = <Account>[account];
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
        onLanguageChanged: (_) {},
        onTextScaleChanged: (_) {},
      ),
    ),
  );
  await tester.pump();
}

Uint8List _samplePng() {
  final img.Image canvas = img.Image(width: 64, height: 48);
  img.fill(canvas, color: img.ColorRgb8(40, 120, 200));
  return img.encodePng(canvas);
}

void main() {
  test('默认头像集：真人 6 张、agent 3 张，且本地兜底资源图都在资源目录里', () {
    expect(kHumanAvatars.length, 6);
    expect(kAgentAvatars.length, 3);
    expect(avatarsFor('human'), kHumanAvatars);
    expect(avatarsFor('agent'), kAgentAvatars);
    for (final String key in <String>[...kHumanAvatars, ...kAgentAvatars]) {
      expect(File(avatarAsset(key)).existsSync(), isTrue, reason: '$key 缺图');
    }
  });

  test('头像 key 规则：只认内置对象 key、兼容旧短名与 64 位 SHA-256 上传 key', () {
    final String sha = 'a' * 64;
    expect(isKnownAvatar(_human1), isTrue);
    expect(isKnownAvatar(_agent3), isTrue);
    expect(isKnownAvatar('female_01'), isTrue);
    expect(normalizeAvatarKey('female_01'), _human1);
    expect(normalizeAvatarKey('agent_gold'), _agent3);
    expect(isKnownAvatar('uploaded.png'), isFalse);

    expect(isUploadedAvatar('avatars/100000001/$sha.webp'), isTrue);
    expect(isUploadedAvatar(_human1), isFalse);
    expect(isUploadedAvatar('avatars/100000001/not-a-sha256.png'), isFalse);
    expect(isUploadedAvatar('avatars/100000001/$sha.gif'), isFalse);
    expect(isStoredAvatar(_human1), isTrue);
    expect(isStoredAvatar('avatars/100000001/$sha.webp'), isTrue);
    // Agent accounts use the same account-id key namespace as humans.
    expect(isUploadedAvatar('avatars/100000003/$sha.webp'), isTrue);
    expect(isStoredAvatar('avatars/100000003/$sha.webp'), isTrue);
    expect(
      normalizeAvatarKey('avatars/100000003/$sha.webp'),
      'avatars/100000003/$sha.webp',
    );
  });

  test('新建 agent 的默认头像跟着 mine 回显进本机缓存', () async {
    final _MemoryStore store = _MemoryStore();
    final AppState state =
        AppState(
            api: ApiClient(
              baseUrl: 'http://mock.local',
              client: MockClient((http.Request req) async {
                if (req.method == 'POST' &&
                    req.url.path == '/api/agent-accounts') {
                  return _ok(
                    '{"account_id":100000003,"display_name":"小帮手","account_key":"key-1"}',
                  );
                }
                if (req.method == 'GET' &&
                    req.url.path == '/api/accounts/mine') {
                  return _ok(
                    '{"items":[{"account_id":100000001,"display_name":"阿月","type":"human",'
                    '"avatar":null},{"account_id":100000003,"display_name":"小帮手","type":"agent",'
                    '"avatar":"$_agent2"}]}',
                  );
                }
                return http.Response('{}', 404);
              }),
            ),
            store: store,
          )
          ..loginToken = 'login-jwt'
          ..identityToken = 'login-jwt'
          ..phase = AuthPhase.ready;
    addTearDown(state.dispose);

    final CreatedAgent created = await state.createAgent('小帮手');

    expect(state.avatarOf(created.accountId), _agent2);
    expect(store.avatars[created.accountId], _agent2);
    expect(kAgentAvatars, contains(state.avatarOf(created.accountId)));
  });

  test('新建 agent 后立刻出现在好友与会话列表', () async {
    final AppState state =
        AppState(
            api: ApiClient(
              baseUrl: 'http://mock.local',
              client: MockClient((http.Request req) async {
                final String path = req.url.path;
                if (req.method == 'POST' && path == '/api/agent-accounts') {
                  return _ok(
                    '{"account_id":100000003,"display_name":"小帮手","account_key":"key-1"}',
                  );
                }
                if (req.method == 'GET' && path == '/api/accounts/mine') {
                  return _ok(
                    '{"items":[{"account_id":100000001,"display_name":"阿月","type":"human"},'
                    '{"account_id":100000003,"display_name":"小帮手","type":"agent"}]}',
                  );
                }
                if (req.method == 'GET' && path == '/api/friendships') {
                  if (req.url.queryParameters['status'] == 'pending') {
                    return _ok('{"items":[]}');
                  }
                  return _ok(
                    '{"items":[{"peer_account_id":100000003,"display_name":"小帮手",'
                    '"status":"accepted","incoming":false,"requested_at":"2026-11-23T20:00:00Z"}]}',
                  );
                }
                if (req.method == 'GET' && path == '/api/rooms') {
                  return _ok('{"items":[]}');
                }
                return http.Response('{}', 404);
              }),
            ),
            store: _MemoryStore(),
          )
          ..loginToken = 'login-jwt'
          ..identityToken = 'login-jwt'
          ..phase = AuthPhase.ready;
    addTearDown(state.dispose);

    final CreatedAgent created = await state.createAgent('小帮手');

    expect(
      state.friends.map((Friendship f) => f.peerAccountId),
      contains(created.accountId),
      reason: '后端建 agent 时已建立归属者好友关系，客户端应立刻重拉',
    );
    expect(
      state.conversations.map((Conversation c) => c.key),
      contains('dm:${created.accountId}'),
    );
  });

  test('选头像走服务端，回显写回本机缓存；清空也走服务端', () async {
    final _MemoryStore store = _MemoryStore();
    final List<String> requests = <String>[];
    final AppState state = _state(store, requests: requests);
    addTearDown(state.dispose);
    expect(state.avatarOf(1), isNull);

    await state.updateAvatar(_human2);
    expect(requests, contains('PUT /api/accounts/me/avatar'));
    expect(state.avatarOf(1), _human2);
    expect(store.avatars[1], _human2);

    await state.updateAvatar(null);
    expect(state.avatarOf(1), isNull);
    expect(store.avatars.containsKey(1), isFalse);
  });

  test('资料页拿到的头像也进本机缓存', () async {
    final _MemoryStore store = _MemoryStore();
    final AppState state = _state(store);
    addTearDown(state.dispose);

    await state.loadProfile(2);

    expect(state.avatarOf(2), _agent3);
    expect(store.avatars[2], _agent3);
  });

  testWidgets('资料编辑里点一张默认头像就存到服务端', (WidgetTester tester) async {
    final _MemoryStore store = _MemoryStore();
    final List<String> requests = <String>[];
    final AppState state = _state(store, requests: requests);
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await tester.tap(find.byTooltip('个人资料'));
    await tester.pumpAndSettle();
    expect(find.text('选择默认头像'), findsOneWidget);

    await tester.tap(find.bySemanticsLabel('头像 2'));
    await tester.pumpAndSettle();

    expect(requests, contains('PUT /api/accounts/me/avatar'));
    expect(state.avatarOf(1), _human2);
    expect(store.avatars[1], _human2);
  });

  for (final (String accountType, int accountId, String displayName)
      in <(String, int, String)>[
        ('human', 1, '阿月'),
        ('agent', 100000003, '小帮手'),
      ]) {
    test(
      '上传头像（$accountType）：本地压缩为 WebP + SHA-256 凭证 → 直传 → 落库，同图二次上传命中去重跳过 PUT',
      () async {
        final Uint8List rawPng = _samplePng();
        final PreparedImage expected = prepareAvatar(
          rawPng,
          contentType: 'image/png',
        );
        final String key = 'avatars/$accountId/${expected.sha256}.webp';
        final _MemoryStore store = _MemoryStore();
        final List<String> requests = <String>[];
        bool uploadedOnce = false;
        final Account account = Account(
          accountId: accountId,
          type: accountType,
          displayName: displayName,
        );
        final AppState state =
            AppState(
                api: ApiClient(
                  baseUrl: 'http://mock.local',
                  client: MockClient((http.Request req) async {
                    requests.add('${req.method} ${req.url.path}');
                    if (req.method == 'POST' &&
                        req.url.path ==
                            '/api/accounts/me/avatar/upload-ticket') {
                      final Map<String, dynamic> body =
                          jsonDecode(req.body) as Map<String, dynamic>;
                      expect(body['content_type'], 'image/webp');
                      expect(body['content_sha256'], expected.sha256);
                      expect(body['size_bytes'], expected.bytes.length);
                      return _ok(
                        jsonEncode(<String, Object?>{
                          'upload_url': uploadedOnce
                              ? null
                              : 'http://mock.local/oss/$key',
                          'object_key': key,
                          'expires_at': uploadedOnce
                              ? null
                              : '2026-12-09T00:00:00Z',
                          'already_exists': uploadedOnce,
                        }),
                      );
                    }
                    if (req.method == 'PUT' && req.url.path == '/oss/$key') {
                      uploadedOnce = true;
                      expect(req.headers['Content-Type'], 'image/webp');
                      expect(req.bodyBytes, orderedEquals(expected.bytes));
                      return http.Response('', 200);
                    }
                    if (req.method == 'PUT' &&
                        req.url.path == '/api/accounts/me/avatar') {
                      final Map<String, dynamic> body =
                          jsonDecode(req.body) as Map<String, dynamic>;
                      expect(body['avatar'], key);
                      expect(body['content_sha256'], expected.sha256);
                      expect(body['content_type'], 'image/webp');
                      expect(body['size_bytes'], expected.bytes.length);
                      return _ok('{"avatar":"$key"}');
                    }
                    return http.Response('{}', 404);
                  }),
                ),
                store: store,
              )
              ..loginToken = 'login-jwt'
              ..identityToken = 'login-jwt'
              ..phase = AuthPhase.ready
              ..account = account
              ..accounts = <Account>[account];
        addTearDown(state.dispose);

        final String first = await state.uploadAvatar(
          bytes: rawPng,
          contentType: 'image/png',
        );
        expect(first, key);
        expect(requests.where((String r) => r == 'PUT /oss/$key').length, 1);
        expect(state.avatarOf(accountId), key);
        expect(store.avatars[accountId], key);

        // 同一张图再上传：命中 already_exists，不再发第二次 PUT 到 OSS。
        final String second = await state.uploadAvatar(
          bytes: rawPng,
          contentType: 'image/png',
        );
        expect(second, key);
        expect(requests.where((String r) => r == 'PUT /oss/$key').length, 1);
      },
    );
  }

  testWidgets('登录页用记住的登录 JWT 拉上传头像，不靠本地图片缓存', (WidgetTester tester) async {
    final String key = 'avatars/1/${'a' * 64}.webp';
    final _MemoryStore store = _MemoryStore()..avatars = <int, String>{1: key};
    final _MemorySessionStore session = _MemorySessionStore()
      ..session = const StoredSession(
        token: 'remembered-jwt',
        accountId: 1,
        displayName: 'Regen',
      );
    final Uint8List png = _samplePng();
    String? authHeader;
    final AppState state = AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.method == 'GET' && req.url.path == '/api/accounts/1/avatar') {
            authHeader = req.headers['Authorization'];
            expect(req.url.queryParameters['v'], key);
            if (authHeader != 'Bearer remembered-jwt') {
              return http.Response('', 401);
            }
            return http.Response.bytes(
              png,
              200,
              headers: <String, String>{'content-type': 'image/png'},
            );
          }
          return http.Response('{}', 404);
        }),
      ),
      store: store,
      session: session,
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      MaterialApp(
        theme: buildMoonTheme(Brightness.light),
        locale: const Locale('zh', 'CN'),
        supportedLocales: const <Locale>[Locale('zh', 'CN')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: LoginScreen(state: state),
      ),
    );
    await tester.pumpAndSettle();

    expect(authHeader, 'Bearer remembered-jwt');
    expect(
      find.descendant(
        of: find.byType(MoonAvatar),
        matching: find.byType(Image),
      ),
      findsOneWidget,
      reason: '拿到头像字节后应渲染图片，而不是首字占位',
    );
  });
}

/// 假的会话存储：登录页「记住我」卡片只读这里的令牌。
class _MemorySessionStore implements SessionStore {
  StoredSession? session;

  @override
  StoredSession? load() => session;

  @override
  void save(StoredSession value) => session = value;

  @override
  void clear() => session = null;
}
