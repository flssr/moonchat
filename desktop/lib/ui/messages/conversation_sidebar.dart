import 'package:flutter/material.dart';

import '../../account_id.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../stickers.dart';
import '../../theme.dart';
import '../widgets.dart';
import 'message_widgets.dart';

/// Left conversation list sidebar: filter tabs, sorted rows, and current account footer.
class ConversationSidebar extends StatelessWidget {
  const ConversationSidebar({
    super.key,
    required this.state,
    this.onToggleList,
  });

  final AppState state;
  final VoidCallback? onToggleList;

  List<Conversation> get _filtered {
    final List<Conversation> all = state.conversations;
    // 只有私聊/群聊两个页签：默认私聊，群聊靠页签右上角的未读数提示。
    final List<Conversation> list = state.filter == 'room'
        ? all.where((Conversation c) => c.isRoom).toList()
        : all.where((Conversation c) => c.type == 'dm').toList();
    // 有新消息的会话排到最前，按最后一条消息时间倒序；置顶的固定在前面，
    // 置顶组内部仍按最后一条消息时间排。没有消息的留在后面。
    list.sort((Conversation a, Conversation b) {
      final bool pa = state.isPinned(a.key);
      final bool pb = state.isPinned(b.key);
      if (pa != pb) {
        return pa ? -1 : 1;
      }
      final DateTime? ta = state.lastMessage(a.key)?.sentAt;
      final DateTime? tb = state.lastMessage(b.key)?.sentAt;
      if (ta == null && tb == null) {
        return a.title.compareTo(b.title);
      }
      if (ta == null) {
        return 1;
      }
      if (tb == null) {
        return -1;
      }
      return tb.compareTo(ta);
    });
    return list;
  }

