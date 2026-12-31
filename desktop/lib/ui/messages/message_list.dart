import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../theme.dart';
import '../widgets.dart';
import 'message_widgets.dart';

/// 消息列表的选中控件：保留框选能力，但右键时不再弹系统工具条，
/// 菜单统一由 [_MessageListState._menu] 出。
class _NoToolbarSelectionControls extends EmptyTextSelectionControls
    with TextSelectionHandleControls {}

final TextSelectionControls _noToolbarSelectionControls =
    _NoToolbarSelectionControls();

class MessageList extends StatefulWidget {
  const MessageList({
    super.key,
    required this.state,
    required this.conversation,
    required this.onRetry,
    required this.onReply,
  });

  final AppState state;
  final Conversation conversation;
  final ValueChanged<ChatMessage> onRetry;
  final ValueChanged<ChatMessage> onReply;

  @override
  State<MessageList> createState() => _MessageListState();
}

class _MessageListState extends State<MessageList> {
  final ScrollController _scroll = ScrollController();
  // 每条气泡一个选择区：「全选」只作用在右键的那条消息上，不会把整场会话都选上。
  final Map<String, GlobalKey<SelectableRegionState>> _bubbleKeys =
      <String, GlobalKey<SelectableRegionState>>{};
  final Map<String, FocusNode> _bubbleFocus = <String, FocusNode>{};

  String? _selectedId;
  String? _selectedText;
  bool _awayFromBottom = false;
  int _unseenBelow = 0;
  int _seenCount = 0;
  String? _seenLastId;

  @override
  void initState() {
    super.initState();
    final List<ChatMessage> initial = widget.state.messagesOf(
      widget.conversation.key,
    );
    _seenCount = initial.length;
    _seenLastId = initial.isEmpty ? null : initial.last.localId;
    _scroll.addListener(_onScroll);
  }

  @override
  void didUpdateWidget(covariant MessageList oldWidget) {
    super.didUpdateWidget(oldWidget);
    final List<ChatMessage> messages = widget.state.messagesOf(
      widget.conversation.key,
    );
    final String? lastId = messages.isEmpty ? null : messages.last.localId;
    if (oldWidget.conversation.key != widget.conversation.key) {
      _awayFromBottom = false;
      _unseenBelow = 0;
      _seenCount = messages.length;
      _seenLastId = lastId;
      return;
    }
    // Count newly appended tail messages while scrolled up; ignore prepended older pages.
    if (lastId != _seenLastId && messages.length > _seenCount) {
      if (_awayFromBottom) {
        _unseenBelow += messages.length - _seenCount;
      }
    }
    _seenCount = messages.length;
    _seenLastId = lastId;
  }

