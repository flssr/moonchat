import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/messages_view.dart';
import 'package:mondchat/ui/widgets.dart';

/// Room 7: owner 1, admin 2, human member 3, agent member 4; friend 5 is outside.
class _Server {
  _Server({required this.me, this.roles = true});

  final int me;
  final bool roles;
  final Set<int> admins = <int>{2};
  final Set<int> members = <int>{1, 2, 3, 4};
  final Set<int> failingInvites = <int>{};
  final List<int> requests = <int>[];
  final List<String> writes = <String>[];
  int memberLimit = 200;
  bool reviewConflict = false;

  static const Map<int, String> names = <int, String>{
    1: '甲群主',
    2: '乙管理',
    3: '丙成员',
    4: '丁机器人',
    5: '戊好友',
    6: '己申请',
  };

  String role(int id) => id == 1
      ? 'owner'
      : admins.contains(id)
      ? 'admin'
      : 'member';

  http.Response _json(Object? body, [int status = 200]) => http.Response(
    jsonEncode(body),
    status,
    headers: <String, String>{
      'content-type': 'application/json; charset=utf-8',
    },
  );

  Future<http.Response> handle(http.Request req) async {
    final String path = req.url.path;
    if (req.method != 'GET') {
      writes.add('${req.method} $path');
    }
    final List<String> parts = path.split('/');
    if (path == '/api/rooms/7') {
      return _json(<String, Object?>{
        'name': '测试群',
        'owner_account_id': 1,
        'member_count': members.length,
        'member_limit': memberLimit,
        if (roles) 'my_role': role(me),
        if (roles)
          'pending_join_request_count': role(me) == 'member'
              ? 0
              : requests.length,
      });
    }
    if (path == '/api/rooms/7/members' && req.method == 'GET') {
      return _json(<String, Object?>{
        'items': <Object?>[
          for (final int id in members)
            <String, Object?>{
              'account_id': id,
              'display_name': names[id],
              'is_friend': false,
              if (roles) 'role': role(id),
              if (roles) 'type': id == 4 ? 'agent' : 'human',
            },
        ],
        'page': 1,
        'size': 50,
        'total': members.length,
      });
    }
    if (path == '/api/rooms/7/members' && req.method == 'POST') {
      if (roles && me != 1) {
        return _json(<String, Object?>{
          'request_id': 90,
          'status': 'pending',
        }, 202);
      }
      final Map<String, Object?> body =
          jsonDecode(req.body) as Map<String, Object?>;
      final int accountId = (body['account_id'] as num).toInt();
      if (failingInvites.contains(accountId)) {
        return _json(<String, Object?>{'code': 'room_full'}, 409);
      }
      members.add(accountId);
      return _json(<String, Object?>{
        'room_id': 7,
        'account_id': accountId,
      }, 201);
    }
    if (path == '/api/rooms/7/join-requests') {
      if (!roles || role(me) == 'member') {
        return _json(<String, Object?>{'code': 'forbidden'}, 403);
      }
      return _json(<String, Object?>{
        'items': <Object?>[
          for (final int id in requests)
            <String, Object?>{
              'request_id': id,
              'account_id': 6,
              'display_name': names[6],
              'inviter_display_name': names[3],
            },
        ],
      });
    }
    if (path.contains('/join-requests/')) {
      requests.clear();
      if (reviewConflict) {
        return _json(<String, Object?>{'code': 'conflict'}, 409);
      }
      if (parts.last == 'approve') {
        members.add(6);
      }
      return http.Response('', 204);
    }
    if (path.contains('/admins/')) {
      final int id = int.parse(parts.last);
      req.method == 'PUT' ? admins.add(id) : admins.remove(id);
      return http.Response('', 204);
    }
    if (req.method == 'DELETE') {
      members.remove(int.parse(parts.last));
      return http.Response('', 204);
    }
    return http.Response('{}', 404);
  }
}

