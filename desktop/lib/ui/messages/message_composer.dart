import 'package:flutter/material.dart';

import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../stickers.dart';
import '../../theme.dart';
import '../sticker_panel.dart';
import '../widgets.dart';
import 'message_widgets.dart';

/// Bottom message composer: error banner, @ mention picker, reply preview, typing bar, and input row.
class MessageComposer extends StatelessWidget {
  const MessageComposer({
    super.key,
    required this.state,
    required this.conversation,
    required this.controller,
    required this.focusNode,
    required this.typing,
    required this.sending,
    required this.sendError,
    required this.mentionQuery,
    required this.replyTo,
    required this.replyMention,
    required this.onChanged,
    required this.onKeyEvent,
    required this.onPickMention,
    required this.onToggleReplyMention,
    required this.onCancelReply,
    required this.onSendSticker,
    required this.onSend,
  });

  final AppState state;
  final Conversation conversation;
  final TextEditingController controller;
  final FocusNode focusNode;
  final bool typing;
  final bool sending;
  final String? sendError;
  final String? mentionQuery;
  final ChatMessage? replyTo;
  final bool replyMention;
  final ValueChanged<String> onChanged;
  final KeyEventResult Function(FocusNode node, KeyEvent event) onKeyEvent;
  final ValueChanged<RoomMember> onPickMention;
  final VoidCallback onToggleReplyMention;
  final VoidCallback onCancelReply;
  final Future<void> Function(String) onSendSticker;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        if (sendError != null)
          Container(
            width: double.infinity,
            color: p.surface,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text(
              context.tr(sendError!),
              style: TextStyle(fontSize: 11.5, color: p.accent),
            ),
          ),
        if (mentionQuery != null && conversation.isRoom)
          MentionPicker(
            state: state,
            conversation: conversation,
            query: mentionQuery!,
            onPick: onPickMention,
          ),
        if (replyTo != null)
          Container(
            padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
            decoration: BoxDecoration(
              color: p.surface2,
              border: Border(top: BorderSide(color: p.line)),
            ),
            child: Row(
              children: <Widget>[
                Expanded(
                  child: Text(
                    '${context.tr('回复')} ${state.senderNameFor(conversation, replyTo!)}：${displayMessageTextIn(context, replyTo!.text)}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 11.5, color: p.ink3),
                  ),
                ),
                if (conversation.isRoom)
                  TextButton(
                    onPressed: onToggleReplyMention,
                    style: TextButton.styleFrom(
                      foregroundColor: replyMention ? p.accent : p.ink3,
                      visualDensity: VisualDensity.compact,
                    ),
                    child: Text(
                      context.tr('@对方'),
                      style: const TextStyle(fontSize: 11.5),
                    ),
                  ),
                IconButton(
                  tooltip: context.tr('取消回复'),
                  visualDensity: VisualDensity.compact,
                  onPressed: onCancelReply,
                  icon: Icon(Icons.close, size: 14, color: p.ink3),
                ),
              ],
            ),
          ),
        // 输入提示固定占一条窄带，不挤消息列表；内容只在对方输入时出现。
        Container(
          height: 22,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          alignment: Alignment.centerLeft,
          color: p.surface,
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 120),
            child: typing
                ? Row(
                    key: const ValueKey<String>('typing'),
                    mainAxisSize: MainAxisSize.min,
                    children: <Widget>[
                      Container(
                        width: 5,
                        height: 5,
                        decoration: BoxDecoration(
                          color: p.accent,
                          shape: BoxShape.circle,
                        ),
                      ),
                      const SizedBox(width: 6),
                      Text(
                        context.tr('对方正在输入…'),
                        style: TextStyle(fontSize: 11, color: p.accent),
                      ),
                    ],
                  )
                : const SizedBox.shrink(key: ValueKey<String>('idle')),
          ),
        ),
        Container(
          padding: const EdgeInsets.fromLTRB(16, 10, 12, 12),
          decoration: BoxDecoration(
            color: p.surface,
            border: Border(top: BorderSide(color: p.line)),
          ),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: <Widget>[
              // The panel anchors to this button, so it needs the button's own context.
              Builder(
                builder: (BuildContext context) => IconButton(
                  tooltip: context.tr('表情'),
                  visualDensity: VisualDensity.compact,
                  onPressed: sending
                      ? null
                      : () => showStickerPanel(
                          context,
                          state,
                          onSend: onSendSticker,
                        ),
                  icon: Icon(
                    Icons.emoji_emotions_outlined,
                    size: 20,
                    color: p.ink3,
                  ),
                ),
              ),
              const SizedBox(width: 4),
              Expanded(
                child: Container(
                  decoration: BoxDecoration(
                    border: Border.all(color: p.line),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  child: Focus(
                    // 只借它接按键冒泡，本身不要抢焦点、不进 Tab 顺序。
                    canRequestFocus: false,
                    skipTraversal: true,
                    onKeyEvent: onKeyEvent,
                    child: TextField(
                      controller: controller,
                      focusNode: focusNode,
                      onChanged: onChanged,
                      minLines: 1,
                      maxLines: 4,
                      maxLength: 500,
                      style: TextStyle(fontSize: 13.5, color: p.ink),
                      decoration: InputDecoration(
                        isDense: true,
                        border: InputBorder.none,
                        counterText: '',
                        hintText: context.tr('写点什么…'),
                        hintStyle: TextStyle(fontSize: 13.5, color: p.ink3),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              // 只让发送按钮跟着输入内容重建，别整屏（含消息列表）跟着每个按键重建。
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: controller,
                builder:
                    (BuildContext context, TextEditingValue value, Widget? _) =>
                        MoonButton(
                          label: context.tr('发送'),
                          busy: sending,
                          onPressed: value.text.trim().isEmpty ? null : onSend,
                        ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
