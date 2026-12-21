import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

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

  /// 当前选中的正文所属消息与内容：右键「复制」优先复制它，没选中才复制点中的那条消息。
  String? _selectedId;
  String? _selectedText;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_maybeLoadOlder);
  }

  @override
  void dispose() {
    _scroll
      ..removeListener(_maybeLoadOlder)
      ..dispose();
    for (final FocusNode node in _bubbleFocus.values) {
      node.dispose();
    }
    super.dispose();
  }

  /// 列表是 reverse 的：滚到 maxScrollExtent 就是最早一条，继续往前翻。
  void _maybeLoadOlder() {
    if (!_scroll.hasClients) {
      return;
    }
    final ScrollPosition pos = _scroll.position;
    if (pos.pixels >= pos.maxScrollExtent - 120) {
      widget.state.loadHistory(widget.conversation);
    }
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
    final Conversation? target = await showDialog<Conversation>(
      context: context,
      builder: (BuildContext context) => AlertDialog(
        backgroundColor: context.moon.surface,
        title: Text(context.tr('转发到'), style: const TextStyle(fontSize: 14)),
        content: SizedBox(
          width: 320,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 360),
            child: ListView(
              shrinkWrap: true,
              children: <Widget>[
                for (final Conversation c in widget.state.conversations)
                  ListTile(
                    dense: true,
                    title: Text(
                      c.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 13),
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
      ),
    );
    if (target != null) {
      await widget.state.sendMessage(target, m.text);
    }
  }

  @override
  Widget build(BuildContext context) {
    final List<ChatMessage> messages = widget.state.messagesOf(
      widget.conversation.key,
    );
    if (messages.isEmpty) {
      return const SizedBox.shrink();
    }
    final bool loadingOlder = widget.state.isHistoryLoading(
      widget.conversation.key,
    );
    final List<Object> rows = _rows(messages);
    // 每条气泡自己框选：选中与「全选」只落在这一条消息里。
    // 右键用原始指针事件接：Listener 不进手势竞技场，气泡上只会有这一份菜单。
    return Listener(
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
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
        itemCount: rows.length + (loadingOlder ? 1 : 0),
        itemBuilder: (BuildContext context, int i) {
          if (loadingOlder && i == rows.length) {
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
          final Object row = rows[rows.length - 1 - i];
          if (row is DateTime) {
            return _DayDivider(day: row);
          }
          return _MessageGroup(
            group: row as List<ChatMessage>,
            state: widget.state,
            conversation: widget.conversation,
            onRetry: widget.onRetry,
            onReply: widget.onReply,
            selectable: _selectableBubble,
          );
        },
      ),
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
    required this.onRetry,
    required this.onReply,
    required this.selectable,
  });

  final List<ChatMessage> group;
  final AppState state;
  final Conversation conversation;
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
    final bool failed = m.state == MessageState.failed;
    final Color base = m.mine ? p.bubbleMe : p.bubbleThem;
    final BorderRadius radius = BorderRadius.only(
      topLeft: const Radius.circular(14),
      topRight: const Radius.circular(14),
      bottomLeft: Radius.circular(m.mine ? 14 : (isLast ? 4 : 14)),
      bottomRight: Radius.circular(m.mine ? (isLast ? 4 : 14) : 14),
    );
    // 悬停区只取正文那块，四周留边：贴着两条气泡的边线走不会两边同时亮。
    return HoverBubble(
      text: m.text,
      reply: m.replyTo,
      replyName: m.replyTo == null
          ? ''
          : state.senderNameForId(conversation, m.replyTo!.senderId),
      color: base,
      hoverColor: Color.alphaBlend(Colors.black.withValues(alpha: 0.05), base),
      radius: radius,
      borderColor: failed ? p.accent : p.line,
      textColor: p.ink,
      maxWidth: MediaQuery.sizeOf(context).width * 0.66,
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