  /// 会话行右键：置顶 / 取消置顶 / 删除。删除只在本机隐藏，来新消息自动回来。
  Future<void> _conversationMenu(
    BuildContext context,
    Conversation c,
    Offset at,
  ) async {
    final OverlayState? overlay = Overlay.maybeOf(context);
    if (overlay == null) {
      return;
    }
    final RenderBox box = overlay.context.findRenderObject() as RenderBox;
    final bool pinned = state.isPinned(c.key);
    final String? choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromRect(
        at & const Size(40, 40),
        Offset.zero & box.size,
      ),
      // 和消息右键菜单同一套：面板同色、只靠阴影与描边分层。
      color: context.moon.surface,
      elevation: 6,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: context.moon.line),
      ),
      items: <PopupMenuEntry<String>>[
        PopupMenuItem<String>(
          value: 'pin',
          child: Text(
            context.tr(pinned ? '取消置顶' : '置顶'),
            style: const TextStyle(fontSize: 12.5),
          ),
        ),
        PopupMenuItem<String>(
          value: 'hide',
          child: Text(context.tr('删除'), style: const TextStyle(fontSize: 12.5)),
        ),
      ],
    );
    if (!context.mounted || choice == null) {
      return;
    }
    if (choice == 'pin') {
      state.togglePin(c.key);
    } else {
      state.hideConversation(c.key);
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final List<Conversation> filtered = _filtered;

    return Container(
      width: 252,
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(right: BorderSide(color: p.line)),
      ),
      child: Column(
        children: <Widget>[
          Container(
            height: 56,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            alignment: Alignment.centerLeft,
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: p.line)),
            ),
            child: Row(
              children: <Widget>[
                Text(
                  context.tr('消息'),
                  style: TextStyle(
                    fontSize: 14.5,
                    fontWeight: FontWeight.w600,
                    color: p.ink,
                  ),
                ),
                const Spacer(),
                if (onToggleList != null && state.activeConversationKey != null)
                  IconButton(
                    tooltip: context.tr('收起会话列表'),
                    visualDensity: VisualDensity.compact,
                    onPressed: onToggleList,
                    icon: Icon(Icons.chevron_left, size: 18, color: p.ink3),
                  ),
              ],
            ),
          ),
          SizedBox(
            height: 36,
            child: Row(
              children: <Widget>[
                for (final (String key, String label) in <(String, String)>[
                  ('dm', '私聊'),
                  ('room', '群聊'),
                ])
                  Expanded(
                    child: InkWell(
                      onTap: () => state.setFilter(key),
                      child: Stack(
                        children: <Widget>[
                          Container(
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              border: Border(
                                bottom: BorderSide(
                                  color: state.filter == key
                                      ? p.ink
                                      : Colors.transparent,
                                  width: 1,
                                ),
                              ),
                            ),
                            child: Text(
                              context.tr(label),
                              // 大字号 + 英文时页签会放不下：单行省略，别换行压到会话行上。
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: 11.5,
                                color: state.filter == key ? p.ink : p.ink3,
                              ),
                            ),
                          ),
                          if ((state.unreadForType(key) +
                                  (key == 'room'
                                      ? state.totalPendingJoinRequests
                                      : 0)) >
                              0)
                            Positioned(
                              top: 2,
                              right: 8,
                              child: Builder(
                                builder: (BuildContext context) {
                                  final int badgeCount =
                                      state.unreadForType(key) +
                                      (key == 'room'
                                          ? state.totalPendingJoinRequests
                                          : 0);
                                  return Container(
                                    constraints: const BoxConstraints(
                                      minWidth: 14,
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 4,
                                      vertical: 1,
                                    ),
                                    decoration: BoxDecoration(
                                      color: p.accent,
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: Text(
                                      badgeCount > 99 ? '99+' : '$badgeCount',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(
                                        fontSize: 9,
                                        color: p.accentInk,
                                      ),
                                    ),
                                  );
                                },
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: filtered.isEmpty
                ? MoonEmpty(
                    title: context.tr('这个账号还没有会话'),
                    hint: context.tr('先加好友，或被拉进群。'),
                  )
                : ListView.builder(
                    padding: EdgeInsets.zero,
                    itemCount: filtered.length,
                    itemBuilder: (BuildContext context, int i) {
                      final Conversation c = filtered[i];
                      final bool selected =
                          c.key == state.activeConversationKey;
                      final int pendingApprovals = c.isRoom
                          ? state.pendingJoinRequestsOf(c.targetId)
                          : 0;
                      return InkWell(
                        // Re-tapping an active conversation keeps it open instead of collapsing.
                        onTap: () => state.selectConversation(c.key),
                        // 右键：置顶 / 取消置顶 / 删除（本机隐藏）。
                        onSecondaryTapDown: (TapDownDetails detail) =>
                            _conversationMenu(
                              context,
                              c,
                              detail.globalPosition,
                            ),
                        child: HoverBox(
                          color: selected ? p.surface2 : Colors.transparent,
                          hoverColor: selected
                              ? p.surface2
                              : p.surface2.withValues(alpha: 0.6),
                          child: Container(
                            height: 52,
                            padding: const EdgeInsets.symmetric(horizontal: 12),
                            decoration: BoxDecoration(
                              color: Colors.transparent,
                              border: Border(
                                left: BorderSide(
                                  color: selected ? p.ink : Colors.transparent,
                                  width: 2,
                                ),
                              ),
                            ),
                            child: Row(
                              children: <Widget>[
                                GestureDetector(
                                  onTap: c.isRoom
                                      ? null
                                      : () => state.openProfileById(c.targetId),
                                  child: MoonAvatar(
                                    name: c.title,
                                    seed: c.targetId,
                                    avatar: c.isRoom
                                        ? null
                                        : state.avatarOf(c.targetId),
                                    size: 34,
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Column(
                                    mainAxisAlignment: MainAxisAlignment.center,
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: <Widget>[
                                      Text(
                                        c.title,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          fontSize: 13,
                                          color: p.ink,
                                        ),
                                      ),
                                      Builder(
                                        builder: (BuildContext context) {
                                          // 「有人@我」跟在消息预览左侧、红色，和 QQ 一样：
                                          // 属于这条会话的状态，不该和「群主」这类身份标签混在一排。
                                          final bool mentioned = state
                                              .isMentioned(c.key);
                                          final InlineSpan mention = TextSpan(
                                            text: '${context.tr('有人@我')} ',
                                            style: const TextStyle(
                                              fontSize: 11.5,
                                              color: Color(0xFFE81123),
                                            ),
                                          );
                                          final String draft = state.draftFor(
                                            c.key,
                                          );
                                          if (draft.trim().isNotEmpty) {
                                            return Text.rich(
                                              TextSpan(
                                                children: <InlineSpan>[
                                                  if (mentioned) mention,
                                                  TextSpan(
                                                    text: context.tr('【草稿】'),
                                                    style: const TextStyle(
                                                      fontSize: 11.5,
                                                      color: Color(0xFFE81123),
                                                    ),
                                                  ),
                                                  TextSpan(
                                                    text: draft,
                                                    style: TextStyle(
                                                      fontSize: 11.5,
                                                      color: p.ink3,
                                                    ),
                                                  ),
                                                ],
                                              ),
                                              maxLines: 1,
                                              overflow: TextOverflow.ellipsis,
                                            );
                                          }
                                          final ChatMessage? last = state
                                              .lastMessage(c.key);
                                          return Text.rich(
                                            TextSpan(
                                              children: <InlineSpan>[
                                                if (mentioned) mention,
                                                TextSpan(
                                                  text: last == null
                                                      ? (c.isRoom
                                                            ? (c.memberCount ==
                                                                      null
                                                                  ? context.tr(
                                                                      '群聊',
                                                                    )
                                                                  : trArgs(
                                                                      context,
                                                                      '群聊 · {m} 人',
                                                                      <
                                                                        String,
                                                                        String
                                                                      >{
                                                                        'm':
                                                                            '${c.memberCount}',
                                                                      },
                                                                    ))
                                                            : context.tr('私聊'))
                                                      : displayMessageTextIn(
                                                          context,
                                                          last.text,
                                                        ),
                                                  style: TextStyle(
                                                    fontSize: 11.5,
                                                    color: p.ink3,
                                                  ),
                                                ),
                                              ],
                                            ),
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                          );
                                        },
                                      ),
                                    ],
                                  ),
                                ),
                                if (c.isRoom && pendingApprovals > 0)
                                  Container(
                                    margin: const EdgeInsets.only(left: 6),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 5,
                                      vertical: 1,
                                    ),
                                    decoration: BoxDecoration(
                                      color: p.accentSoft,
                                      borderRadius: BorderRadius.circular(9),
                                      border: Border.all(
                                        color: p.accent.withValues(alpha: 0.45),
                                      ),
                                    ),
                                    child: Text(
                                      trArgs(
                                        context,
                                        '待审批 {n}',
                                        <String, String>{
                                          'n': '$pendingApprovals',
                                        },
                                      ),
                                      style: TextStyle(
                                        fontSize: 9.5,
                                        color: p.accent,
                                      ),
                                    ),
                                  )
                                else if (c.isRoom &&
                                    c.ownerAccountId ==
                                        state.account?.accountId)
                                  MoonTag(text: context.tr('群主')),
                                if (state.unreadFor(c.key) > 0)
                                  Container(
                                    margin: const EdgeInsets.only(left: 6),
                                    constraints: const BoxConstraints(
                                      minWidth: 18,
                                    ),
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 5,
                                      vertical: 1,
                                    ),
                                    decoration: BoxDecoration(
                                      color: p.accent,
                                      borderRadius: BorderRadius.circular(9),
                                    ),
                                    child: Text(
                                      state.unreadFor(c.key) > 99
                                          ? '99+'
                                          : '${state.unreadFor(c.key)}',
                                      textAlign: TextAlign.center,
                                      style: TextStyle(
                                        fontSize: 10,
                                        color: p.accentInk,
                                      ),
                                    ),
                                  ),
                              ],
                            ),
                          ),
                        ),
                      );
                    },
                  ),
          ),
          Container(
            height: 56,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(
              border: Border(top: BorderSide(color: p.line)),
            ),
            child: Row(
              children: <Widget>[
                MoonAvatar(
                  name: state.account?.displayName ?? '',
                  seed: state.account?.accountId ?? 0,
                  avatar: state.account == null
                      ? null
                      : state.avatarOf(state.account!.accountId),
                  size: 28,
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(
                        state.account?.displayName ?? '',
                        style: TextStyle(fontSize: 12.5, color: p.ink),
                      ),
                      MonoText(
                        state.account == null
                            ? ''
                            : '#${shortAccountId(state.account!.accountId)}',
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
