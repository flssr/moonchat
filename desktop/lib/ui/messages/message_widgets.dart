import 'package:flutter/material.dart';

import '../../account_id.dart';
import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../stickers.dart';
import '../../theme.dart';
import '../widgets.dart';

/// 会话标题旁的头像：私聊是对方；群聊是前三位成员叠在一起，超出用 +N。
class ConversationMark extends StatelessWidget {
  const ConversationMark({
    super.key,
    required this.state,
    required this.conversation,
  });

  final AppState state;
  final Conversation conversation;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    if (!conversation.isRoom) {
      return GestureDetector(
        onTap: () => state.openProfileById(conversation.targetId),
        child: MoonAvatar(
          name: conversation.title,
          seed: conversation.targetId,
          avatar: state.avatarOf(conversation.targetId),
          size: 30,
        ),
      );
    }
    final Paged<RoomMember>? page = state.membersOf(conversation.targetId);
    final List<RoomMember> items = page?.items ?? const <RoomMember>[];
    if (items.isEmpty) {
      return MoonAvatar(
        name: conversation.title,
        seed: conversation.targetId,
        size: 30,
      );
    }
    final List<RoomMember> shown = items.take(3).toList(growable: false);
    final int extra = (page?.total ?? 0) - shown.length;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        SizedBox(
          width: 22 + (shown.length - 1) * 13,
          height: 30,
          child: Stack(
            children: <Widget>[
              for (int i = 0; i < shown.length; i++)
                Positioned(
                  left: i * 13,
                  top: 4,
                  child: Container(
                    padding: const EdgeInsets.all(1),
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: p.surface,
                    ),
                    child: MoonAvatar(
                      name: shown[i].displayName,
                      seed: shown[i].accountId,
                      avatar: state.avatarOf(shown[i].accountId),
                      size: 20,
                    ),
                  ),
                ),
            ],
          ),
        ),
        if (extra > 0) ...<Widget>[
          const SizedBox(width: 6),
          MonoText('+$extra'),
        ],
      ],
    );
  }
}

/// Shared room @-mention filter so MentionPicker and keyboard handling stay in sync.
List<RoomMember> filterMentionCandidates(
  AppState state,
  Conversation conversation,
  String query,
) {
  final int me = state.account?.accountId ?? 0;
  final String needle = query.toLowerCase();
  return (state.membersOf(conversation.targetId)?.items ?? const <RoomMember>[])
      .where(
        (RoomMember m) =>
            m.accountId != me &&
            (needle.isEmpty || m.displayName.toLowerCase().contains(needle)),
      )
      .take(8)
      .toList(growable: false);
}

class MentionPicker extends StatelessWidget {
  const MentionPicker({
    super.key,
    required this.state,
    required this.conversation,
    required this.query,
    required this.onPick,
    this.selectedIndex = 0,
  });

  final AppState state;
  final Conversation conversation;
  final String query;
  final ValueChanged<RoomMember> onPick;
  final int selectedIndex;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final List<RoomMember> members = filterMentionCandidates(
      state,
      conversation,
      query,
    );
    if (members.isEmpty) {
      return const SizedBox.shrink();
    }
    final int activeIndex = selectedIndex.clamp(0, members.length - 1);
    return Container(
      constraints: const BoxConstraints(maxHeight: 168),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(top: BorderSide(color: p.line)),
      ),
      child: ListView(
        padding: const EdgeInsets.symmetric(vertical: 4),
        children: <Widget>[
          for (int i = 0; i < members.length; i++)
            InkWell(
              onTap: () => onPick(members[i]),
              child: Container(
                color: i == activeIndex ? p.surface2 : Colors.transparent,
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 6,
                ),
                child: Row(
                  children: <Widget>[
                    MoonAvatar(
                      name: members[i].displayName,
                      seed: members[i].accountId,
                      avatar: state.avatarOf(members[i].accountId),
                      size: 24,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        members[i].displayName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12.5, color: p.ink),
                      ),
                    ),
                    MonoText(
                      '#${shortAccountId(members[i].accountId)}',
                      color: p.ink3,
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// 消息气泡：悬停只认正文区域，四周留边，避免两条气泡的边线互相触发。
class HoverBubble extends StatefulWidget {
  const HoverBubble({
    super.key,
    required this.text,
    required this.color,
    required this.hoverColor,
    required this.radius,
    required this.borderColor,
    required this.textColor,
    required this.maxWidth,
    this.reply,
    this.replyName = '',
  });

  final String text;
  final MessageReply? reply;
  final String replyName;
  final Color color;
  final Color hoverColor;
  final BorderRadius radius;
  final Color borderColor;
  final Color textColor;
  final double maxWidth;

  @override
  State<HoverBubble> createState() => _HoverBubbleState();
}

class _HoverBubbleState extends State<HoverBubble> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final String? stickerId = stickerIdOf(widget.text);
    // 表情本身就是一张图，不套气泡底色/边框/内边距；只有文字消息需要气泡。
    final bool bare = stickerId != null;
    return Container(
      constraints: BoxConstraints(maxWidth: widget.maxWidth),
      decoration: bare
          ? null
          : BoxDecoration(
              color: _hover ? widget.hoverColor : widget.color,
              borderRadius: widget.radius,
              border: Border.all(color: widget.borderColor),
            ),
      child: Padding(
        padding: bare
            ? EdgeInsets.zero
            : const EdgeInsets.symmetric(horizontal: 13, vertical: 9),
        child: MouseRegion(
          onEnter: (_) => setState(() => _hover = true),
          onExit: (_) => setState(() => _hover = false),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              if (widget.reply != null) ...<Widget>[
                _quote(context),
                const SizedBox(height: 6),
              ],
              if (stickerId == null)
                Text(
                  widget.text,
                  style: TextStyle(
                    fontSize: 13.5,
                    height: 1.6,
                    color: widget.textColor,
                  ),
                )
              else
                _sticker(context, stickerId),
            ],
          ),
        ),
      ),
    );
  }

  /// 表情图片优先读本地磁盘缓存，未命中走 Biz 鉴权代理并落盘；加载失败只在这条气泡里降级成文字。
  Widget _sticker(BuildContext context, String stickerId) {
    return StickerImage(
      stickerId: stickerId,
      size: 120,
      errorBuilder: (BuildContext ctx) => Text(
        ctx.tr('表情加载失败'),
        style: TextStyle(fontSize: 11.5, color: ctx.moon.ink3),
      ),
    );
  }

  Widget _quote(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool dark = Theme.of(context).brightness == Brightness.dark;
    final MessageReply reply = widget.reply!;
    return Container(
      constraints: const BoxConstraints(minWidth: 120),
      padding: const EdgeInsets.fromLTRB(8, 5, 8, 5),
      decoration: BoxDecoration(
        color: Color.alphaBlend(
          dark
              ? Colors.white.withValues(alpha: 0.06)
              : Colors.black.withValues(alpha: 0.05),
          widget.color,
        ),
        borderRadius: BorderRadius.circular(6),
        border: Border.all(color: p.line),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Text(
            widget.replyName,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w600,
              color: p.ink2,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            displayMessageTextIn(context, reply.text),
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 11.5, height: 1.4, color: p.ink3),
          ),
        ],
      ),
    );
  }
}

