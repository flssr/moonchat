import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../account_id.dart';
import '../api/api_client.dart';
import '../api/models.dart';
import '../greeting.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../stickers.dart';
import '../theme.dart';
import 'friend_picker.dart';
import 'profile_panel.dart';
import 'sticker_panel.dart';
import 'widgets.dart';

/// S3 消息：会话列表 + 消息区 + 信息栏（`docs/truth/frontend/README.md`）。
/// 当前会话、筛选、跳转都在 `AppState` 里，这里只读状态、只调动作。
class MessagesView extends StatefulWidget {
  const MessagesView({
    super.key,
    required this.state,
    this.showInfo = true,
    this.showList = true,
    this.onToggleList,
  });

  final AppState state;

  /// 容器 ≤860 收起信息栏，≤620 收起会话列表（`MoonBreakpoints`）。
  final bool showInfo;
  final bool showList;

  /// 窄屏下的列表开关；宽屏为 null。
  final VoidCallback? onToggleList;

  @override
  State<MessagesView> createState() => _MessagesViewState();
}

class _MessagesViewState extends State<MessagesView> {
  /// 草稿按会话存：给 A 打的话切到 B 不会跟着过去。
  final Map<String, TextEditingController> _drafts =
      <String, TextEditingController>{};
  final FocusNode _composerFocus = FocusNode();

  /// 发送错误也按会话存。
  final Map<String, String> _sendErrors = <String, String>{};
  bool _sending = false;

  /// 群聊输入框里 `@` 后面的成员名前缀；null 表示当前没在选人。
  String? _mentionQuery;

  /// 右键「回复」选中的消息；只在同一个会话里有效。
  ChatMessage? _replyTo;
  String? _replyKey;
  bool _replyMention = true;

  /// 已经为哪个会话拉过历史：防止重建时反复翻页。
  String? _loadedKey;

  /// 已经拉过成员的群：消息区的头像与顶部头像堆叠都要用成员名字。
  final Set<int> _membersRequested = <int>{};

  @override
  void dispose() {
    for (final TextEditingController c in _drafts.values) {
      c.dispose();
    }
    _composerFocus
      ..removeListener(_onComposerFocus)
      ..dispose();
    super.dispose();
  }

  TextEditingController _draftFor(String key) => _drafts.putIfAbsent(
    key,
    () => TextEditingController(text: widget.state.draftFor(key)),
  );

  /// 上一次看到的资料浮层账号；用来识别「浮层刚关掉」。
  int? _profileSeen;

  @override
  void initState() {
    super.initState();
    _composerFocus.addListener(_onComposerFocus);
    _profileSeen = widget.state.profileAccountId;
    WidgetsBinding.instance.addPostFrameCallback((_) => _loadActive());
  }

  /// 点开输入框就发一帧输入状态；正文为空也发，对端 2 秒内没等到新帧就隐藏。
  void _onComposerFocus() {
    if (!mounted || !_composerFocus.hasFocus) {
      return;
    }
    final String? key = widget.state.activeConversationKey;
    final Conversation? conv = key == null
        ? null
        : widget.state.conversationOf(key);
    if (conv != null) {
      widget.state.noteTyping(conv, opened: true);
    }
  }

