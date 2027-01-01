import 'package:flutter/material.dart';

import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../theme.dart';
import '../../video_call.dart';

/// Entry for video or, with [voice], voice calls in the header of a private chat with one of the user's own AIs.
class VideoCallButton extends StatelessWidget {
  const VideoCallButton({
    super.key,
    required this.state,
    required this.conversation,
    this.launcher = const VideoCallLauncher(),
    this.voice = false,
  });

  final AppState state;
  final Conversation conversation;
  final VideoCallLauncher launcher;
  final bool voice;

  /// Profiles carry no account type, so only the user's own agents are recognizable; they
  /// are also the only ones a Jadekaninchen on this computer can hold memories for.
  bool get _callable =>
      launcher.available &&
      !conversation.isRoom &&
      state.accounts.any(
        (Account a) => a.isAgent && a.accountId == conversation.targetId,
      );

  Future<void> _start(BuildContext context) async {
    final int? userId = state.account?.accountId;
    final ScaffoldMessengerState messenger = ScaffoldMessenger.of(context);
    final MoonPalette p = context.moon;
    final String opening = context.tr(voice ? '正在打开语音通话…' : '正在打开视频通话…');
    final String failed = context.tr(voice ? '语音通话没能打开' : '视频通话没能打开');
    void say(String text) => messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(text, style: TextStyle(fontSize: 13, color: p.ink)),
          backgroundColor: p.surface,
          duration: const Duration(seconds: 4),
        ),
      );
    // The window takes a few seconds, and the user should see at once that the click counted.
    say(opening);
    try {
      final StartedCall call = await launcher.call(
        agentId: conversation.targetId,
        userId: userId ?? 0,
        voice: voice,
      );
      if (!await call.opened) say(failed);
    } on Object {
      say(failed);
    }
  }

  @override
  Widget build(BuildContext context) => _callable
      ? IconButton(
          tooltip: context.tr(voice ? '语音通话' : '视频通话'),
          visualDensity: VisualDensity.compact,
          onPressed: () => _start(context),
          icon: Icon(
            voice ? Icons.call_outlined : Icons.videocam_outlined,
            size: 20,
            color: context.moon.ink3,
          ),
        )
      : const SizedBox.shrink();
}
