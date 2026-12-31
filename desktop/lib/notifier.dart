import 'package:local_notifier/local_notifier.dart';
import 'package:mondchat/message_sound.dart';
import 'package:mondchat/notify.dart';

/// Windows 桌面通知；初始化在 `main` 的 `localNotifier.setup`。
class DesktopNotifier implements MessageNotifier {
  DesktopNotifier({MessageSound? sound}) : _sound = sound ?? MessageSound();

  final MessageSound _sound;

  @override
  Future<void> show({required String title, required String body}) async {
    try {
      // Either the app's own sound or that of Windows, never both.
      final bool silent = _sound.forMessage();
      await LocalNotification(title: title, body: body, silent: silent).show();
    } catch (_) {
      // 通知失败不能影响收消息。
    }
  }

  @override
  void setSound(String style) => _sound.style = style;

  @override
  void setSoundVolume(int volume) => _sound.volume = volume;
}
