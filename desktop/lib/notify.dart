abstract interface class MessageNotifier {
  Future<void> show({required String title, required String body});

  /// One of the styles in `settings.dart`, or off.
  void setSound(String style);

  /// Percentage volume in `kMessageSoundVolumes`.
  void setSoundVolume(int volume);
}

class NoopNotifier implements MessageNotifier {
  const NoopNotifier();

  @override
  Future<void> show({required String title, required String body}) async {}

  @override
  void setSound(String style) {}

  @override
  void setSoundVolume(int volume) {}
}
