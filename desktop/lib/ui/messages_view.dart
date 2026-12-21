import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../greeting.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../stickers.dart';
import '../theme.dart';
import 'messages/conversation_sidebar.dart';
import 'messages/message_composer.dart';
import 'messages/message_list.dart';
import 'messages/message_widgets.dart';
import 'messages/room_info_panel.dart';
import 'profile_panel.dart';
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
          ConversationSidebar(
            state: widget.state,
            onToggleList: widget.onToggleList,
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
                          ConversationMark(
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
                                PresenceSubtitle(online: peerOnline)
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
                        child: MessageList(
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
                    MessageComposer(
                      state: widget.state,
                      conversation: active,
                      controller: _draftFor(active.key),
                      focusNode: _composerFocus,
                      typing: typing,
                      sending: _sending,
                      sendError: _sendErrors[active.key],
                      mentionQuery: _mentionQuery,
                      replyTo: _replyKey == active.key ? _replyTo : null,
                      replyMention: _replyMention,
                      onChanged: (String value) =>
                          _onComposerChanged(active, value),
                      onKeyEvent: (FocusNode _, KeyEvent event) =>
                          _handleComposerKey(active, event),
                      onPickMention: (RoomMember member) =>
                          _pickMention(active, member),
                      onToggleReplyMention: () =>
                          setState(() => _replyMention = !_replyMention),
                      onCancelReply: () => setState(() {
                        _replyTo = null;
                        _replyKey = null;
                      }),
                      onSendSticker: (String id) => _sendSticker(active, id),
                      onSend: () => _send(active),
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
                ? RoomInfoPanel(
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