Future<AppState> _open(
  WidgetTester tester,
  _Server server, {
  String languageCode = 'zh',
}) async {
  tester.view.physicalSize = const Size(1200, 1000);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final Account account = Account(
    accountId: server.me,
    type: 'human',
    displayName: _Server.names[server.me]!,
  );
  final AppState state =
      AppState(
          api: ApiClient(
            baseUrl: 'http://mock.local',
            client: MockClient(server.handle),
          ),
        )
        ..loginToken = 'login-jwt'
        ..identityToken = 'login-jwt'
        ..phase = AuthPhase.ready
        ..account = account
        ..accounts = <Account>[account]
        ..friends = <Friendship>[
          Friendship.fromJson(const <String, Object?>{
            'peer_account_id': 5,
            'display_name': '戊好友',
            'status': 'accepted',
          }),
          Friendship.fromJson(const <String, Object?>{
            'peer_account_id': 6,
            'display_name': '己申请',
            'status': 'accepted',
          }),
        ]
        ..rooms = <Room>[
          const Room(roomId: 7, name: '测试群', ownerAccountId: 1, joinedAt: null),
        ]
        ..activeConversationKey = 'room:7';
  addTearDown(state.dispose);
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      locale: languageCode == 'en'
          ? const Locale('en')
          : const Locale('zh', 'CN'),
      supportedLocales: const <Locale>[Locale('zh', 'CN'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: ListenableBuilder(
        listenable: state,
        builder: (BuildContext context, Widget? _) => Scaffold(
          body: MessagesView(state: state, showList: false, showInfo: true),
        ),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return state;
}

Finder _rowMenu(String name) => find.descendant(
  of: find.ancestor(of: find.text(name), matching: find.byType(Row)).first,
  matching: find.byTooltip('成员操作'),
);

Future<void> _tapMemberAction(
  WidgetTester tester,
  String name,
  String action,
) async {
  await tester.tap(_rowMenu(name));
  await tester.pumpAndSettle();
  await tester.tap(find.text(action).last);
  await tester.pumpAndSettle();
}

Future<void> _invite(WidgetTester tester) async {
  await tester.tap(find.text('邀请'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('戊好友'));
  await tester.pumpAndSettle();
  await tester.tap(
    find.descendant(
      of: find.byType(Dialog),
      matching: find.widgetWithText(MoonButton, '邀请 (1)'),
    ),
  );
  await tester.pumpAndSettle();
  expect(find.byType(Dialog), findsNothing);
}

void main() {
  testWidgets('群主可以设置和取消管理员，agent 没有设管入口但带 AI 标签', (WidgetTester tester) async {
    final _Server server = _Server(me: 1);
    await _open(tester, server);

    expect(find.text('管理员'), findsOneWidget);
    expect(find.text('AI'), findsOneWidget);
    expect(_rowMenu('甲群主'), findsNothing);
    expect(find.byTooltip('成员操作'), findsNWidgets(3));

    await tester.tap(_rowMenu('丁机器人'));
    await tester.pumpAndSettle();
    expect(find.text('设为管理员'), findsNothing);
    expect(find.text('移除'), findsOneWidget);
    await tester.tapAt(Offset.zero);
    await tester.pumpAndSettle();

    await _tapMemberAction(tester, '丙成员', '设为管理员');
    expect(find.text('管理员'), findsNWidgets(2));

    await _tapMemberAction(tester, '乙管理', '取消管理员');
    expect(server.writes, <String>[
      'PUT /api/rooms/7/admins/3',
      'DELETE /api/rooms/7/admins/2',
    ]);
  });

  testWidgets('管理员只能移除普通成员和 agent，且需要二次确认', (WidgetTester tester) async {
    final _Server server = _Server(me: 2)..admins.add(3);
    await _open(tester, server);

    expect(find.byTooltip('成员操作'), findsOneWidget);
    await _tapMemberAction(tester, '丁机器人', '移除');
    expect(find.text('移除成员'), findsOneWidget);
    expect(server.writes, isEmpty);

    await tester.tap(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.widgetWithText(MoonButton, '移除'),
      ),
    );
    await tester.pumpAndSettle();
    expect(server.writes, <String>['DELETE /api/rooms/7/members/4']);
    expect(find.text('丁机器人'), findsNothing);
  });

  testWidgets('普通成员没有管理入口，邀请后提示等待审批', (WidgetTester tester) async {
    final _Server server = _Server(me: 3)..requests.add(11);
    await _open(tester, server);

    expect(find.byTooltip('成员操作'), findsNothing);
    expect(find.textContaining('待审批'), findsNothing);
    expect(find.text('你邀请的人需要群主或管理员同意后才能入群。'), findsOneWidget);
    await _invite(tester);
    expect(find.text('已提交，等群主或管理员同意后入群。'), findsWidgets);
    expect(find.text('戊好友'), findsNothing);
  });

  testWidgets('管理员邀请提示等群主同意，群主邀请直接入群', (WidgetTester tester) async {
    await _open(tester, _Server(me: 2));
    await _invite(tester);
    expect(find.text('已提交，等群主同意后入群。'), findsWidgets);

    await tester.pumpWidget(const SizedBox());
    await _open(tester, _Server(me: 1));
    await _invite(tester);
    expect(find.textContaining('已提交'), findsNothing);
    expect(find.text('戊好友'), findsOneWidget);
  });

  testWidgets('同意后对方出现在成员里，拒绝后不出现', (WidgetTester tester) async {
    for (final bool approve in <bool>[true, false]) {
      final _Server server = _Server(me: 2)..requests.add(11);
      await _open(tester, server);
      expect(find.text('待审批（1）'), findsOneWidget);
      expect(find.text('丙成员 邀请'), findsOneWidget);

      await tester.tap(find.text(approve ? '允许入群' : '不允许'));
      await tester.pumpAndSettle();
      expect(find.textContaining('待审批'), findsNothing);
      expect(find.text('己申请'), approve ? findsOneWidget : findsNothing);
      expect(server.writes, <String>[
        'POST /api/rooms/7/join-requests/11/${approve ? 'approve' : 'reject'}',
      ]);
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('别人先处理过时提示并清掉这一条', (WidgetTester tester) async {
    final _Server server = _Server(me: 1)
      ..requests.add(11)
      ..reviewConflict = true;
    await _open(tester, server);
    await tester.tap(find.text('允许入群'));
    await tester.pumpAndSettle();
    expect(find.text('状态已经变了，刷新后再试'), findsOneWidget);
    expect(find.textContaining('待审批'), findsNothing);
  });

  testWidgets('满员时不能同意，仍能拒绝', (WidgetTester tester) async {
    final _Server server = _Server(me: 1)
      ..requests.add(11)
      ..memberLimit = 4;
    await _open(tester, server);
    await tester.tap(find.text('允许入群'));
    await tester.pumpAndSettle();
    expect(server.writes, isEmpty);
    await tester.tap(find.text('不允许'));
    await tester.pumpAndSettle();
    expect(server.writes, hasLength(1));
  });

  testWidgets('轮询带来新的待审批与身份变化', (WidgetTester tester) async {
    final _Server server = _Server(me: 2);
    final AppState state = await _open(tester, server);
    server.requests.add(12);
    await state.loadRoomMemberCount(7);
    await tester.pumpAndSettle();
    expect(find.text('待审批（1）'), findsOneWidget);

    server.admins.clear();
    await state.loadRoomMemberCount(7);
    await tester.pumpAndSettle();
    expect(find.textContaining('待审批'), findsNothing);
    expect(find.byTooltip('成员操作'), findsNothing);
  });

  testWidgets('英文界面下部分邀请失败只翻译一次且正确渲染', (WidgetTester tester) async {
    final _Server server = _Server(me: 1)..failingInvites.add(6);
    await _open(tester, server, languageCode: 'en');

    await tester.tap(find.text('Invite'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('戊好友'));
    await tester.pump();
    await tester.tap(find.text('己申请'));
    await tester.pump();
    await tester.tap(
      find.descendant(
        of: find.byType(Dialog),
        matching: find.widgetWithText(MoonButton, 'Invite (2)'),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('Some invites failed:'), findsWidgets);
    expect(find.textContaining('Group is full'), findsWidgets);
    expect(find.text('Added 1 friend(s) to the group.'), findsOneWidget);
  });

  testWidgets('旧后端没有角色字段时保持原界面', (WidgetTester tester) async {
    final _Server server = _Server(me: 3, roles: false);
    await _open(tester, server);
    expect(find.text('邀请即入群，不需要对方同意。'), findsOneWidget);
    expect(find.text('管理员'), findsNothing);
    expect(find.byTooltip('成员操作'), findsNothing);
    await _invite(tester);
    expect(find.textContaining('已提交'), findsNothing);
    expect(find.text('戊好友'), findsOneWidget);
  });
}
