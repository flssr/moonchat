import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/app.dart';
import 'package:mondchat/captcha/captcha_challenge.dart';
import 'package:mondchat/dispatch/client.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/state/rooms_cubit.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/agent_key_dialog.dart';
import 'package:mondchat/ui/connection_banner.dart';
import 'package:mondchat/ui/friend_picker.dart';
import 'package:mondchat/ui/home_shell.dart';
import 'package:mondchat/ui/login_screen.dart';
import 'package:mondchat/ui/messages_view.dart';
import 'package:mondchat/ui/settings_dialog.dart';
import 'package:mondchat/ui/widgets.dart';

class _MemSession implements SessionStore {
  StoredSession? saved;
  @override
  StoredSession? load() => saved;
  @override
  void save(StoredSession session) => saved = session;
  @override
  void clear() => saved = null;
}

class _SilentDispatch implements DispatchChannel {
  DispatchHandlers? handlers;
  int connectCalls = 0;

  @override
  Future<void> connect({
    required DispatchCredential credential,
    required DispatchHandlers handlers,
  }) async {
    connectCalls++;
    this.handlers = handlers;
  }

  @override
  void sendTyping(String peerAccountId) {}

  @override
  Future<void> disconnect() async {}
}

class _ControllableCaptcha implements CaptchaChallenge {
  Completer<String>? pending;
  int reopens = 0;
  int cancels = 0;

  @override
  Future<String> verify({
    required CaptchaConfig config,
    required String languageCode,
  }) {
    pending = Completer<String>();
    return pending!.future;
  }

  @override
  void cancel() {
    cancels++;
    if (pending != null && !pending!.isCompleted) {
      pending!.completeError(
        ApiException(code: 'captcha_cancelled', message: 'cancelled'),
      );
    }
  }

  @override
  Future<void> reopen() async {
    reopens++;
  }
}

http.Response _json(Object? body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

Widget _wrap(Widget child) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN'), Locale('en')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: child),
);

AppState _readyState({
  MockClient? client,
  DispatchChannel? dispatch,
  List<Friendship> friends = const <Friendship>[],
  List<Room> rooms = const <Room>[],
}) {
  const Account me = Account(accountId: 1, type: 'human', displayName: '阿月');
  return AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: client ?? MockClient((_) async => _json(<String, Object?>{})),
      ),
      dispatch: dispatch ?? _SilentDispatch(),
    )
    ..loginToken = 'jwt'
    ..identityToken = 'jwt'
    ..phase = AuthPhase.ready
    ..account = me
    ..accounts = const <Account>[me]
    ..friends = friends
    ..rooms = rooms;
}

