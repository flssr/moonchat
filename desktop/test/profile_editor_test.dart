import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/home_shell.dart';

http.Response _json(Object? body, [int status = 200]) => http.Response(
  jsonEncode(body),
  status,
  headers: <String, String>{'content-type': 'application/json; charset=utf-8'},
);

/// 资料接口契约：`GET /api/accounts/me` 回填，`PUT` 全量提交三个字段。
MockClient _biz({
  bool echoProfileFields = true,
  Map<String, Object?>? lastPut,
  String name = '阿月',
  String gender = 'private',
  String? birthday,
  int failGetTimes = 0,
  int accountId = 1,
  String accountType = 'human',
  String? avatar,
}) {
  int gets = 0;
  String? currentAvatar = avatar;
  return MockClient((http.Request req) async {
    final String path = req.url.path;
    if (req.method == 'GET' && path == '/api/accounts/me') {
      gets++;
      if (gets <= failGetTimes) {
        return _json(<String, Object?>{
          'code': 'upstream_unavailable',
          'message': 'boom',
        }, 503);
      }
      return _json(<String, Object?>{
        'account_id': accountId,
        'display_name': name,
        'gender': gender,
        'birthday': birthday,
        'avatar': currentAvatar,
        'updated_at': '2026-11-12T00:00:00Z',
      });
    }
    if (req.method == 'POST' &&
        path == '/api/accounts/me/avatar/upload-ticket') {
      return _json(<String, Object?>{
        'object_key': 'avatars/$accountId/${'a' * 64}.webp',
        'already_exists': true,
      });
    }
    if (req.method == 'PUT' && path == '/api/accounts/me/avatar') {
      final Map<String, dynamic> body =
          jsonDecode(req.body) as Map<String, dynamic>;
      currentAvatar = body['avatar'] as String?;
      return _json(<String, Object?>{'avatar': currentAvatar});
    }
    if (req.method == 'PUT' && path == '/api/accounts/me') {
      final Map<String, dynamic> body =
          jsonDecode(req.body) as Map<String, dynamic>;
      lastPut?.addAll(body);
      if (!echoProfileFields) {
        return _json(<String, Object?>{
          'account_id': accountId,
          'display_name': body['display_name'],
          'updated_at': '2026-11-12T00:00:00Z',
        });
      }
      return _json(<String, Object?>{
        'account_id': accountId,
        'display_name': body['display_name'],
        'gender': body['gender'],
        'birthday': body['birthday'],
        'avatar': currentAvatar,
        'updated_at': '2026-11-12T00:00:00Z',
      });
    }
    if (req.method == 'GET' && path == '/api/accounts/mine') {
      return _json(<String, Object?>{
        'items': <Object?>[
          <String, Object?>{
            'account_id': accountId,
            'type': accountType,
            'display_name': name,
            'avatar': currentAvatar,
          },
        ],
      });
    }
    if (req.method == 'GET' &&
        (path == '/api/friendships' || path == '/api/rooms')) {
      return _json(<String, Object?>{'items': <Object?>[]});
    }
    return http.Response('{}', 404);
  });
}

