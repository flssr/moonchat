import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/account_view.dart';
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

AppState _state(int agentCount) {
  const Account human = Account(
    accountId: 1,
    type: 'human',
    displayName: 'Regen',
  );
  return AppState(
      api: ApiClient(
        baseUrl: 'http://mock.local',
        client: MockClient((_) async => http.Response('{}', 404)),
      ),
      store: _MemoryStore(),
    )
    ..loginToken = 'jwt'
    ..account = human
    ..accounts = <Account>[
      human,
      for (int i = 0; i < agentCount; i++)
        Account(accountId: 100 + i, type: 'agent', displayName: 'bot $i'),
    ];
}

Widget _page(AppState state) => MaterialApp(
  theme: buildMoonTheme(Brightness.light),
  locale: const Locale('zh', 'CN'),
  supportedLocales: const <Locale>[Locale('zh', 'CN')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: Scaffold(body: AccountView(state: state, narrow: false)),
);

MoonButton _createButton(WidgetTester tester) =>
    tester.widget<MoonButton>(find.widgetWithText(MoonButton, '创建'));

void main() {
  testWidgets('已有四个 agent：创建按钮置灰并提示上限', (WidgetTester tester) async {
    final AppState state = _state(4);
    addTearDown(state.dispose);

    await tester.pumpWidget(_page(state));

    expect(find.text('已达到 4 个 agent 上限，删除一个后才能继续创建。'), findsOneWidget);
    expect(_createButton(tester).onPressed, isNull);
  });

  testWidgets('不足四个 agent：按钮可用并显示当前数量', (WidgetTester tester) async {
    final AppState state = _state(3);
    addTearDown(state.dispose);

    await tester.pumpWidget(_page(state));

    expect(find.text('每个真人账号最多创建 4 个 agent 账号（当前 3/4）。'), findsOneWidget);
    expect(_createButton(tester).onPressed, isNotNull);
    expect(state.accounts.where((Account a) => a.isAgent).length, 3);
  });
}