void main() {
  testWidgets('记住我弱网保留卡片并提示错误，401 清会话并给过期原因，整行可点且主题全局同步', (
    WidgetTester tester,
  ) async {
    int sessionStatus = 503;
    final _MemSession session = _MemSession()
      ..saved = const StoredSession(
        token: 'saved-jwt',
        accountId: 1,
        displayName: '阿月',
      );
    final AppState state = AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.url.path == '/api/sessions') {
            if (sessionStatus == 503) {
              return _json(<String, Object?>{
                'code': 'upstream_unavailable',
              }, 503);
            }
            if (sessionStatus == 401) {
              return _json(<String, Object?>{'code': 'unauthenticated'}, 401);
            }
          }
          return _json(<String, Object?>{'items': <Object?>[]});
        }),
      ),
      session: session,
      dispatch: _SilentDispatch(),
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(MondChatApp(state: state));
    await tester.pumpAndSettle();
    expect(find.text('阿月'), findsOneWidget);
    // Remembered card keeps theme & language toggles, and theme toggle updates global brightness.
    expect(find.byTooltip('切到暗色'), findsOneWidget);
    await tester.tap(find.byTooltip('切到暗色'));
    await tester.pumpAndSettle();
    expect(
      Theme.of(tester.element(find.text('MondChat'))).brightness,
      Brightness.dark,
    );

    // Transient 503 preserves remembered card and shows retryable error.
    await tester.tap(find.text('登录'));
    await tester.pumpAndSettle();
    expect(session.saved, isNotNull);
    expect(find.text('阿月'), findsOneWidget);
    expect(find.text('服务暂时不可用，请重试'), findsOneWidget);

    // 401 clears stored session and shows expiry reason on password form.
    sessionStatus = 401;
    await tester.tap(find.text('登录'));
    await tester.pumpAndSettle();
    expect(session.saved, isNull);
    expect(find.text('登录状态已过期，请重新登录'), findsOneWidget);

    // Tapping the "记住我" label toggles the checkbox.
    expect(tester.widget<Checkbox>(find.byType(Checkbox)).value, isFalse);
    await tester.tap(find.text('记住我'));
    await tester.pump();
    expect(tester.widget<Checkbox>(find.byType(Checkbox)).value, isTrue);

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('注册人机验证支持重新打开、取消以及改邮箱自动取消', (WidgetTester tester) async {
    final _ControllableCaptcha captcha = _ControllableCaptcha();
    final AppState state = AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.url.path == '/api/auth/captcha-config') {
            return _json(<String, Object?>{
              'prefix': 'p',
              'scene_id': 's',
              'region': 'cn',
            });
          }
          return _json(<String, Object?>{});
        }),
      ),
      captcha: captcha,
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(_wrap(LoginScreen(state: state)));
    await tester.tap(find.text('注册'));
    await tester.pump();
    final int cancelsBeforeSend = captcha.cancels;
    await tester.enterText(find.byType(TextField).at(1), 'a@example.com');
    await tester.tap(find.text('获取验证码'));
    await tester.pump();

    expect(find.text('重新打开'), findsOneWidget);
    expect(find.text('取消'), findsOneWidget);

    await tester.tap(find.text('重新打开'));
    await tester.pump();
    expect(captcha.reopens, 1);

    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(captcha.cancels, cancelsBeforeSend + 1);
    expect(find.text('已取消人机验证'), findsOneWidget);

    // Editing email while captcha is running auto-cancels it.
    await tester.tap(find.text('获取验证码'));
    await tester.pump();
    await tester.enterText(find.byType(TextField).at(1), 'b@example.com');
    await tester.pumpAndSettle();
    expect(captcha.cancels, cancelsBeforeSend + 2);
  });

  testWidgets('断网横幅 2 秒后出现并支持立即重试，历史加载失败显示重试按钮', (WidgetTester tester) async {
    final _SilentDispatch dispatch = _SilentDispatch();
    int historyCalls = 0;
    final AppState state = _readyState(
      dispatch: dispatch,
      friends: const <Friendship>[
        Friendship(
          peerAccountId: 2,
          displayName: '小星',
          status: 'accepted',
          incoming: false,
          requestedAt: null,
        ),
      ],
      client: MockClient((http.Request req) async {
        if (req.url.path.endsWith('/messages')) {
          historyCalls++;
          return _json(<String, Object?>{'code': 'upstream_unavailable'}, 503);
        }
        if (req.url.path == '/api/friendships' &&
            req.url.queryParameters['status'] == 'accepted') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'peer_account_id': 2,
                'display_name': '小星',
                'status': 'accepted',
                'incoming': false,
              },
            ],
          });
        }
        return _json(<String, Object?>{'items': <Object?>[]});
      }),
    )..selectConversation('dm:2');
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _wrap(
        ListenableBuilder(
          listenable: state,
          builder: (BuildContext context, Widget? _) => Column(
            children: <Widget>[
              ConnectionBanner(
                state: state,
                grace: const Duration(milliseconds: 200),
              ),
              Expanded(child: MessagesView(state: state, showInfo: false)),
            ],
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('立即重试'), findsNothing);
    expect(find.text('历史消息加载失败'), findsOneWidget);
    expect(historyCalls, 1);

    await tester.tap(find.text('重试'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(historyCalls, 2);

    await tester.pump(const Duration(milliseconds: 250));
    expect(find.text('连接已断开，正在重连，请稍后再试'), findsOneWidget);
    expect(find.text('立即重试'), findsOneWidget);
  });

  testWidgets('跨群待审批红点在群行、群聊页签和消息图标展示，窄屏可打开群信息抽屉', (WidgetTester tester) async {
    tester.view.physicalSize = const Size(760, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    final AppState state = _readyState(
      rooms: const <Room>[
        Room(
          roomId: 7,
          name: '测试群',
          ownerAccountId: 1,
          joinedAt: null,
          myRole: RoomRole.owner,
          pendingJoinRequests: 2,
        ),
      ],
      client: MockClient((http.Request req) async {
        if (req.url.path == '/api/rooms/7') {
          return _json(<String, Object?>{
            'name': '测试群',
            'owner_account_id': 1,
            'member_count': 2,
            'member_limit': 200,
            'my_role': 'owner',
            'pending_join_request_count': 2,
          });
        }
        if (req.url.path == '/api/rooms/7/members') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'account_id': 1,
                'display_name': '阿月',
                'is_friend': false,
                'role': 'owner',
                'type': 'human',
              },
            ],
            'page': 1,
            'size': 50,
            'total': 1,
          });
        }
        if (req.url.path == '/api/rooms/7/join-requests') {
          return _json(<String, Object?>{'items': <Object?>[]});
        }
        return _json(<String, Object?>{'items': <Object?>[]});
      }),
    )..setFilter('room');
    addTearDown(state.dispose);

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
          textScale: 1,
          themeMode: ThemeMode.light,
          onThemeModeChanged: (_) {},
          onLanguageChanged: (_) {},
          onTextScaleChanged: (_) {},
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('待审批 2'), findsOneWidget);
    // Tapping room opens it; narrow width (<= 860) shows header "群信息" button.
    await tester.tap(find.text('测试群'));
    await tester.pumpAndSettle();
    expect(find.byTooltip('群信息'), findsOneWidget);

    await tester.tap(find.byTooltip('群信息'));
    await tester.pumpAndSettle();
    expect(find.text('群信息'), findsOneWidget);
    expect(find.text('成员'), findsOneWidget);
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();

    // Tapping logout in rail requires confirmation.
    await tester.tap(find.byTooltip('退出登录'));
    await tester.pumpAndSettle();
    expect(find.text('确认退出当前账号？'), findsOneWidget);
    await tester.tap(find.widgetWithText(MoonButton, '取消'));
    await tester.pumpAndSettle();
    expect(state.isReady, isTrue);
  });

  test('待审批计数以 rooms 列表为准，replaceRooms 后不读旧 joinRequests 缓存', () async {
    final RoomsCubit cubit = RoomsCubit(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((http.Request req) async {
          if (req.url.path == '/api/rooms/7') {
            return _json(<String, Object?>{
              'name': '测试群',
              'owner_account_id': 1,
              'member_count': 3,
              'member_limit': 200,
              'my_role': 'owner',
              'pending_join_request_count': 1,
            });
          }
          if (req.url.path == '/api/rooms/7/join-requests') {
            return _json(<String, Object?>{
              'items': <Object?>[
                <String, Object?>{
                  'request_id': 11,
                  'account_id': 6,
                  'display_name': '己申请',
                  'inviter_display_name': '丙成员',
                },
              ],
            });
          }
          return _json(<String, Object?>{'items': <Object?>[]});
        }),
      ),
      currentToken: () => 'jwt',
      currentAccountId: () => 1,
    );
    addTearDown(cubit.close);
    cubit.replaceRooms(const <Room>[
      Room(
        roomId: 7,
        name: '测试群',
        ownerAccountId: 1,
        joinedAt: null,
        myRole: RoomRole.owner,
        pendingJoinRequests: 1,
      ),
    ]);
    await cubit.loadRoom(7);
    await cubit.loadJoinRequests(7);
    expect(cubit.joinRequestsOf(7), hasLength(1));
    expect(cubit.pendingJoinRequestsOf(7), 1);

    cubit.replaceRooms(const <Room>[
      Room(
        roomId: 7,
        name: '测试群',
        ownerAccountId: 1,
        joinedAt: null,
        myRole: RoomRole.owner,
        pendingJoinRequests: 2,
      ),
    ]);
    expect(cubit.pendingJoinRequestsOf(7), 2);
    expect(cubit.totalPendingJoinRequests, 2);

    cubit.replaceRooms(const <Room>[
      Room(
        roomId: 7,
        name: '测试群',
        ownerAccountId: 1,
        joinedAt: null,
        myRole: RoomRole.owner,
        pendingJoinRequests: 0,
      ),
    ]);
    expect(cubit.pendingJoinRequestsOf(7), 0);
    expect(cubit.totalPendingJoinRequests, 0);
  });

  testWidgets('切换群聊会清空上一个群的 @ 候选，Enter 正常发送而非插入成员', (
    WidgetTester tester,
  ) async {
    final List<String> sentTexts = <String>[];
    final AppState state = _readyState(
      rooms: const <Room>[
        Room(roomId: 7, name: '群甲', ownerAccountId: 1, joinedAt: null),
        Room(roomId: 8, name: '群乙', ownerAccountId: 1, joinedAt: null),
      ],
      client: MockClient((http.Request req) async {
        if (req.url.path == '/api/rooms/7/members' ||
            req.url.path == '/api/rooms/8/members') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'account_id': 2,
                'display_name': '小星',
                'is_friend': true,
              },
              <String, Object?>{
                'account_id': 3,
                'display_name': '大月',
                'is_friend': true,
              },
            ],
            'page': 1,
            'size': 50,
            'total': 2,
          });
        }
        if (req.method == 'POST' &&
            req.url.path == '/api/conversations/room/8/messages') {
          final Map<String, Object?> body =
              jsonDecode(req.body) as Map<String, Object?>;
          final String text = body['text']! as String;
          sentTexts.add(text);
          return _json(<String, Object?>{
            'message_id': 'm-1',
            'conversation_id': 'c-room-8',
            'conv_seq': '1',
            'sender_id': '1',
            'text': text,
            'sent_at': '2026-01-01T00:00:00Z',
            'conversation_type': 'room',
            'conversation_ref': '8',
            'client_message_id': body['client_message_id'],
          });
        }
        return _json(<String, Object?>{'items': <Object?>[]});
      }),
    )..selectConversation('room:7');
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _wrap(
        ListenableBuilder(
          listenable: state,
          builder: (BuildContext context, Widget? _) =>
              MessagesView(state: state, showList: false, showInfo: false),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextField), '@');
    await tester.pump();
    expect(find.text('小星'), findsOneWidget);

    state.setDraft('room:8', '你好');
    state.selectConversation('room:8');
    await tester.pumpAndSettle();
    expect(find.text('小星'), findsNothing);
    expect(find.text('大月'), findsNothing);

    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pumpAndSettle();
    expect(sentTexts, <String>['你好']);
    expect(
      tester.widget<TextField>(find.byType(TextField)).controller!.text,
      isEmpty,
    );
    await tester.pump(const Duration(milliseconds: 300));
  });

  testWidgets('AI 账号一次性密钥弹窗防误关、去技术黑话并支持官网下载外链', (WidgetTester tester) async {
    String? copiedText;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (MethodCall call) async {
        if (call.method == 'Clipboard.setData') {
          copiedText =
              (call.arguments as Map<Object?, Object?>)['text'] as String?;
        }
        return null;
      },
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final List<Uri> opened = <Uri>[];
    await tester.pumpWidget(
      _wrap(
        Builder(
          builder: (BuildContext context) => MoonButton(
            label: 'open',
            onPressed: () => showAgentKeyDialog(
              context,
              created: const CreatedAgent(
                accountId: 9,
                displayName: '小玉',
                accountKey: 'ak_test_once',
              ),
              openUrl: (Uri uri) async => opened.add(uri),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.textContaining('POST /api/sessions'), findsNothing);
    expect(find.textContaining('玉兔（Jadekaninchen）'), findsOneWidget);

    await tester.tap(find.text('下载玉兔客户端'));
    await tester.pump();
    expect(opened, hasLength(1));

    // Closing without copying asks for confirmation first.
    await tester.tap(find.text('我知道了'));
    await tester.pumpAndSettle();
    expect(find.text('尚未复制密钥'), findsOneWidget);
    await tester.tap(find.text('取消'));
    await tester.pumpAndSettle();
    expect(find.text('ak_test_once'), findsOneWidget);

    // After copying, "我知道了" closes directly.
    await tester.tap(find.text('复制密钥'));
    await tester.pumpAndSettle();
    expect(copiedText, 'ak_test_once');
    expect(find.text('已复制'), findsOneWidget);
    await tester.tap(find.text('我知道了'));
    await tester.pumpAndSettle();
    expect(find.text('ak_test_once'), findsNothing);
  });

  testWidgets('输入框 500 字计数与超限禁发、群聊 @ 提及键盘选择与好友昵称搜索', (
    WidgetTester tester,
  ) async {
    final AppState state = _readyState(
      friends: const <Friendship>[
        Friendship(
          peerAccountId: 100000002,
          displayName: '小星',
          status: 'accepted',
          incoming: false,
          requestedAt: null,
        ),
        Friendship(
          peerAccountId: 100000003,
          displayName: '大月',
          status: 'accepted',
          incoming: false,
          requestedAt: null,
        ),
      ],
      rooms: const <Room>[
        Room(roomId: 7, name: '测试群', ownerAccountId: 1, joinedAt: null),
      ],
      client: MockClient((http.Request req) async {
        if (req.url.path == '/api/rooms/7/members') {
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'account_id': 1,
                'display_name': '阿月',
                'is_friend': false,
              },
              <String, Object?>{
                'account_id': 2,
                'display_name': '小星',
                'is_friend': true,
              },
              <String, Object?>{
                'account_id': 3,
                'display_name': '大月',
                'is_friend': true,
              },
            ],
            'page': 1,
            'size': 50,
            'total': 3,
          });
        }
        return _json(<String, Object?>{'items': <Object?>[]});
      }),
    )..selectConversation('room:7');
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _wrap(
        ListenableBuilder(
          listenable: state,
          builder: (BuildContext context, Widget? _) =>
              MessagesView(state: state, showList: false, showInfo: false),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // 410 chars shows counter; 505 chars disables send instead of silently truncating.
    final Finder composer = find.byType(TextField);
    await tester.enterText(composer, 'a' * 410);
    await tester.pump();
    expect(find.text('410 / 500'), findsOneWidget);

    await tester.enterText(composer, 'a' * 505);
    await tester.pump();
    expect(find.text('505 / 500'), findsOneWidget);
    final MoonButton sendBtn = tester.widget<MoonButton>(
      find.widgetWithText(MoonButton, '发送'),
    );
    expect(sendBtn.onPressed, isNull);

    // Keyboard @ mention: ArrowDown selects 2nd member, Enter picks it.
    await tester.enterText(composer, '@');
    await tester.pump();
    expect(find.text('小星'), findsOneWidget);
    expect(find.text('大月'), findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowDown);
    await tester.pump();
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(tester.widget<TextField>(composer).controller!.text, '@大月 ');

    // FriendPicker supports nickname search and keeps initialSelected.
    List<int>? picked;
    await tester.pumpWidget(
      _wrap(
        Builder(
          builder: (BuildContext context) => MoonButton(
            label: 'pick',
            onPressed: () async {
              picked = await showFriendPicker(
                context,
                state: state,
                initialSelected: const <int>{100000002},
                multi: true,
              );
            },
          ),
        ),
      ),
    );
    await tester.tap(find.text('pick'));
    await tester.pumpAndSettle();
    expect(find.text('邀请 (1)'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '大月');
    await tester.pump();
    final Finder listView = find.byType(ListView);
    expect(
      find.descendant(of: listView, matching: find.text('大月')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: listView, matching: find.text('小星')),
      findsNothing,
    );
    await tester.tap(find.descendant(of: listView, matching: find.text('大月')));
    await tester.pump();
    await tester.tap(find.text('邀请 (2)'));
    await tester.pumpAndSettle();
    expect(picked, containsAll(<int>[100000002, 100000003]));
  });

  testWidgets('消息提示音音量持久化，切换提示音时自动试听', (WidgetTester tester) async {
    const MoonSettings s = MoonSettings(messageSoundVolume: 40);
    expect(
      MoonSettings.fromJson(<String, Object?>{...s.toJson()})
          .messageSoundVolume,
      40,
    );
    expect(
      MoonSettings.fromJson(<String, Object?>{'message_sound_volume': 999})
          .messageSoundVolume,
      100,
    );

    final Directory dir = Directory.systemTemp.createTempSync('ux-sound');
    addTearDown(() => dir.deleteSync(recursive: true));
    final List<int> volumes = <int>[];
    final List<Uint8List?> played = <Uint8List?>[];
    await tester.pumpWidget(
      _wrap(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showSettingsDialog(
              context,
              textScale: 1,
              themeMode: ThemeMode.light,
              onThemeModeChanged: (_) {},
              onTextScaleChanged: (_) {},
              onLanguageChanged: (_) {},
              onMessageSoundChanged: (_) {},
              messageSoundVolume: 100,
              onMessageSoundVolumeChanged: volumes.add,
              playSound: (Uint8List? wave) {
                played.add(wave);
                return true;
              },
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('消息提示音音量'), findsOneWidget);
    await tester.tap(
      find.descendant(
        of: find.byKey(const ValueKey<String>('message-volume')),
        matching: find.text('低'),
      ),
    );
    await tester.pump();
    expect(volumes, <int>[40]);
  });

  testWidgets('群成员超过 50 人支持加载更多分页', (WidgetTester tester) async {
    final List<int> requestedPages = <int>[];
    final AppState state = _readyState(
      rooms: const <Room>[
        Room(
          roomId: 7,
          name: '大群',
          ownerAccountId: 1,
          joinedAt: null,
          myRole: RoomRole.owner,
        ),
      ],
      client: MockClient((http.Request req) async {
        if (req.url.path == '/api/rooms/7') {
          return _json(<String, Object?>{
            'name': '大群',
            'owner_account_id': 1,
            'member_count': 52,
            'member_limit': 200,
            'my_role': 'owner',
            'pending_join_request_count': 0,
          });
        }
        if (req.url.path == '/api/rooms/7/members') {
          final int page = int.parse(req.url.queryParameters['page'] ?? '1');
          requestedPages.add(page);
          return _json(<String, Object?>{
            'items': page == 1
                ? <Object?>[
                    <String, Object?>{
                      'account_id': 1,
                      'display_name': '阿月',
                      'is_friend': false,
                      'role': 'owner',
                      'type': 'human',
                    },
                  ]
                : <Object?>[
                    <String, Object?>{
                      'account_id': 51,
                      'display_name': '第五十一人',
                      'is_friend': false,
                      'role': 'member',
                      'type': 'human',
                    },
                  ],
            'page': page,
            'size': 50,
            'total': 52,
          });
        }
        if (req.url.path == '/api/rooms/7/join-requests') {
          return _json(<String, Object?>{'items': <Object?>[]});
        }
        return _json(<String, Object?>{'items': <Object?>[]});
      }),
    )..selectConversation('room:7');
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _wrap(
        ListenableBuilder(
          listenable: state,
          builder: (BuildContext context, Widget? _) =>
              MessagesView(state: state, showList: false, showInfo: true),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('加载更多'), findsOneWidget);
    await tester.tap(find.text('加载更多'));
    await tester.pumpAndSettle();
    expect(requestedPages, contains(2));
    expect(find.text('第五十一人'), findsOneWidget);
  });
}
