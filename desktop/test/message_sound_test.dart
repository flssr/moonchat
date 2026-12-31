import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:local_notifier/local_notifier.dart';
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/app.dart';
import 'package:mondchat/message_sound.dart';
import 'package:mondchat/notifier.dart';
import 'package:mondchat/notify.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/state/app_state.dart';

final String _bundled = <String>[
  Directory.current.path,
  'assets',
  'sounds',
].join(Platform.pathSeparator);

class _Heard implements MessageNotifier {
  final List<String> calls = <String>[];

  @override
  Future<void> show({required String title, required String body}) async {}

  @override
  void setSound(String style) => calls.add('set $style');

  @override
  void setSoundVolume(int volume) => calls.add('vol $volume');
}

void main() {
  final TestWidgetsFlutterBinding binding =
      TestWidgetsFlutterBinding.ensureInitialized();
  late List<String> played;
  late DateTime now;
  late bool quiet;
  late MessageSound sound;

  setUp(() {
    played = <String>[];
    now = DateTime(2026);
    quiet = false;
    sound = MessageSound(
      play: (String file) {
        played.add(file.split(Platform.pathSeparator).last);
        return true;
      },
      quiet: () => quiet,
      now: () => now,
      folder: _bundled,
    );
  });

  test('every style has its file', () {
    for (final String style in kMessageSounds) {
      sound.style = style;
      expect(sound.forMessage(), isTrue, reason: style);
      now = now.add(const Duration(seconds: 5));
    }
    expect(played, <String>[
      'bounce-message.wav',
      'bubble-message.wav',
      'pixel-message.wav',
    ]);
    sound.style = '../bounce';
    expect(sound.forMessage(), isFalse);
  });

  test('one sound for a burst, none when quiet or off', () {
    expect(sound.forMessage(), isTrue);
    now = now.add(const Duration(milliseconds: 1900));
    expect(sound.forMessage(), isTrue);
    expect(played, hasLength(1));
    now = now.add(const Duration(milliseconds: 200));
    sound.style = 'pixel';
    sound.forMessage();
    expect(played.last, 'pixel-message.wav');
    now = now.add(const Duration(seconds: 5));
    quiet = true;
    expect(sound.forMessage(), isTrue);
    quiet = false;
    sound.style = kMessageSoundOff;
    expect(sound.forMessage(), isTrue);
    expect(played, hasLength(2));
  });

  test('without its own sound Windows plays one', () {
    final MessageSound gone = MessageSound(
      play: (_) => throw StateError('no device'),
      quiet: () => false,
      folder: _bundled,
    );
    expect(gone.forMessage(), isFalse);
    expect(
      MessageSound(quiet: () => false, folder: 'gone').forMessage(),
      isFalse,
    );
  });

  test('the question to Windows whether it is quiet never fails', () {
    expect(
      () => MessageSound(play: (_) => true, folder: _bundled).forMessage(),
      returnsNormally,
    );
  }, skip: !Platform.isWindows);

  test('the notification is silent when the app plays the sound', () async {
    final List<Object?> silent = <Object?>[];
    const MethodChannel channel = MethodChannel('local_notifier');
    binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      MethodCall call,
    ) async {
      if (call.method == 'notify') {
        silent.add((call.arguments as Map<Object?, Object?>)['silent']);
      }
      return true;
    });
    addTearDown(
      () => binding.defaultBinaryMessenger.setMockMethodCallHandler(
        channel,
        null,
      ),
    );
    await localNotifier.setup(appName: 'test');
    await DesktopNotifier(sound: sound).show(title: 'a', body: 'b');
    await DesktopNotifier(
      sound: MessageSound(quiet: () => false, folder: 'gone'),
    ).show(title: 'a', body: 'b');
    expect(silent, <Object?>[true, false]);
  });

  test('the choice is saved, and nonsense becomes the default', () {
    const MoonSettings chosen = MoonSettings(messageSound: 'off');
    expect(
      MoonSettings.fromJson(<String, dynamic>{...chosen.toJson()}).messageSound,
      'off',
    );
    for (final Object? wrong in <Object?>[null, 3, 'moon']) {
      expect(
        MoonSettings.fromJson(<String, dynamic>{'message_sound': wrong})
            .messageSound,
        'bounce',
      );
    }
  });

  testWidgets('the saved choice reaches the notifier at the start', (
    WidgetTester tester,
  ) async {
    final _Heard heard = _Heard();
    final AppState state = AppState(
      api: ApiClient(baseUrl: 'http://mock.local'),
      notifier: heard,
    );
    await tester.pumpWidget(
      MondChatApp(
        state: state,
        settings: const MoonSettings(messageSound: 'bubble'),
      ),
    );
    expect(heard.calls, <String>['set bubble', 'vol 100']);
    await tester.pumpWidget(const SizedBox());
    state.dispose();
  });
}