/// 悬停反馈：会话项和消息气泡共用，鼠标移上去底色加深一点。
class HoverBox extends StatefulWidget {
  const HoverBox({
    super.key,
    required this.child,
    required this.color,
    required this.hoverColor,
  });

  final Widget child;
  final Color color;
  final Color hoverColor;

  @override
  State<HoverBox> createState() => _HoverBoxState();
}

class _HoverBoxState extends State<HoverBox> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    return MouseRegion(
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: Container(
        decoration: BoxDecoration(
          color: _hover ? widget.hoverColor : widget.color,
        ),
        child: widget.child,
      ),
    );
  }
}

/// 私聊标题第二行在线状态：在线为绿灯平滑呼吸 +「在线」，离线为静态灰灯 +「离线」。
/// 离线时不运行动画控制器，避免无意义重绘。
class PresenceSubtitle extends StatefulWidget {
  const PresenceSubtitle({super.key, required this.online});

  final bool online;

  @override
  State<PresenceSubtitle> createState() => _PresenceSubtitleState();
}

class _PresenceSubtitleState extends State<PresenceSubtitle>
    with SingleTickerProviderStateMixin {
  late final AnimationController _pulse = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1800),
  );

  @override
  void initState() {
    super.initState();
    if (widget.online) {
      _pulse.repeat(reverse: true);
    }
  }

  @override
  void didUpdateWidget(covariant PresenceSubtitle oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.online && !oldWidget.online) {
      _pulse.repeat(reverse: true);
    } else if (!widget.online && oldWidget.online) {
      _pulse
        ..stop()
        ..reset();
    }
  }

  @override
  void dispose() {
    _pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Color dotColor = widget.online
        ? p.online
        : p.ink3.withValues(alpha: 0.45);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        SizedBox(
          width: 12,
          height: 12,
          child: Center(
            child: widget.online
                ? AnimatedBuilder(
                    animation: _pulse,
                    builder: (BuildContext context, Widget? child) {
                      final double t = Curves.easeInOut.transform(_pulse.value);
                      return Stack(
                        alignment: Alignment.center,
                        children: <Widget>[
                          Container(
                            width: 6 + 6 * t,
                            height: 6 + 6 * t,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: dotColor.withValues(alpha: 0.36 * (1 - t)),
                            ),
                          ),
                          child!,
                        ],
                      );
                    },
                    child: Container(
                      width: 6.5,
                      height: 6.5,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: dotColor,
                      ),
                    ),
                  )
                : Container(
                    width: 6.5,
                    height: 6.5,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: dotColor,
                    ),
                  ),
          ),
        ),
        const SizedBox(width: 4),
        Text(
          context.tr(widget.online ? '在线' : '离线'),
          style: TextStyle(
            fontSize: 11,
            color: widget.online ? p.ink2 : p.ink3,
          ),
        ),
      ],
    );
  }
}
