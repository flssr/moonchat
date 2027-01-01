import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mondchat/call_sounds.dart';
import 'package:mondchat/i18n/moon_strings.dart';
import 'package:mondchat/sound_preview.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/settings_dialog.dart';
import 'package:mondchat/video_call.dart';

/// One second of silence but for a single loud sample.
Uint8List _wave() {
  final ByteData data = ByteData(44 + 200)
    ..setUint32(28, 200, Endian.little)
    ..setInt16(44, -20000, Endian.little);
  return data.buffer.asUint8List();
}

void main() {
  late Directory folder;
  late CallSoundsFile file;
  late List<Uint8List?> played;

  File json() => File('${folder.path}${Platform.pathSeparator}sounds.json');

  setUp(() {
    folder = Directory.systemTemp.createTempSync('call-sounds');
    Directory('${folder.path}${Platform.pathSeparator}sounds').createSync();
    file = CallSoundsFile(folder.path);
    for (final String style in <String>['bounce', 'bubble', 'pixel']) {
      for (final String kind in <String>['ring', 'wait']) {
        File(file.wav('$style-$kind')).writeAsBytesSync(_wave());
      }
    }
    played = <Uint8List?>[];
  });
  tearDown(() => folder.deleteSync(recursive: true));

  test('missing, damaged or nonsense becomes the default', () {
    void isDefault() => expect(file.load().toJson(), <String, Object?>{
      'ring': 'bounce',
      'wait': 'bounce',
      'volume': 70,
    });
    isDefault();
    for (final String text in <String>[
      '',
      '{"ring":"pix',
      '[1]',
      '{"ring":3,"wait":"../x","volume":"loud"}',
    ]) {
      json().writeAsStringSync(text);
      isDefault();
    }
    json().writeAsStringSync('{"ring":"off","wait":"moon","volume":900}');
    expect(file.load().toJson(), <String, Object?>{
      'ring': 'off',
      'wait': 'bounce',
      'volume': 100,
    });
  });

  test('saves whole files only, and says when it cannot', () {
    expect(file.save(const CallSounds(ring: 'pixel', volume: 40)), isTrue);
    expect(file.save(const CallSounds(ring: 'bubble', wait: 'off')), isTrue);
    expect(jsonDecode(json().readAsStringSync()), <String, Object?>{
      'ring': 'bubble',
      'wait': 'off',
      'volume': 70,
    });
    expect(folder.listSync().whereType<File>(), hasLength(1));
    expect(
      CallSoundsFile('${folder.path}${Platform.pathSeparator}gone')
          .save(const CallSounds()),
      isFalse,
    );
  });

  test('lies beside the call program, and nowhere without one', () {
    expect(
      CallSoundsFile.ofProgram(const VideoCallLauncher(program: '')),
      isNull,
    );
    final String script = <String>[
      folder.path,
      'host',
      'host.ps1',
    ].join(Platform.pathSeparator);
    expect(
      CallSoundsFile.ofProgram(VideoCallLauncher(program: script))!.folder,
      folder.path,
    );
  });

  test('as loud as the call program, and as long as the file', () {
    int first(int volume) =>
        ByteData.sublistView(quieter(_wave(), volume))
            .getInt16(44, Endian.little);
    expect(<int>[first(100), first(50), first(0)], <int>[-20000, -5000, 0]);
    expect(lengthOf(_wave()), const Duration(seconds: 1));
  });

  Future<void> open(
    WidgetTester tester, {
    required List<Object> seen,
    CallSoundsFile? calls,
    Size size = const Size(1000, 1600),
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildMoonTheme(Brightness.light),
        locale: const Locale('zh', 'CN'),
        supportedLocales: const <Locale>[Locale('zh', 'CN')],
        localizationsDelegates: GlobalMaterialLocalizations.delegates,
        home: Builder(
          builder: (BuildContext context) => TextButton(
            onPressed: () => showSettingsDialog(
              context,
              textScale: 1,
              themeMode: ThemeMode.light,
              onThemeModeChanged: (_) {},
              onTextScaleChanged: (_) {},
              onLanguageChanged: (_) {},
              onNotifyChanged: seen.add,
              onMessageSoundChanged: seen.add,
              callSounds: calls,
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
  }

  Finder choice(String key, String label) => find.descendant(
    of: find.byKey(ValueKey<String>(key)),
    matching: find.text(label),
  );
  Finder listen(String key) => find.byKey(ValueKey<String>('$key-sound-try'));
  bool canListen(WidgetTester tester, String key) =>
      tester.widget<IconButton>(listen(key)).onPressed != null;

  testWidgets('message sound follows the notifications', (
    WidgetTester tester,
  ) async {
    final List<Object> seen = <Object>[];
    await open(tester, seen: seen);
    expect(find.text('来电铃声'), findsNothing);
    await tester.tap(choice('message-sound', '像素'));
    await tester.pump();
    await tester.tap(choice('message-sound', '静音'));
    await tester.pump();
    expect(canListen(tester, 'message'), isFalse);
    await tester.tap(choice('message-sound', '泡泡'));
    await tester.pump();
    expect(canListen(tester, 'message'), isTrue);
    await tester.tap(find.byKey(const ValueKey<String>('settings-notify')));
    await tester.pump();
    await tester.tap(choice('message-sound', '蹦蹦'), warnIfMissed: false);
    expect(seen, <Object>['pixel', 'off', 'bubble', false]);
    expect(canListen(tester, 'message'), isFalse);
    await tester.pumpAndSettle();
  });

  testWidgets('call sounds are kept for the call program', (
    WidgetTester tester,
  ) async {
    await open(tester, seen: <Object>[], calls: file);
    await tester.tap(choice('ring-sound', '像素'));
    await tester.tap(choice('wait-sound', '泡泡'));
    await tester.tap(choice('call-volume', '高'));
    await tester.pump();
    expect(file.load().toJson(), <String, Object?>{
      'ring': 'pixel',
      'wait': 'bubble',
      'volume': 100,
    });
    await tester.tap(choice('ring-sound', '静音'));
    await tester.tap(choice('wait-sound', '静音'));
    await tester.pump();
    expect(canListen(tester, 'ring'), isFalse);
    await tester.tap(choice('call-volume', '低'), warnIfMissed: false);
    expect(file.load().volume, 100);
    await tester.pumpAndSettle();
  });

  testWidgets('one sound at a time, none after leaving', (
    WidgetTester tester,
  ) async {
    await open(tester, seen: <Object>[], calls: file);
    await tester.tap(listen('ring'));
    await tester.pump();
    expect(find.byIcon(Icons.stop_rounded), findsOneWidget);
    await tester.tap(listen('wait'));
    await tester.pump();
    expect(find.byIcon(Icons.stop_rounded), findsOneWidget);
    expect(played.map((Uint8List? w) => w != null), <bool>[true, false, true]);
    await tester.pump(const Duration(milliseconds: 1100));
    expect(find.byIcon(Icons.stop_rounded), findsNothing);
    await tester.tap(listen('ring'));
    await tester.pump();
    await tester.tap(find.byTooltip('关闭'));
    await tester.pumpAndSettle();
    expect(played.last, isNull);
  });

  testWidgets('says when saving or playing fails', (WidgetTester tester) async {
    await open(
      tester,
      seen: <Object>[],
      calls: CallSoundsFile('${folder.path}${Platform.pathSeparator}gone'),
    );
    await tester.tap(choice('ring-sound', '像素'));
    await tester.pump();
    expect(find.text('操作失败，请重试'), findsOneWidget);
    await tester.tap(listen('ring'));
    await tester.pump();
    expect(find.text('这个声音放不出来'), findsOneWidget);
    await tester.pumpAndSettle();
  });

  testWidgets('usable by keyboard, and in a narrow window', (
    WidgetTester tester,
  ) async {
    await open(
      tester,
      seen: <Object>[],
      calls: file,
      size: const Size(360, 640),
    );
    final Finder pixel = choice('ring-sound', '像素');
    for (
      int i = 0;
      i < 40 && !Focus.of(tester.element(pixel)).hasPrimaryFocus;
      i++
    ) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pumpAndSettle();
    }
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await tester.pumpAndSettle();
    expect(file.load().ring, 'pixel');
  });

  test('every text is translated', () {
    for (final (String code, String _) in kMoonLanguages) {
      for (final String text in <String>['静音', '低', '通知与声音', '外观']) {
        expect(moonHasText(code, text), isTrue, reason: '$code $text');
      }
    }
  });

  // For host/ring-check.mjs and host/dial-check.mjs of the call program: what a user would
  // leave there with the controls.
  final String? out = Platform.environment['MONDCHAT_SOUNDS_OUT'];
  testWidgets('writes for the check of the call program', (
    WidgetTester tester,
  ) async {
    await open(tester, seen: <Object>[], calls: CallSoundsFile(out!));
    await tester.tap(choice('ring-sound', '像素'));
    await tester.tap(choice('wait-sound', '像素'));
    await tester.tap(choice('call-volume', '高'));
    await tester.pumpAndSettle();
  }, skip: out == null);
}
