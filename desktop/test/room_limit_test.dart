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

http.Response _json(Object? body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

AppState _state(MockClient client) {
  const Account account = Account(
    accountId: 1,
    type: 'human',
    displayName: '阿月',
  );
  return AppState(
      api: ApiClient(baseUrl: 'http://mock.local', client: client),
    )
    ..loginToken = 'login-jwt'
    ..identityToken = 'login-jwt'
    ..phase = AuthPhase.ready
    ..account = account
    ..accounts = <Account>[account]
    ..rooms = <Room>[
      Room(roomId: 7, name: '满员群', ownerAccountId: 2, joinedAt: null),
    ]
    ..activeConversationKey = 'room:7';
}

MockClient _room({required int memberCount}) =>
    MockClient((http.Request req) async {
      switch (req.url.path) {
        case '/api/rooms/7':
          return _json(<String, Object?>{
            'room_id': 7,
            'name': '满员群',
            'description': null,
            'owner_account_id': 2,
            'member_count': memberCount,
            'member_limit': 200,
            'created_at': '2026-12-09T00:00:00Z',
          });
        case '/api/rooms/7/members':
          return _json(<String, Object?>{
            'items': <Object?>[
              <String, Object?>{
                'account_id': 2,
                'display_name': '群主',
                'is_friend': false,
                'joined_at': '2026-12-09T00:00:00Z',
              },
            ],
            'page': 1,
            'size': 50,
            'total': memberCount,
          });
        case '/api/rooms/7/member-count':
          return _json(<String, Object?>{'member_count': memberCount});
        default:
          return http.Response('{}', 404);
      }
    });

Future<void> _pump(WidgetTester tester, AppState state) async {
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      locale: const Locale('zh', 'CN'),
      supportedLocales: const <Locale>[Locale('zh', 'CN')],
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
}

void main() {
  testWidgets('群满时显示当前/上限并禁用邀请入口', (WidgetTester tester) async {
    final AppState state = _state(_room(memberCount: 200));
    addTearDown(state.dispose);

    await _pump(tester, state);

    expect(find.textContaining('200/200'), findsOneWidget);
    expect(find.text('群已满 200 人'), findsOneWidget);

    // 入口已禁用：点击不会打开好友选择弹窗。
    await tester.tap(find.text('邀请'));
    await tester.pumpAndSettle();
    expect(find.text('选择好友'), findsNothing);
  });

  testWidgets('未满员不显示满员提示，邀请入口保留', (WidgetTester tester) async {
    final AppState state = _state(_room(memberCount: 12));
    addTearDown(state.dispose);

    await _pump(tester, state);

    expect(find.textContaining('12/200'), findsOneWidget);
    expect(find.textContaining('群已满'), findsNothing);
  });
}
