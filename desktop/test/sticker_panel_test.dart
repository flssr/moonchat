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
import 'package:mondchat/ui/sticker_panel.dart';

http.Response _json(Object? body) => http.Response(
  jsonEncode(body),
  200,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

const String _stickerId = '11111111-2222-3333-4444-555555555555';

AppState _state(MockClient client) {
  final Account account = Account(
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
    ..accounts = <Account>[account];
}

MockClient _packs({bool withSticker = true}) =>
    MockClient((http.Request req) async {
      if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
        return _json(<String, Object?>{
          'items': <Object?>[
            <String, Object?>{
              'pack_id': 7,
              'name': '日常',
              'created_at': '2026-12-09T00:00:00Z',
              'stickers': withSticker
                  ? <Object?>[
                      <String, Object?>{
                        'sticker_id': _stickerId,
                        'content_type': 'image/gif',
                        'size_bytes': 3,
                        'created_at': '2026-12-09T00:00:00Z',
                      },
                    ]
                  : <Object?>[],
            },
          ],
        });
      }
      return http.Response('{}', 404);
    });

Widget _app(Widget child) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: child),
);

void main() {
  testWidgets('表情面板列出表情包，点表情把 sticker_id 交给发送方', (WidgetTester tester) async {
    final AppState state = _state(_packs());
    addTearDown(state.dispose);
    String? sent;

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showStickerPanel(
              context,
              state,
              onSend: (String id) async => sent = id,
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('日常'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey<String>('sticker-$_stickerId')));
    await tester.pumpAndSettle();

    expect(sent, _stickerId);
  });

  testWidgets('没有表情包时给出去管理的空态', (WidgetTester tester) async {
    final AppState state = _state(
      MockClient(
        (http.Request req) async =>
            _json(<String, Object?>{'items': <Object?>[]}),
      ),
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () =>
                showStickerPanel(context, state, onSend: (String _) async {}),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('还没有表情包'), findsOneWidget);
    expect(find.text('去管理'), findsOneWidget);
  });

  testWidgets('管理面板能新建表情包', (WidgetTester tester) async {
    bool created = false;
    final AppState state = _state(
      MockClient((http.Request req) async {
        if (req.method == 'POST' && req.url.path == '/api/sticker-packs') {
          created = true;
          return _json(<String, Object?>{
            'pack_id': 9,
            'name': '新包',
            'created_at': '2026-12-09T00:00:00Z',
            'stickers': <Object?>[],
          });
        }
        if (req.method == 'GET' && req.url.path == '/api/sticker-packs') {
          return _json(<String, Object?>{
            'items': created
                ? <Object?>[
                    <String, Object?>{
                      'pack_id': 9,
                      'name': '新包',
                      'created_at': '2026-12-09T00:00:00Z',
                      'stickers': <Object?>[],
                    },
                  ]
                : <Object?>[],
          });
        }
        return http.Response('{}', 404);
      }),
    );
    addTearDown(state.dispose);

    await tester.pumpWidget(
      _app(
        Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showDialog<void>(
              context: context,
              builder: (_) => StickerManagerDialog(state: state),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('新建表情包'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '新包');
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(find.text('新包'), findsOneWidget);
  });
}