AppState _state(
  MockClient client, {
  int accountId = 1,
  String accountType = 'human',
  String displayName = '阿月',
}) {
  final Account account = Account(
    accountId: accountId,
    type: accountType,
    displayName: displayName,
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

Future<void> _openEditor(WidgetTester tester) async {
  await tester.tap(find.byTooltip('个人资料'));
  await tester.pumpAndSettle();
}

Future<void> _tapSave(WidgetTester tester) async {
  // 800×600 的测试视口里保存按钮在折叠线以下，先滚进来再点。
  await tester.ensureVisible(find.text('保存'));
  await tester.pumpAndSettle();
  await tester.tap(find.text('保存'));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('打开资料编辑先用 GET 回填，保存用 PUT 全量提交', (WidgetTester tester) async {
    final Map<String, Object?> put = <String, Object?>{};
    final AppState state = _state(
      _biz(lastPut: put, gender: 'female', birthday: '1998-06-15'),
    );
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    expect(find.text('个人资料'), findsOneWidget);
    expect(find.text('昵称'), findsOneWidget);
    expect(find.text('生日'), findsOneWidget);
    expect(find.text('星座'), findsOneWidget);
    expect(find.text('1998年6月15日'), findsOneWidget);
    expect(find.text('双子座'), findsOneWidget);

    await tester.enterText(find.byType(TextField).first, '新名字');
    await tester.ensureVisible(find.text('女'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('女'));
    await tester.pump();
    await _tapSave(tester);

    expect(find.text('个人资料'), findsNothing);
    expect(state.account!.displayName, '新名字');
    expect(state.account!.gender, 'female');
    expect(state.account!.birthday, DateTime(1998, 6, 15));
    expect(put['display_name'], '新名字');
    expect(put['gender'], 'female');
    expect(put['birthday'], '1998-06-15');
  });

  testWidgets('昵称为空时不发请求', (WidgetTester tester) async {
    final Map<String, Object?> put = <String, Object?>{};
    final AppState state = _state(_biz(lastPut: put));
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.enterText(find.byType(TextField).first, '   ');
    await _tapSave(tester);

    expect(find.text('昵称 1–20 字'), findsOneWidget);
    expect(put, isEmpty);
  });

  testWidgets('选生日后星座跟着算出来并原样发出', (WidgetTester tester) async {
    final Map<String, Object?> put = <String, Object?>{};
    final AppState state = _state(_biz(lastPut: put));
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.ensureVisible(find.text('选择生日'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('选择生日'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('20'));
    await tester.pump();
    await tester.tap(find.text('确定'));
    await tester.pumpAndSettle();

    expect(find.text('2000年1月20日'), findsOneWidget);
    expect(find.text('水瓶座'), findsOneWidget);

    await _tapSave(tester);
    expect(put['birthday'], '2000-01-20');
    expect(state.account!.birthday, DateTime(2000, 1, 20));
  });

  testWidgets('清空生日时 PUT 明确发 null', (WidgetTester tester) async {
    final Map<String, Object?> put = <String, Object?>{};
    final AppState state = _state(
      _biz(lastPut: put, gender: 'female', birthday: '1998-06-15'),
    );
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.ensureVisible(find.text('清除'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('清除'));
    await tester.pump();
    await _tapSave(tester);

    expect(put.containsKey('birthday'), isTrue);
    expect(put['birthday'], isNull);
    expect(state.account!.birthday, isNull);
  });

  testWidgets('资料加载失败时显示错误，重试后能回填', (WidgetTester tester) async {
    final AppState state = _state(_biz(failGetTimes: 1, gender: 'female'));
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    expect(find.text('服务暂时不可用，请重试'), findsOneWidget);
    expect(find.text('昵称'), findsNothing);

    await tester.tap(find.text('重试'));
    await tester.pumpAndSettle();
    expect(find.text('昵称'), findsOneWidget);
    expect(find.text('女'), findsOneWidget);
  });

  testWidgets('默认头像可选中，点一下立刻保存', (WidgetTester tester) async {
    final AppState state = _state(_biz());
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    expect(find.bySemanticsLabel('头像 1'), findsOneWidget);
    await tester.tap(find.bySemanticsLabel('头像 1'));
    await tester.pumpAndSettle();

    expect(state.avatarOf(1), 'avatars/builtin/human-1.webp');
    // 只有当前选中的那格带对勾。
    expect(find.byIcon(Icons.check), findsOneWidget);
  });

  testWidgets('agent 账号资料页同样显示上传入口、自己的三张默认头像和已保存的自定义头像', (
    WidgetTester tester,
  ) async {
    const int agentId = 100000003;
    final String uploadedKey = 'avatars/$agentId/${'b' * 64}.webp';
    final AppState state = _state(
      _biz(
        accountId: agentId,
        accountType: 'agent',
        name: '小助手',
        avatar: uploadedKey,
      ),
      accountId: agentId,
      accountType: 'agent',
      displayName: '小助手',
    );
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    expect(find.text('上传图片'), findsOneWidget);
    expect(find.text('选择图片'), findsOneWidget);
    expect(find.text('agent 账号只使用内置头像。'), findsNothing);
    expect(find.bySemanticsLabel('头像 3'), findsOneWidget);
    expect(find.bySemanticsLabel('头像 4'), findsNothing);
    expect(state.avatarOf(agentId), uploadedKey);

    await tester.ensureVisible(find.bySemanticsLabel('头像 2'));
    await tester.tap(find.bySemanticsLabel('头像 2'));
    await tester.pumpAndSettle();
    expect(state.avatarOf(agentId), 'avatars/builtin/agent-2.webp');
  });

  testWidgets('PUT 没回显 gender 时保存失败并保留旧值', (WidgetTester tester) async {
    final AppState state = _state(_biz(echoProfileFields: false));
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.enterText(find.byType(TextField).first, '新名字');
    await _tapSave(tester);

    expect(find.text('个人资料'), findsOneWidget);
    expect(find.text('服务暂时不可用，请重试'), findsOneWidget);
    expect(state.account!.displayName, '阿月');
  });

  const MethodChannel fileSelectorChannel = MethodChannel(
    'plugins.flutter.io/file_selector',
  );

  testWidgets('选图器抛非 ApiException 时给通用兜底，不卡忙态', (WidgetTester tester) async {
    final AppState state = _state(_biz());
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.ensureVisible(find.text('选择图片'));
    await tester.pumpAndSettle();
    // 选图器通道抛非 ApiException（真机上 file_selector 原生失败即走这条路）。
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      fileSelectorChannel,
      (MethodCall call) async => throw PlatformException(code: 'unavailable'),
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        fileSelectorChannel,
        null,
      ),
    );
    await tester.tap(find.text('选择图片'));
    await tester.pumpAndSettle();

    expect(find.text('操作失败，请重试', skipOffstage: false), findsOneWidget);
    // _busy 已复位：按钮上不再挂转圈，可以重新选图。
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });

  testWidgets('阶段置位后读文件失败：兜底文案顶上，压缩阶段不卡死', (WidgetTester tester) async {
    final AppState state = _state(_biz());
    addTearDown(state.dispose);
    await _pumpShell(tester, state);

    await _openEditor(tester);
    await tester.ensureVisible(find.text('选择图片'));
    await tester.pumpAndSettle();
    // 选图成功、文件却读不出来（被删/被移走）：readAsBytes 抛 FileSystemException，
    // 此时「正在压缩图片」已经置位，回归点就在阶段是否被清掉。
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      fileSelectorChannel,
      (MethodCall call) async => <String>[r'C:\mondchat-test\missing-file.png'],
    );
    addTearDown(
      () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        fileSelectorChannel,
        null,
      ),
    );
    // 真实文件 IO 只能在 runAsync 里完成。
    await tester.runAsync(() async {
      await tester.tap(find.text('选择图片'));
      await Future<void>.delayed(const Duration(milliseconds: 500));
    });
    await tester.pumpAndSettle();

    expect(find.text('操作失败，请重试', skipOffstage: false), findsOneWidget);
    expect(find.text('正在压缩图片', skipOffstage: false), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);
  });

  testWidgets('选图后先裁剪：取消不留预览，完成后才出现待应用的头像', (WidgetTester tester) async {
    final Directory dir = Directory.systemTemp.createTempSync('avatar-crop');
    addTearDown(() => dir.deleteSync(recursive: true));
    final File photo = File('${dir.path}/photo.png')
      ..writeAsBytesSync(img.encodePng(img.Image(width: 400, height: 200)));
    const MethodChannel channel = MethodChannel(
      'plugins.flutter.io/file_selector',
    );
    final TestDefaultBinaryMessenger messenger =
        tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      channel,
      (MethodCall call) async => <String>[photo.path],
    );
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));

    Future<void> waitFor(Finder finder) async {
      for (int i = 0; i < 200 && finder.evaluate().isEmpty; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
      }
      expect(finder, findsOneWidget);
    }

    final AppState state = _state(_biz());
    addTearDown(state.dispose);
    await _pumpShell(tester, state);
    await _openEditor(tester);

    expect(find.text('更换头像'), findsNothing);
    await tester.ensureVisible(find.text('选择图片'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('选择图片'));
    await waitFor(find.text('裁剪头像'));
    // The busy spinner behind the dialog never settles.
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('取消').last);
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pumpAndSettle();
    expect(find.text('裁剪头像'), findsNothing);
    expect(find.text('应用头像'), findsNothing);

    await tester.ensureVisible(find.text('选择图片'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('选择图片'));
    await waitFor(find.text('完成裁剪'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.text('完成裁剪'));
    await waitFor(find.text('应用头像'));
    expect(find.text('上传预览，尚未保存'), findsOneWidget);
    expect(state.avatarOf(1), isNull);

    // Clicking Save with a pending cropped avatar uploads it automatically instead of discarding.
    await _tapSave(tester);
    expect(find.text('个人资料'), findsNothing);
    expect(state.avatarOf(1), 'avatars/1/${'a' * 64}.webp');
  });
}