  @override
  void dispose() {
    _scroll
      ..removeListener(_onScroll)
      ..dispose();
    for (final FocusNode node in _bubbleFocus.values) {
      node.dispose();
    }
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients) {
      return;
    }
    final ScrollPosition pos = _scroll.position;
    if (pos.pixels >= pos.maxScrollExtent - 120) {
      widget.state.loadHistory(widget.conversation);
    }
    final bool away = pos.pixels > 240;
    if (away != _awayFromBottom || (!away && _unseenBelow > 0)) {
      setState(() {
        _awayFromBottom = away;
        if (!away) {
          _unseenBelow = 0;
        }
      });
    }
  }

  void _jumpToBottom() {
    if (_scroll.hasClients) {
      _scroll.animateTo(
        0,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      );
    }
    setState(() {
      _awayFromBottom = false;
      _unseenBelow = 0;
    });
  }

  /// 右键菜单：没选中正文时，气泡上给全选 / 复制 / 转发 / 回复，空白处什么都不弹；
  /// 某条气泡里有选中正文时，在它上面右键只给「复制」，在别处右键不拿这份选中。
  /// 系统那层工具条由 `_noToolbarSelectionControls` + 空的 `contextMenuBuilder` 关掉。
  Future<void> _menu(BuildContext context, ChatMessage? m, Offset at) async {
    final OverlayState? overlay = Overlay.maybeOf(context);
    if (overlay == null) {
      return;
    }
    // 选中只属于某一条气泡：右键别的气泡时不拿它。
    final bool ownSelection =
        m != null && _selectedText != null && _selectedId == m.localId;
    final bool hasSelection = m != null ? ownSelection : _selectedText != null;
    // 空白处没有选中内容：不出菜单。
    if (m == null && !hasSelection) {
      return;
    }
    final RenderBox box = overlay.context.findRenderObject() as RenderBox;
    // 空白处右键：复制当前选中的正文；气泡上右键：没选中就复制这条消息。
    final String copyText = ownSelection
        ? _selectedText!
        : (m?.text ?? _selectedText ?? '');
    final String? choice = await showMenu<String>(
      context: context,
      position: RelativeRect.fromRect(
        at & const Size(40, 40),
        Offset.zero & box.size,
      ),
      // 底色跟面板一致，只靠阴影和描边分层，不用强调色抢视线。
      color: context.moon.surface,
      elevation: 6,
      // 菜单不抢焦点：选择区一失焦就会清掉选中，复制完高亮也就没了。
      requestFocus: false,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: context.moon.line),
      ),
      items: <PopupMenuEntry<String>>[
        // 选中正文是文字级操作：只留「复制」，不要再混进整条消息的转发 / 回复。
        if (!hasSelection && m != null)
          PopupMenuItem<String>(
            value: 'selectAll',
            child: Text(
              context.tr('全选'),
              style: const TextStyle(fontSize: 12.5),
            ),
          ),
        if (copyText.isNotEmpty)
          PopupMenuItem<String>(
            value: 'copy',
            child: Text(
              context.tr('复制'),
              style: const TextStyle(fontSize: 12.5),
            ),
          ),
        if (!hasSelection && m != null) ...<PopupMenuEntry<String>>[
          PopupMenuItem<String>(
            value: 'forward',
            child: Text(
              context.tr('转发'),
              style: const TextStyle(fontSize: 12.5),
            ),
          ),
          PopupMenuItem<String>(
            value: 'reply',
            child: Text(
              context.tr('回复'),
              style: const TextStyle(fontSize: 12.5),
            ),
          ),
        ],
      ],
    );
    if (!context.mounted || choice == null) {
      return;
    }
    switch (choice) {
      case 'selectAll':
        if (m != null) {
          // 只选这条气泡：先拿焦点再全选，菜单关掉后选中高亮还在。
          _bubbleFocus[m.localId]?.requestFocus();
          _bubbleKeys[m.localId]?.currentState?.selectAll();
        }
      case 'copy':
        await Clipboard.setData(ClipboardData(text: copyText));
        // 复制完保留选中：把焦点还给选中内容所在的气泡，别让高亮跟着菜单一起消失。
        final String? keepId = ownSelection ? m.localId : _selectedId;
        if (keepId != null) {
          _bubbleFocus[keepId]?.requestFocus();
        }
      case 'forward':
        if (m != null) {
          await _forward(context, m);
        }
      case 'reply':
        if (m != null) {
          widget.onReply(m);
        }
    }
  }

  Future<void> _forward(BuildContext context, ChatMessage m) async {
    final Set<int> friendIds = widget.state.friends
        .map((Friendship f) => f.peerAccountId)
        .toSet();
    final List<Conversation> targets = widget.state.conversations
        .where((Conversation c) => c.isRoom || friendIds.contains(c.targetId))
        .toList(growable: false);
    final Conversation? target = await showDialog<Conversation>(
      context: context,
      builder: (BuildContext context) {
        final MoonPalette p = context.moon;
        return AlertDialog(
          backgroundColor: p.surface,
          title: Text(context.tr('转发到'), style: const TextStyle(fontSize: 14)),
          content: SizedBox(
            width: 340,
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxHeight: 360),
              child: ListView(
                shrinkWrap: true,
                children: <Widget>[
                  for (final Conversation c in targets)
                    ListTile(
                      dense: true,
                      leading: MoonAvatar(
                        name: c.title,
                        seed: c.targetId,
                        avatar: c.isRoom
                            ? null
                            : widget.state.avatarOf(c.targetId),
                        size: 28,
                      ),
                      title: Text(
                        c.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: p.ink),
                      ),
                      subtitle: Text(
                        context.tr(c.isRoom ? '群聊' : '私聊'),
                        style: TextStyle(fontSize: 11, color: p.ink3),
                      ),
                      onTap: () => Navigator.of(context).pop(c),
                    ),
                ],
              ),
            ),
          ),
          actions: <Widget>[
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(context.tr('取消')),
            ),
          ],
        );
      },
    );
    if (target == null || !context.mounted) {
      return;
    }
    try {
      await widget.state.sendMessage(target, m.text);
      if (!context.mounted) {
        return;
      }
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(
          content: Text(
            trArgs(context, '已转发给 {name}', <String, String>{
              'name': target.title,
            }),
            style: TextStyle(color: context.moon.ink),
          ),
          backgroundColor: context.moon.surface,
        ),
      );
    } on ApiException catch (e) {
      if (!context.mounted) {
        return;
      }
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(
          content: Text(
            trArgs(context, '转发失败：{reason}', <String, String>{
              'reason': e.displayTextIn(context),
            }),
            style: TextStyle(color: context.moon.accent),
          ),
          backgroundColor: context.moon.surface,
        ),
      );
    } catch (_) {
      if (!context.mounted) {
        return;
      }
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(
          content: Text(
            trArgs(context, '转发失败：{reason}', <String, String>{
              'reason': context.tr('操作失败，请重试'),
            }),
            style: TextStyle(color: context.moon.accent),
          ),
          backgroundColor: context.moon.surface,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final String key = widget.conversation.key;
    final List<ChatMessage> messages = widget.state.messagesOf(key);
    final bool loadingOlder = widget.state.isHistoryLoading(key);
    final bool historyFailed = widget.state.isHistoryFailed(key);
    if (messages.isEmpty) {
      if (loadingOlder) {
        return const Center(
          child: SizedBox(
            width: 18,
            height: 18,
            child: CircularProgressIndicator(strokeWidth: 1.5),
          ),
        );
      }
      if (historyFailed) {
        return Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Text(
                context.tr('历史消息加载失败'),
                style: TextStyle(fontSize: 13, color: p.ink2),
              ),
              const SizedBox(height: 10),
              MoonButton(
                label: context.tr('重试'),
                kind: MoonButtonKind.secondary,
                small: true,
                onPressed: () => widget.state.retryHistory(widget.conversation),
              ),
            ],
          ),
        );
      }
      return MoonEmpty(
        title: context.tr('还没有消息'),
        hint: context.tr('关系已经成立，发第一句话吧'),
      );
    }
    final List<Object> rows = _rows(messages);
    final bool showTopStatus = loadingOlder || historyFailed;
    return LayoutBuilder(
      builder: (BuildContext context, BoxConstraints constraints) {
        final double maxBubbleWidth = (constraints.maxWidth * 0.72).clamp(
          160.0,
          560.0,
        );
        return Stack(
          children: <Widget>[
            Listener(
              onPointerDown: (PointerDownEvent event) {
                if (event.kind != PointerDeviceKind.mouse ||
                    event.buttons != kSecondaryButton) {
                  return;
                }
                _menu(context, _messageAt(event.position), event.position);
              },
              child: ListView.builder(
                controller: _scroll,
                reverse: true,
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 16,
                ),
                itemCount: rows.length + (showTopStatus ? 1 : 0),
                itemBuilder: (BuildContext context, int i) {
                  if (showTopStatus && i == rows.length) {
                    if (loadingOlder) {
                      return const Padding(
                        padding: EdgeInsets.symmetric(vertical: 12),
                        child: Center(
                          child: SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 1.5),
                          ),
                        ),
                      );
                    }
                    return Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Center(
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: <Widget>[
                            Text(
                              context.tr('历史消息加载失败'),
                              style: TextStyle(fontSize: 12, color: p.ink3),
                            ),
                            const SizedBox(width: 8),
                            MoonButton(
                              label: context.tr('重试'),
                              kind: MoonButtonKind.text,
                              small: true,
                              onPressed: () => widget.state.retryHistory(
                                widget.conversation,
                              ),
                            ),
                          ],
                        ),
                      ),
                    );
                  }
                  final Object row = rows[rows.length - 1 - i];
                  if (row is DateTime) {
                    return _DayDivider(day: row);
                  }
                  return _MessageGroup(
                    group: row as List<ChatMessage>,
                    state: widget.state,
                    conversation: widget.conversation,
                    maxBubbleWidth: maxBubbleWidth,
                    onRetry: widget.onRetry,
                    onReply: widget.onReply,
                    selectable: _selectableBubble,
                  );
                },
              ),
            ),
            if (_awayFromBottom)
              Positioned(
                right: 16,
                bottom: 16,
                child: Tooltip(
                  message: context.tr('回到底部'),
                  child: Material(
                    color: p.surface,
                    elevation: 4,
                    shape: StadiumBorder(side: BorderSide(color: p.lineStrong)),
                    child: InkWell(
                      customBorder: const StadiumBorder(),
                      onTap: _jumpToBottom,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 6,
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: <Widget>[
                            Icon(
                              Icons.arrow_downward_rounded,
                              size: 14,
                              color: _unseenBelow > 0 ? p.accent : p.ink2,
                            ),
                            if (_unseenBelow > 0) ...<Widget>[
                              const SizedBox(width: 4),
                              Text(
                                trArgs(context, '{n} 条新消息', <String, String>{
                                  'n': '$_unseenBelow',
                                }),
                                style: TextStyle(
                                  fontSize: 11.5,
                                  color: p.accent,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }

  /// 右键位置落在哪条气泡上；落在空白处返回 null。
  ChatMessage? _messageAt(Offset at) {
    for (final ChatMessage m in widget.state.messagesOf(
      widget.conversation.key,
    )) {
      final BuildContext? ctx = _bubbleKeys[m.localId]?.currentContext;
      final RenderBox? box = ctx?.findRenderObject() as RenderBox?;
      if (box == null || !box.attached) {
        continue;
      }
      if ((box.localToGlobal(Offset.zero) & box.size).contains(at)) {
        return m;
      }
    }
    return null;
  }

  /// 只包一条气泡的选择区：系统工具条关掉，选中内容按消息 id 记下来。
  Widget _selectableBubble(ChatMessage m, Widget child) {
    final String id = m.localId;
    final GlobalKey<SelectableRegionState> key = _bubbleKeys.putIfAbsent(
      id,
      () => GlobalKey<SelectableRegionState>(),
    );
    final FocusNode focus = _bubbleFocus.putIfAbsent(id, () => FocusNode());
    return SelectableRegion(
      key: key,
      focusNode: focus,
      // 右键菜单全由 `_menu` 出。只有 controls 混了 `TextSelectionHandleControls`
      // 才会走 `contextMenuBuilder`；否则右键选中文字会再叠一层系统「复制」工具条。
      selectionControls: _noToolbarSelectionControls,
      contextMenuBuilder: (BuildContext context, SelectableRegionState state) =>
          const SizedBox.shrink(),
      // 选中的正文只给右键「复制」与「全选」用，不需要重建。
      onSelectionChanged: (content) {
        final String text = content?.plainText ?? '';
        if (text.isEmpty) {
          if (_selectedId == id) {
            _selectedId = null;
            _selectedText = null;
          }
        } else {
          _selectedId = id;
          _selectedText = text;
        }
      },
      child: child,
    );
  }

  /// 同一人、五分钟内、同一天的消息并成一组；跨天插一行日期。
  List<Object> _rows(List<ChatMessage> messages) {
    final List<Object> rows = <Object>[];
    List<ChatMessage> current = <ChatMessage>[];
    DateTime? day;
    ChatMessage? previous;

    void flush() {
      if (current.isNotEmpty) {
        rows.add(List<ChatMessage>.unmodifiable(current));
        current = <ChatMessage>[];
      }
    }

    for (final ChatMessage m in messages) {
      // 日期线按本地日历日切：气泡时钟用的是本地时间，按 UTC 切会在午夜前后错一天。
      final DateTime local = m.sentAt.toLocal();
      final DateTime d = DateTime(local.year, local.month, local.day);
      if (day != d) {
        flush();
        rows.add(d);
        day = d;
      } else if (previous != null &&
          (previous.senderAccountId != m.senderAccountId ||
              previous.state != MessageState.sent ||
              m.state != MessageState.sent ||
              m.sentAt.difference(previous.sentAt).inMinutes >= 5)) {
        flush();
      }
      current.add(m);
      previous = m;
    }
    flush();
    return rows;
  }
}

/// 跨天的分隔：一条细线夹着本地的日期。
class _DayDivider extends StatelessWidget {
  const _DayDivider({required this.day});

  final DateTime day;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final String label = MaterialLocalizations.of(context)
        .formatMediumDate(day);
    return Padding(
      padding: const EdgeInsets.only(top: 6, bottom: 14),
      child: Row(
        children: <Widget>[
          Expanded(child: Container(height: 1, color: p.line)),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10),
            child: MonoText(label),
          ),
          Expanded(child: Container(height: 1, color: p.line)),
        ],
      ),
    );
  }
}

/// 一组消息：头像只在第一条出现，时间/状态只挂在最后一条。
class _MessageGroup extends StatelessWidget {
  const _MessageGroup({
    required this.group,
    required this.state,
    required this.conversation,
    required this.maxBubbleWidth,
    required this.onRetry,
    required this.onReply,
    required this.selectable,
  });

  final List<ChatMessage> group;
  final AppState state;
  final Conversation conversation;
  final double maxBubbleWidth;
  final ValueChanged<ChatMessage> onRetry;
  final ValueChanged<ChatMessage> onReply;

  /// 给一条气泡套上自己的选择区：选中与「全选」都只落在这一条消息里。
  final Widget Function(ChatMessage message, Widget child) selectable;

  String _name() => state.senderNameFor(conversation, group.first);

  String? _avatar() {
    final ChatMessage first = group.first;
    if (conversation.isRoom) {
      return state.avatarOf(first.senderAccountId);
    }
    return state.avatarOf(
      first.mine ? first.senderAccountId : conversation.targetId,
    );
  }

  @override
  Widget build(BuildContext context) {
    final ChatMessage first = group.first;
    final ChatMessage last = group.last;
    final bool mine = first.mine;
    final String name = _name();

    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: mine
            ? MainAxisAlignment.end
            : MainAxisAlignment.start,
        children: <Widget>[
          if (!mine) ...<Widget>[
            GestureDetector(
              onTap: () => state.openProfileById(first.senderAccountId),
              child: MoonAvatar(
                name: name,
                seed: first.senderAccountId,
                avatar: _avatar(),
                size: 26,
              ),
            ),
            const SizedBox(width: 10),
          ],
          Flexible(
            child: Column(
              crossAxisAlignment: mine
                  ? CrossAxisAlignment.end
                  : CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: <Widget>[
                if (!mine && name.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(left: 2, bottom: 3),
                    child: MonoText(name),
                  ),
                for (int i = 0; i < group.length; i++)
                  Padding(
                    padding: EdgeInsets.only(top: i == 0 ? 0 : 3),
                    child: selectable(
                      group[i],
                      _bubble(context, group[i], i == group.length - 1),
                    ),
                  ),
                const SizedBox(height: 4),
                _meta(context, last),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _bubble(BuildContext context, ChatMessage m, bool isLast) {
    final MoonPalette p = context.moon;
    final bool dark = Theme.of(context).brightness == Brightness.dark;
    final bool failed = m.state == MessageState.failed;
    final Color base = m.mine ? p.bubbleMe : p.bubbleThem;
    final BorderRadius radius = BorderRadius.only(
      topLeft: const Radius.circular(14),
      topRight: const Radius.circular(14),
      bottomLeft: Radius.circular(m.mine ? 14 : (isLast ? 4 : 14)),
      bottomRight: Radius.circular(m.mine ? (isLast ? 4 : 14) : 14),
    );
    return HoverBubble(
      text: m.text,
      reply: m.replyTo,
      replyName: m.replyTo == null
          ? ''
          : state.senderNameForId(conversation, m.replyTo!.senderId),
      color: base,
      hoverColor: Color.alphaBlend(
        dark
            ? Colors.white.withValues(alpha: 0.06)
            : Colors.black.withValues(alpha: 0.05),
        base,
      ),
      radius: radius,
      borderColor: failed ? p.accent : p.line,
      textColor: p.ink,
      maxWidth: maxBubbleWidth,
    );
  }

  Widget _meta(BuildContext context, ChatMessage last) {
    final MoonPalette p = context.moon;
    final bool failed = last.state == MessageState.failed;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: <Widget>[
        MonoText(switch (last.state) {
          MessageState.sending => context.tr('发送中…'),
          MessageState.sent => formatClock(last.sentAt),
          MessageState.failed => context.tr('未发出'),
        }),
        if (failed) ...<Widget>[
          const SizedBox(width: 8),
          GestureDetector(
            onTap: () => onRetry(last),
            child: Text(
              context.tr('重试'),
              style: TextStyle(fontSize: 10.5, color: p.accent),
            ),
          ),
        ],
      ],
    );
  }
}
