import 'dart:io';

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
import 'package:mondchat/video_call.dart';

const Account _me = Account(accountId: 1, type: 'human', displayName: '阿月');
const Account _ai = Account(accountId: 5, type: 'agent', displayName: '小满');

Friendship _friend(int id, String name) => Friendship(
  peerAccountId: id,
  displayName: name,
  status: 'accepted',
  incoming: false,
  requestedAt: null,
);

AppState _state(String conversation, {String aiName = '小满'}) =>
    AppState(
        api: ApiClient(
          baseUrl: 'http://mock.local',
          client: MockClient((_) async => http.Response('{}', 404)),
        ),
      )
      ..loginToken = 'login-jwt'
      ..identityToken = 'login-jwt'
      ..phase = AuthPhase.ready
      ..account = _me
      ..accounts = <Account>[_me, _ai]
      ..friends = <Friendship>[_friend(5, aiName), _friend(6, '真人')]
      ..rooms = <Room>[
        const Room(roomId: 7, name: '群', ownerAccountId: 1, joinedAt: null),
      ]
      ..activeConversationKey = conversation;

Future<void> _pump(
  WidgetTester tester,
  AppState state,
  VideoCallLauncher launcher, {
  double width = 700,
}) async {
  addTearDown(state.dispose);
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      locale: const Locale('zh', 'CN'),
      supportedLocales: const <Locale>[Locale('zh', 'CN')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      home: Scaffold(
        body: Align(
          alignment: Alignment.topLeft,
          child: SizedBox(
            width: width,
            child: MessagesView(
              state: state,
              showList: false,
              showInfo: false,
              videoCall: launcher,
            ),
          ),
        ),
      ),
    ),
  );
  await tester.pump(const Duration(milliseconds: 10));
}

void main() {
  final Finder button = find.byTooltip('视频通话');
  final Finder voiceButton = find.byTooltip('语音通话');
  // Any existing file stands in for the call program.
  final String program = File('pubspec.yaml').absolute.path;

  testWidgets('own AI: shown, and starts with both ids as separate arguments', (
    WidgetTester tester,
  ) async {
    final List<List<String>> started = <List<String>>[];
    await _pump(
      tester,
      _state('dm:5'),
      VideoCallLauncher(
        program: program,
        start: (String exe, List<String> args) async {
          started.add(<String>[exe, ...args]);
          return (exitCode: Future<int>.value(0));
        },
      ),
    );
    await tester.tap(button);
    await tester.pump();
    expect(find.text('正在打开视频通话…'), findsOneWidget);
    expect(started.single.first, 'powershell.exe');
    expect(started.single.sublist(started.single.indexOf('-File')), <String>[
      '-File',
      program,
      '-Agent',
      '5',
      '-User',
      '1',
    ]);

    await tester.tap(voiceButton);
    await tester.pump();
    expect(started.last.sublist(started.last.indexOf('-User')), <String>[
      '-User',
      '1',
      '-Voice',
    ]);
    // The time of the second message only begins once the first has gone.
    await tester.pumpAndSettle();
    expect(find.text('正在打开语音通话…'), findsOneWidget);
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();
    expect(find.text('正在打开语音通话…'), findsNothing);
  });

  testWidgets('hidden for a human, a group, or a build without the program', (
    WidgetTester tester,
  ) async {
    await _pump(tester, _state('dm:6'), VideoCallLauncher(program: program));
    expect(button, findsNothing);
    expect(voiceButton, findsNothing);
    await _pump(tester, _state('room:7'), VideoCallLauncher(program: program));
    expect(button, findsNothing);
    await _pump(tester, _state('dm:5'), const VideoCallLauncher(program: ''));
    expect(button, findsNothing);
  });

  testWidgets('says so when the program is missing', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _state('dm:5'),
      const VideoCallLauncher(program: 'missing/host.ps1'),
    );
    await tester.tap(button);
    await tester.pumpAndSettle(const Duration(milliseconds: 100));
    expect(find.text('视频通话没能打开'), findsOneWidget);
  });

  testWidgets('says so when the program ends with an error', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _state('dm:5'),
      VideoCallLauncher(
        program: program,
        start: (_, _) async => (exitCode: Future<int>.value(1)),
      ),
    );
    await tester.tap(button);
    await tester.pumpAndSettle(const Duration(milliseconds: 100));
    expect(find.text('视频通话没能打开'), findsOneWidget);
  });

  // Checking the arguments alone once hid that PowerShell never ran the script.
  test('the program really runs', () async {
    final Directory folder = Directory.systemTemp.createTempSync('视频 通话');
    addTearDown(() => folder.deleteSync(recursive: true));
    final File script = File('${folder.path}/host.ps1')
      ..writeAsStringSync(
        r'param([long]$Agent, [long]$User, [switch]$Voice) '
        r'[IO.File]::WriteAllText("$PSScriptRoot\ran", "$Agent $User $Voice"); '
        r'exit [int]($Agent -ne 5)',
      );
    final VideoCallLauncher launcher = VideoCallLauncher(program: script.path);
    expect(await (await launcher.call(agentId: 5, userId: 1)).opened, isTrue);
    expect(File('${folder.path}/ran').readAsStringSync(), '5 1 False');
    expect(
      await (await launcher.call(agentId: 5, userId: 1, voice: true)).opened,
      isTrue,
    );
    expect(File('${folder.path}/ran').readAsStringSync(), '5 1 True');
    expect(await (await launcher.call(agentId: 6, userId: 1)).opened, isFalse);
  }, skip: !Platform.isWindows);

  testWidgets('a long name truncates instead of pushing the button out', (
    WidgetTester tester,
  ) async {
    await _pump(
      tester,
      _state('dm:5', aiName: '很长的名字' * 20),
      VideoCallLauncher(program: program),
      width: 420,
    );
    expect(tester.takeException(), isNull);
    expect(tester.getRect(button).right, lessThanOrEqualTo(420));
    expect(
      tester.getRect(voiceButton).right,
      lessThanOrEqualTo(tester.getRect(button).left),
    );
  });
}