  @override
  void didUpdateWidget(covariant MessagesView oldWidget) {
    super.didUpdateWidget(oldWidget);
    // 外壳每次 notifyListeners 都会重建这个 widget；只有「换了个会话」才该拉历史，
    // 否则新消息/筛选/资料页加载都会触发一次翻页，历史会被无声地整段抽干。
    final String? key = widget.state.activeConversationKey;
    final bool switched = key != _loadedKey;
    if (switched) {
      _loadedKey = key;
      _loadActive();
    }
    // 资料浮层是全屏遮罩：用户在浮层里点「发消息」或点遮罩关掉后，
    // 焦点要交还输入框；否则他以为能直接打字，输入其实还停在别处。
    final int? profile = widget.state.profileAccountId;
    final bool profileClosed = _profileSeen != null && profile == null;
    _profileSeen = profile;
    if (profileClosed || (switched && key != null)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          _composerFocus.requestFocus();
          // 切会话时焦点节点通常没变，不会触发 focus 监听，这里补发一帧输入状态。
          final Conversation? conv = key == null
              ? null
              : widget.state.conversationOf(key);
          if (conv != null && key == widget.state.activeConversationKey) {
            widget.state.noteTyping(conv, opened: true);
          }
        }
      });
    }
  }

  /// 打开会话时拉一页历史；游标与去重在 `AppState.loadHistory` 里。
  void _loadActive() {
    final String? key = widget.state.activeConversationKey;
    if (key == null) {
      return;
    }
    final Conversation? conv = widget.state.conversationOf(key);
    if (conv == null) {
      return;
    }
    widget.state.loadHistory(conv, open: true);
    if (conv.isRoom && _membersRequested.add(conv.targetId)) {
      // 失败就静默：没有成员名字时，消息里退回账号 id，头像退回首字头像。
      widget.state.loadMembers(conv.targetId).ignore();
    }
  }

  List<Conversation> get _filtered {
    final List<Conversation> all = widget.state.conversations;
    // 只有私聊/群聊两个页签：默认私聊，群聊靠页签右上角的未读数提示。
    final List<Conversation> list = widget.state.filter == 'room'
        ? all.where((Conversation c) => c.isRoom).toList()
        : all.where((Conversation c) => c.type == 'dm').toList();
    // 有新消息的会话排到最前，按最后一条消息时间倒序；置顶的固定在前面，
    // 置顶组内部仍按最后一条消息时间排。没有消息的留在后面。
    list.sort((Conversation a, Conversation b) {
      final bool pa = widget.state.isPinned(a.key);
      final bool pb = widget.state.isPinned(b.key);
      if (pa != pb) {
        return pa ? -1 : 1;
      }
      final DateTime? ta = widget.state.lastMessage(a.key)?.sentAt;
      final DateTime? tb = widget.state.lastMessage(b.key)?.sentAt;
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
    final bool pinned = widget.state.isPinned(c.key);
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
      widget.state.togglePin(c.key);
    } else {
      widget.state.hideConversation(c.key);
    }
  }

  /// 输入框里的 Enter：直接发送；Shift+Enter 交给默认行为换行（issue #24）。
  ///
  /// 输入法组词中（中文候选还没上屏）的 Enter 必须放过，否则会把半截候选当成消息发出去。
  KeyEventResult _handleComposerKey(Conversation conv, KeyEvent event) {
    if (event is! KeyDownEvent ||
        event.logicalKey != LogicalKeyboardKey.enter) {
      return KeyEventResult.ignored;
    }
    if (HardwareKeyboard.instance.isShiftPressed) {
      return KeyEventResult.ignored;
    }
    final TextRange composing = _draftFor(conv.key).value.composing;
    if (composing.isValid && !composing.isCollapsed) {
      return KeyEventResult.ignored;
    }
    _send(conv);
    return KeyEventResult.handled;
  }

  /// 输入框变化：更新草稿、群聊里的 @ 候选。
  void _onComposerChanged(Conversation conv, String value) {
    widget.state.setDraft(conv.key, value);
    widget.state.noteTyping(conv);
    setState(() {
      _mentionQuery = conv.isRoom ? _mentionPrefix(_draftFor(conv.key)) : null;
    });
  }

  /// 光标前最后一段 `@名字前缀`；不在 @ 语境里返回 null。
  String? _mentionPrefix(TextEditingController controller) {
    final String text = controller.text;
    final int offset = controller.selection.baseOffset;
    final int cursor = offset >= 0 ? offset.clamp(0, text.length) : text.length;
    final RegExpMatch? match = RegExp(r'@([^\s@]*)$')
        .firstMatch(text.substring(0, cursor));
    return match?.group(1);
  }

  /// 选一个成员：把 `@前缀` 替换成 `@显示名 `，光标放到后面。
  void _pickMention(Conversation conv, RoomMember member) {
    final TextEditingController controller = _draftFor(conv.key);
    final String text = controller.text;
    final int offset = controller.selection.baseOffset;
    final int cursor = offset >= 0 ? offset.clamp(0, text.length) : text.length;
    final RegExpMatch? match = RegExp(r'@([^\s@]*)$')
        .firstMatch(text.substring(0, cursor));
    final int start = match == null ? cursor : cursor - match.group(0)!.length;
    final String insert = '@${member.displayName} ';
    final String next = text.replaceRange(start, cursor, insert);
    controller.value = TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: start + insert.length),
    );
    widget.state.setDraft(conv.key, next);
    setState(() => _mentionQuery = null);
    _composerFocus.requestFocus();
  }

  Future<void> _send(Conversation conv) async {
    final TextEditingController composer = _draftFor(conv.key);
    final String text = composer.text;
    if (text.trim().isEmpty || _sending) {
      return;
    }
    // 删好友后历史会话还在，但私聊必须仍是好友；后端也会拒，先在客户端给出提示。
    if (!conv.isRoom &&
        !widget.state.friends.any(
          (Friendship f) => f.peerAccountId == conv.targetId,
        )) {
      if (mounted) {
        await showDialog<void>(
          context: context,
          builder: (BuildContext context) => AlertDialog(
            backgroundColor: context.moon.surface,
            content: Text(
              context.tr('当前不是对方好友，请添加后再进行会话'),
              style: TextStyle(fontSize: 13, color: context.moon.ink),
            ),
            actions: <Widget>[
              MoonButton(
                label: context.tr('知道了'),
                small: true,
                onPressed: () => Navigator.of(context).pop(),
              ),
            ],
          ),
        );
      }
      return;
    }
    setState(() {
      _sending = true;
      _sendErrors.remove(conv.key);
      _mentionQuery = null;
    });
    try {
      // 引用回复：结构化引用随消息发送；群里可以另外勾选 @ 被回复者，两者互不替代。
      final ChatMessage? reply = _replyKey == conv.key ? _replyTo : null;
      final String body = reply != null && conv.isRoom && _replyMention
          ? '@${widget.state.senderNameFor(conv, reply)} ${text.trim()}'
          : text;
      await widget.state.sendMessage(conv, body, replyTo: reply);
      // 发送期间用户可能接着打字：只有输入框还是刚发出去的那句时才清空。
      if (mounted && composer.text.trim() == text.trim()) {
        composer.clear();
      }
      if (mounted) {
        setState(() {
          _replyTo = null;
          _replyKey = null;
        });
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _sendErrors[conv.key] = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _sending = false);
      }
    }
  }

  /// 发送表情：正文用固定标记 `[sticker:uuid]`，接收端按同一规则渲染成图片。
  Future<void> _sendSticker(Conversation conv, String stickerId) async {
    if (_sending) {
      return;
    }
    setState(() {
      _sending = true;
      _sendErrors.remove(conv.key);
      _mentionQuery = null;
    });
    try {
      final ChatMessage? reply = _replyKey == conv.key ? _replyTo : null;
      await widget.state.sendMessage(
        conv,
        stickerMessage(stickerId),
        replyTo: reply,
      );
      if (mounted) {
        setState(() {
          _replyTo = null;
          _replyKey = null;
        });
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _sendErrors[conv.key] = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _sending = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Conversation? active = widget.state.activeConversationKey == null
        ? null
        : widget.state.conversationOf(widget.state.activeConversationKey!);
    final bool typing =
        active != null && !active.isRoom && widget.state.isTyping(active.key);
    final bool? peerOnline = active != null && !active.isRoom
        ? widget.state.peerOnlineOf(active.targetId)
        : null;

    return Row(
      children: <Widget>[
        // 会话列表：252 宽，窄屏由外层收起。
        if (widget.showList)
          Container(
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
                      if (widget.onToggleList != null &&
                          widget.state.activeConversationKey != null)
                        IconButton(
                          tooltip: context.tr('收起会话列表'),
                          visualDensity: VisualDensity.compact,
                          onPressed: widget.onToggleList,
                          icon: Icon(
                            Icons.chevron_left,
                            size: 18,
                            color: p.ink3,
                          ),
                        ),
                    ],
                  ),
                ),
                SizedBox(
                  height: 36,
                  child: Row(
                    children: <Widget>[
                      for (final (String key, String label)
                          in <(String, String)>[('dm', '私聊'), ('room', '群聊')])
                        Expanded(
                          child: InkWell(
                            onTap: () => widget.state.setFilter(key),
                            child: Stack(
                              children: <Widget>[
                                Container(
                                  alignment: Alignment.center,
                                  decoration: BoxDecoration(
                                    border: Border(
                                      bottom: BorderSide(
                                        color: widget.state.filter == key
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
                                      color: widget.state.filter == key
                                          ? p.ink
                                          : p.ink3,
                                    ),
                                  ),
                                ),
                                // 未读数挂在页签右上角：切到另一类时也能看到另一类有几条。
                                if (widget.state.unreadForType(key) > 0)
                                  Positioned(
                                    top: 2,
                                    right: 8,
                                    child: Container(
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
                                        widget.state.unreadForType(key) > 99
                                            ? '99+'
                                            : '${widget.state.unreadForType(key)}',
                                        textAlign: TextAlign.center,
                                        style: TextStyle(
                                          fontSize: 9,
                                          color: p.accentInk,
                                        ),
                                      ),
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
                  child: _filtered.isEmpty
                      ? MoonEmpty(
                          title: context.tr('这个账号还没有会话'),
                          hint: context.tr('先加好友，或被拉进群。'),
                        )
                      : ListView.builder(
                          padding: EdgeInsets.zero,
                          itemCount: _filtered.length,
                          itemBuilder: (BuildContext context, int i) {
                            final Conversation c = _filtered[i];
                            final bool selected =
                                c.key == widget.state.activeConversationKey;
                            return InkWell(
                              // 再点一次已经打开的会话行：收起它，中间回到问候页。
                              onTap: () => widget.state.selectConversation(
                                selected ? null : c.key,
                              ),
                              // 右键：置顶 / 取消置顶 / 删除（本机隐藏）。
                              onSecondaryTapDown: (TapDownDetails detail) =>
                                  _conversationMenu(
                                    context,
                                    c,
                                    detail.globalPosition,
                                  ),
                              child: _HoverBox(
                                color: selected
                                    ? p.surface2
                                    : Colors.transparent,
                                hoverColor: selected
                                    ? p.surface2
                                    : p.surface2.withValues(alpha: 0.6),
                                child: Container(
                                  height: 52,
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                  ),
                                  decoration: BoxDecoration(
                                    color: Colors.transparent,
                                    border: Border(
                                      left: BorderSide(
                                        color: selected
                                            ? p.ink
                                            : Colors.transparent,
                                        width: 2,
                                      ),
                                    ),
                                  ),
                                  child: Row(
                                    children: <Widget>[
                                      GestureDetector(
                                        onTap: c.isRoom
                                            ? null
                                            : () => widget.state
                                                  .openProfileById(c.targetId),
                                        child: MoonAvatar(
                                          name: c.title,
                                          seed: c.targetId,
                                          avatar: c.isRoom
                                              ? null
                                              : widget.state.avatarOf(
                                                  c.targetId,
                                                ),
                                          size: 34,
                                        ),
                                      ),
                                      const SizedBox(width: 10),
                                      Expanded(
                                        child: Column(
                                          mainAxisAlignment:
                                              MainAxisAlignment.center,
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
                                                final bool mentioned = widget
                                                    .state
                                                    .isMentioned(c.key);
                                                final InlineSpan
                                                mention = TextSpan(
                                                  text:
                                                      '${context.tr('有人@我')} ',
                                                  style: const TextStyle(
                                                    fontSize: 11.5,
                                                    color: Color(0xFFE81123),
                                                  ),
                                                );
                                                final String draft = widget
                                                    .state
                                                    .draftFor(c.key);
                                                if (draft.trim().isNotEmpty) {
                                                  return Text.rich(
                                                    TextSpan(
                                                      children: <InlineSpan>[
                                                        if (mentioned) mention,
                                                        TextSpan(
                                                          text: context.tr(
                                                            '【草稿】',
                                                          ),
                                                          style:
                                                              const TextStyle(
                                                                fontSize: 11.5,
                                                                color: Color(
                                                                  0xFFE81123,
                                                                ),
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
                                                    overflow:
                                                        TextOverflow.ellipsis,
                                                  );
                                                }
                                                final ChatMessage? last = widget
                                                    .state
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
                                                                        ? context
                                                                              .tr(
                                                                                '群聊',
                                                                              )
                                                                        : trArgs(
                                                                            context,
                                                                            '群聊 · {m} 人',
                                                                            <
                                                                              String,
                                                                              String
                                                                            >{
                                                                              'm': '${c.memberCount}',
                                                                            },
                                                                          ))
                                                                  : context.tr(
                                                                      '私聊',
                                                                    ))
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
                                                  overflow:
                                                      TextOverflow.ellipsis,
                                                );
                                              },
                                            ),
                                          ],
                                        ),
                                      ),
                                      if (c.isRoom &&
                                          c.ownerAccountId ==
                                              widget.state.account?.accountId)
                                        MoonTag(text: context.tr('群主')),
                                      if (widget.state.unreadFor(c.key) > 0)
                                        Container(
                                          margin: const EdgeInsets.only(
                                            left: 6,
                                          ),
                                          constraints: const BoxConstraints(
                                            minWidth: 18,
                                          ),
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 5,
                                            vertical: 1,
                                          ),
                                          decoration: BoxDecoration(
                                            color: p.accent,
                                            borderRadius: BorderRadius.circular(
                                              9,
                                            ),
                                          ),
                                          child: Text(
                                            widget.state.unreadFor(c.key) > 99
                                                ? '99+'
                                                : '${widget.state.unreadFor(c.key)}',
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
                        name: widget.state.account?.displayName ?? '',
                        seed: widget.state.account?.accountId ?? 0,
                        avatar: widget.state.account == null
                            ? null
                            : widget.state.avatarOf(
                                widget.state.account!.accountId,
                              ),
                        size: 28,
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          mainAxisAlignment: MainAxisAlignment.center,
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: <Widget>[
                            Text(
                              widget.state.account?.displayName ?? '',
                              style: TextStyle(fontSize: 12.5, color: p.ink),
                            ),
                            MonoText(
                              widget.state.account == null
                                  ? ''
                                  : '#${shortAccountId(widget.state.account!.accountId)}',
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        // 消息区。
        Expanded(
          child: active == null
              ? MoonGreeting(name: widget.state.account?.displayName ?? '')
              : Column(
                  children: <Widget>[
                    Container(
                      height: 56,
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      decoration: BoxDecoration(
                        color: p.surface,
                        border: Border(bottom: BorderSide(color: p.line)),
                      ),
                      child: Row(
                        children: <Widget>[
                          if (!widget.showList)
                            IconButton(
                              tooltip: context.tr('会话列表'),
                              visualDensity: VisualDensity.compact,
                              onPressed: widget.onToggleList,
                              icon: Icon(Icons.menu, size: 18, color: p.ink3),
                            ),
                          _ConversationMark(
                            state: widget.state,
                            conversation: active,
                          ),
                          const SizedBox(width: 10),
                          Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: <Widget>[
                              Text(
                                active.title,
                                style: TextStyle(
                                  fontSize: 14.5,
                                  fontWeight: FontWeight.w600,
                                  color: p.ink,
                                ),
                              ),
                              if (active.isRoom)
                                Text(
                                  active.memberCount == null
                                      ? context.tr('群聊')
                                      : trArgs(
                                          context,
                                          '群聊 · {m} 人',
                                          <String, String>{
                                            'm': '${active.memberCount}',
                                          },
                                        ),
                                  style: TextStyle(fontSize: 11, color: p.ink3),
                                )
                              else if (peerOnline != null)
                                _PresenceSubtitle(online: peerOnline)
                              else
                                Text(
                                  context.tr('私聊'),
                                  style: TextStyle(fontSize: 11, color: p.ink3),
                                ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    Expanded(
                      child: Container(
                        color: p.surface,
                        child: _MessageList(
                          key: PageStorageKey<String>(active.key),
                          state: widget.state,
                          conversation: active,
                          onReply: (ChatMessage m) {
                            setState(() {
                              _replyTo = m;
                              _replyKey = active.key;
                              _replyMention = true;
                            });
                            _composerFocus.requestFocus();
                          },
                          onRetry: (ChatMessage m) {
                            // 重试成功要收掉旧的横幅：否则「连接已断开」会一直挂着。
                            setState(() => _sendErrors.remove(active.key));
                            // retry 失败会 rethrow：这里自己接住，别让它变成无人接的异步错误。
                            widget.state.retryMessage(active, m).catchError((
                              Object e,
                            ) {
                              if (mounted) {
                                setState(
                                  () => _sendErrors[active.key] =
                                      e is ApiException
                                      ? e.displayText
                                      : '重试失败',
                                );
                              }
                            });
                          },
                        ),
                      ),
                    ),
                    if (_sendErrors[active.key] != null)
                      Container(
                        width: double.infinity,
                        color: p.surface,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 6,
                        ),
                        child: Text(
                          context.tr(_sendErrors[active.key]!),
                          style: TextStyle(fontSize: 11.5, color: p.accent),
                        ),
                      ),
                    if (_mentionQuery != null && active.isRoom)
                      _MentionPicker(
                        state: widget.state,
                        conversation: active,
                        query: _mentionQuery!,
                        onPick: (RoomMember member) =>
                            _pickMention(active, member),
                      ),
                    if (_replyTo != null && _replyKey == active.key)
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
                                '${context.tr('回复')} ${widget.state.senderNameFor(active, _replyTo!)}：${displayMessageTextIn(context, _replyTo!.text)}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 11.5, color: p.ink3),
                              ),
                            ),
                            if (active.isRoom)
                              TextButton(
                                onPressed: () => setState(
                                  () => _replyMention = !_replyMention,
                                ),
                                style: TextButton.styleFrom(
                                  foregroundColor: _replyMention
                                      ? p.accent
                                      : p.ink3,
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
                              onPressed: () => setState(() {
                                _replyTo = null;
                                _replyKey = null;
                              }),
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
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: p.accent,
                                    ),
                                  ),
                                ],
                              )
                            : const SizedBox.shrink(
                                key: ValueKey<String>('idle'),
                              ),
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
                          IconButton(
                            tooltip: context.tr('表情'),
                            visualDensity: VisualDensity.compact,
                            onPressed: _sending
                                ? null
                                : () => showStickerPanel(
                                    context,
                                    widget.state,
                                    onSend: (String id) =>
                                        _sendSticker(active, id),
                                  ),
                            icon: Icon(
                              Icons.emoji_emotions_outlined,
                              size: 20,
                              color: p.ink3,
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
                                onKeyEvent: (FocusNode _, KeyEvent event) =>
                                    _handleComposerKey(active, event),
                                child: TextField(
                                  controller: _draftFor(active.key),
                                  focusNode: _composerFocus,
                                  onChanged: (String value) =>
                                      _onComposerChanged(active, value),
                                  minLines: 1,
                                  maxLines: 4,
                                  maxLength: 500,
                                  style: TextStyle(
                                    fontSize: 13.5,
                                    color: p.ink,
                                  ),
                                  decoration: InputDecoration(
                                    isDense: true,
                                    border: InputBorder.none,
                                    counterText: '',
                                    hintText: context.tr('写点什么…'),
                                    hintStyle: TextStyle(
                                      fontSize: 13.5,
                                      color: p.ink3,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(width: 8),
                          // 只让发送按钮跟着输入内容重建，别整屏（含消息列表）跟着每个按键重建。
                          ValueListenableBuilder<TextEditingValue>(
                            valueListenable: _draftFor(active.key),
                            builder:
                                (
                                  BuildContext context,
                                  TextEditingValue value,
                                  Widget? _,
                                ) => MoonButton(
                                  label: context.tr('发送'),
                                  busy: _sending,
                                  onPressed: value.text.trim().isEmpty
                                      ? null
                                      : () => _send(active),
                                ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
        ),
        // 信息栏：236 宽，容器 ≤860 时收起（由外层控制）。
        if (active != null && widget.showInfo)
          Container(
            width: 236,
            decoration: BoxDecoration(
              color: p.bg,
              border: Border(left: BorderSide(color: p.line)),
            ),
            child: active.isRoom
                ? _RoomInfo(
                    key: ValueKey<int>(active.targetId),
                    state: widget.state,
                    roomId: active.targetId,
                  )
                : SingleChildScrollView(
                    child: ProfilePanel(
                      state: widget.state,
                      accountId: active.targetId,
                      onMessage: () => _composerFocus.requestFocus(),
                    ),
                  ),
          ),
      ],
    );
  }
}

/// 消息列表的选中控件：保留框选能力，但右键时不再弹系统工具条，
/// 菜单统一由 [_MessageListState._menu] 出。
class _NoToolbarSelectionControls extends EmptyTextSelectionControls
    with TextSelectionHandleControls {}

final TextSelectionControls _noToolbarSelectionControls =
    _NoToolbarSelectionControls();

class _MessageList extends StatefulWidget {
  const _MessageList({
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
  State<_MessageList> createState() => _MessageListState();
}

class _MessageListState extends State<_MessageList> {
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
      contextMenuBuilder: (
        BuildContext context,
        SelectableRegionState state,
      ) => const SizedBox.shrink(),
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
    return _HoverBubble(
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

/// S4 群信息：群名、群主、成员、邀请、退群 / 移人。
class _RoomInfo extends StatefulWidget {
  const _RoomInfo({super.key, required this.state, required this.roomId});

  final AppState state;
  final int roomId;

  @override
  State<_RoomInfo> createState() => _RoomInfoState();
}

class _RoomInfoState extends State<_RoomInfo> {
  String? _inviteError;

  /// 成员行上的错误（移除/邀请失败）。
  String? _memberError;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// 数据都由状态层持有：这里只触发加载，不在视图里存第二份。
  /// 顺序执行：两个都完成时各自 notify，成员列表不会因为先到的群详情而空着。
  Future<void> _load() async {
    try {
      await widget.state.loadRoom(widget.roomId);
      await widget.state.loadMembers(widget.roomId, force: true);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _inviteError = e.displayText);
      }
    }
  }

  Future<void> _openInvite() async {
    final RoomDetail? detail = widget.state.roomOf(widget.roomId);
    final int count = widget.state.membersOf(widget.roomId)?.total ??
        detail?.memberCount ??
        0;
    if (detail != null && detail.memberLimit > 0 && count >= detail.memberLimit) {
      setState(
        () => _memberError = trArgs(context, '群已满 {limit} 人', <String, String>{
          'limit': '${detail.memberLimit}',
        }),
      );
      return;
    }
    final Set<int> memberIds =
        (widget.state.membersOf(widget.roomId)?.items ?? const <RoomMember>[])
            .map((RoomMember m) => m.accountId)
            .toSet();
    final List<int>? picked = await showFriendPicker(
      context,
      state: widget.state,
      exclude: memberIds,
      multi: false,
    );
    if (picked == null || picked.isEmpty || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _memberError = null;
    });
    try {
      // `addMember` 已经把成员刷新过了，这里不再整群重拉。
      await widget.state.addMember(widget.roomId, picked.first);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _memberError = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _leave() async {
    setState(() => _busy = true);
    try {
      // 退群是显式动作：状态层会把当前会话清掉，不再用 `-1` 哨兵通知外层。
      await widget.state.leaveRoom(widget.roomId);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _inviteError = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final int me = widget.state.account?.accountId ?? 0;
    final RoomDetail? detail = widget.state.roomOf(widget.roomId);
    final Paged<RoomMember>? members = widget.state.membersOf(widget.roomId);
    final bool isOwner = detail?.ownerAccountId == me;
    final int limit = detail?.memberLimit ?? 0;
    // 邀请/移除后 `loadMembers` 已刷新总数，群详情里的旧值会滞后。
    final int count = members?.total ?? detail?.memberCount ?? 0;
    final bool full = limit > 0 && count >= limit;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
      children: <Widget>[
        Text(
          widget.state.conversationOf('room:${widget.roomId}')?.title ??
              context.tr('群'),
          style: TextStyle(
            fontSize: 14.5,
            fontWeight: FontWeight.w600,
            color: p.ink,
          ),
        ),
        const SizedBox(height: 4),
        MonoText(
          limit > 0
              ? trArgs(
                  context,
                  '群号 {id} · {m}/{limit} 人',
                  <String, String>{
                    'id': groupNumberLabel(widget.roomId),
                    'm': '$count',
                    'limit': '$limit',
                  },
                )
              : trArgs(
                  context,
                  '群号 {id} · {m} 人',
                  <String, String>{
                    'id': groupNumberLabel(widget.roomId),
                    'm': '$count',
                  },
                ),
        ),
        if (detail?.description != null &&
            detail!.description!.trim().isNotEmpty) ...<Widget>[
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: p.line),
            ),
            child: Text(
              detail.description!,
              style: TextStyle(fontSize: 12.5, height: 1.6, color: p.ink2),
            ),
          ),
        ],
        const SizedBox(height: 16),
        Text(
          context.tr('成员'),
          style: TextStyle(fontSize: 11, letterSpacing: 1, color: p.ink3),
        ),
        const SizedBox(height: 6),
        for (final RoomMember m in members?.items ?? const <RoomMember>[])
          InkWell(
            onTap: () => widget.state.openProfile(m.accountId),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(
                children: <Widget>[
                  MoonAvatar(
                    name: m.displayName,
                    seed: m.accountId,
                    avatar: widget.state.avatarOf(m.accountId),
                    size: 24,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      m.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, color: p.ink),
                    ),
                  ),
                  if (m.accountId == detail?.ownerAccountId)
                    MoonTag(text: context.tr('群主'), strong: true),
                  if (isOwner && m.accountId != me)
                    IconButton(
                      tooltip: context.tr('移除'),
                      visualDensity: VisualDensity.compact,
                      onPressed: _busy
                          ? null
                          : () async {
                              setState(() {
                                _busy = true;
                                _memberError = null;
                              });
                              try {
                                await widget.state.removeMember(
                                  widget.roomId,
                                  m.accountId,
                                );
                              } on ApiException catch (e) {
                                if (mounted) {
                                  setState(() => _memberError = e.displayText);
                                }
                              } finally {
                                if (mounted) {
                                  setState(() => _busy = false);
                                }
                              }
                            },
                      icon: Icon(
                        Icons.person_remove_outlined,
                        size: 14,
                        color: p.accent,
                      ),
                    ),
                ],
              ),
            ),
          ),
        // 成员接口是唯一分页的接口（默认 50）；超过一页时明确告诉用户，别假装是全部。
        if ((members?.total ?? 0) > (members?.items.length ?? 0))
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: MonoText(
              trArgs(context, '仅显示前 {n} 位，共 {m} 位', <String, String>{
                'n': '${members!.items.length}',
                'm': '${members.total}',
              }),
            ),
          ),
        Opacity(
          opacity: full || _busy ? 0.4 : 1,
          child: InkWell(
            onTap: full || _busy ? null : _openInvite,
            borderRadius: BorderRadius.circular(18),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                children: <Widget>[
                  Container(
                    width: 24,
                    height: 24,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: p.line),
                    ),
                    child: Icon(Icons.add, size: 14, color: p.ink3),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    context.tr('邀请'),
                    style: TextStyle(fontSize: 12.5, color: p.ink3),
                  ),
                ],
              ),
            ),
          ),
        ),
        if (full)
          Padding(
            padding: const EdgeInsets.only(left: 2, top: 2),
            child: Text(
              trArgs(context, '群已满 {limit} 人', <String, String>{
                'limit': '$limit',
              }),
              style: TextStyle(fontSize: 11, color: p.ink3),
            ),
          ),
        const SizedBox(height: 16),
        if (_memberError != null) ...<Widget>[
          Text(
            context.tr(_memberError!),
            style: TextStyle(fontSize: 11, color: p.accent),
          ),
          const SizedBox(height: 8),
        ],
        if (_inviteError != null) ...<Widget>[
          Text(
            context.tr(_inviteError!),
            style: TextStyle(fontSize: 11, color: p.accent),
          ),
          const SizedBox(height: 8),
        ],
        const SizedBox(height: 16),
        if (isOwner)
          Align(
            alignment: Alignment.centerLeft,
            child: Tooltip(
              message: context.tr('群主不能退群：V1 没有群主转让，也没有解散群'),
              child: Opacity(
                opacity: 0.4,
                child: MoonButton(
                  label: context.tr('退群'),
                  kind: MoonButtonKind.secondary,
                  small: true,
                  onPressed: null,
                ),
              ),
            ),
          )
        else
          MoonButton(
            label: context.tr('退群'),
            kind: MoonButtonKind.secondary,
            small: true,
            onPressed: _busy ? null : _leave,
          ),
        const SizedBox(height: 8),
        Text(
          isOwner
              ? context.tr('群主不能退群（V1 没有转让）。')
              : context.tr('邀请即入群，不需要对方同意。'),
          style: TextStyle(fontSize: 11, height: 1.5, color: p.ink3),
        ),
      ],
    );
  }
}

/// 会话标题旁的头像：私聊是对方；群聊是前三位成员叠在一起，超出用 +N。
class _ConversationMark extends StatelessWidget {
  const _ConversationMark({required this.state, required this.conversation});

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

/// 群聊输入 `@` 后的成员候选：按前缀过滤，点一个把 `@前缀` 替换成 `@显示名 `。
class _MentionPicker extends StatelessWidget {
  const _MentionPicker({
    required this.state,
    required this.conversation,
    required this.query,
    required this.onPick,
  });

  final AppState state;
  final Conversation conversation;
  final String query;
  final ValueChanged<RoomMember> onPick;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final int me = state.account?.accountId ?? 0;
    final String needle = query.toLowerCase();
    final List<RoomMember> members =
        (state.membersOf(conversation.targetId)?.items ?? const <RoomMember>[])
            .where(
              (RoomMember m) =>
                  m.accountId != me &&
                  (needle.isEmpty ||
                      m.displayName.toLowerCase().contains(needle)),
            )
            .take(8)
            .toList(growable: false);
    if (members.isEmpty) {
      return const SizedBox.shrink();
    }
    return Container(
      constraints: const BoxConstraints(maxHeight: 168),
      decoration: BoxDecoration(
        color: p.surface,
        border: Border(top: BorderSide(color: p.line)),
      ),
      child: ListView(
        padding: const EdgeInsets.symmetric(vertical: 4),
        children: <Widget>[
          for (final RoomMember m in members)
            InkWell(
              onTap: () => onPick(m),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 16,
                  vertical: 6,
                ),
                child: Row(
                  children: <Widget>[
                    MoonAvatar(
                      name: m.displayName,
                      seed: m.accountId,
                      avatar: state.avatarOf(m.accountId),
                      size: 24,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        m.displayName,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 12.5, color: p.ink),
                      ),
                    ),
                    MonoText('#${shortAccountId(m.accountId)}', color: p.ink3),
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
class _HoverBubble extends StatefulWidget {
  const _HoverBubble({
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
  State<_HoverBubble> createState() => _HoverBubbleState();
}

class _HoverBubbleState extends State<_HoverBubble> {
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

  /// 引用块：原发送者 + 原文摘要；只显示就够，不提供越权定位。
  Widget _quote(BuildContext context) {
    final MoonPalette p = context.moon;
    final MessageReply reply = widget.reply!;
    return Container(
      constraints: const BoxConstraints(minWidth: 120),
      padding: const EdgeInsets.fromLTRB(8, 5, 8, 5),
      decoration: BoxDecoration(
        color: Color.alphaBlend(
          Colors.black.withValues(alpha: 0.05),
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
class _HoverBox extends StatefulWidget {
  const _HoverBox({
    required this.child,
    required this.color,
    required this.hoverColor,
  });

  final Widget child;
  final Color color;
  final Color hoverColor;

  @override
  State<_HoverBox> createState() => _HoverBoxState();
}

class _HoverBoxState extends State<_HoverBox> {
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
class _PresenceSubtitle extends StatefulWidget {
  const _PresenceSubtitle({required this.online});

  final bool online;

  @override
  State<_PresenceSubtitle> createState() => _PresenceSubtitleState();
}

class _PresenceSubtitleState extends State<_PresenceSubtitle>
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
  void didUpdateWidget(covariant _PresenceSubtitle oldWidget) {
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
