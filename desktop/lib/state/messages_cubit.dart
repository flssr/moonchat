import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import 'chat_models.dart';
import 'conversations_cubit.dart';

/// Merge result of one realtime or backfilled message.
enum MessageApply { applied, gap, needSync }

class MessagesState extends Equatable {
  const MessagesState({
    this.byConversation = const <String, List<ChatMessage>>{},
    this.historyLoading = const <String>{},
    this.historyDone = const <String>{},
    this.historyFailed = const <String>{},
  });

  /// Inner lists stay mutable on purpose: messages are claimed, sorted and
  /// trimmed in place, and notifications are explicit, so structural copies
  /// happen only when a conversation key is added or the map is replaced.
  final Map<String, List<ChatMessage>> byConversation;

  /// History paging bookkeeping: one fetch per conversation at a time, an
  /// empty page marks the end, and a failure pauses retries.
  final Set<String> historyLoading;
  final Set<String> historyDone;
  final Set<String> historyFailed;

  MessagesState copyWith({
    Map<String, List<ChatMessage>>? byConversation,
    Set<String>? historyLoading,
    Set<String>? historyDone,
    Set<String>? historyFailed,
  }) => MessagesState(
    byConversation: byConversation ?? this.byConversation,
    historyLoading: historyLoading ?? this.historyLoading,
    historyDone: historyDone ?? this.historyDone,
    historyFailed: historyFailed ?? this.historyFailed,
  );

  @override
  List<Object?> get props => <Object?>[
    byConversation,
    historyLoading,
    historyDone,
    historyFailed,
  ];
}

/// Owns per-conversation message lists: history paging (`before_seq`),
/// catch-up (`after_seq`), gap repair, realtime message application, sending
/// and the 200-message window trim for unopened conversations.
class MessagesCubit extends Cubit<MessagesState> {
  MessagesCubit({
    required this._api,
    required this._conversations,
    required this._currentToken,
    required this._currentAccountId,
    required this._activeConversationKey,
    required this._windowFocused,
    required this._isSyncing,
    required this._removeTypingThrottle,
    required this._onCacheSave,
    required this._onLoudState,
  }) : super(const MessagesState());

  final ApiClient _api;
  final ConversationsCubit _conversations;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final String? Function() _activeConversationKey;
  final bool Function() _windowFocused;
  final bool Function() _isSyncing;
  final void Function(String key) _removeTypingThrottle;
  final void Function() _onCacheSave;
  final void Function() _onLoudState;

  /// One catch-up per conversation; concurrent callers share the same future
  /// so selecting, snapshot backfill and history load do not each refetch.
  final Map<String, Future<bool>> _catchUps = <String, Future<bool>>{};

  /// Catch-ups blocked by a permanent visibility hole: (latestSeq, runEnd).
  final Map<String, (int, int)> _catchUpStuck = <String, (int, int)>{};

  /// Max pages per open (100 messages each). Extreme backlogs converge over
  /// several opens instead of amplifying one open into dozens of requests.
  static const int _catchUpPageLimit = 10;

  // bloc skips deep-equal emits; nothing here relies on an emit landing:
  // inner lists mutate in place behind retained instances, structural map
  // changes are never deep-equal, and UI refresh is the explicit _notify()
  // call, never a side effect of emit.
  void _emitNext(MessagesState next) {
    if (isClosed) {
      return;
    }
    emit(next);
  }

  void _notify() {
    if (isClosed) {
      return;
    }
    _onLoudState();
  }

  Map<String, List<ChatMessage>> get byConversation => state.byConversation;

  Iterable<String> get conversationKeys => state.byConversation.keys;

  List<ChatMessage> messagesOf(String key) =>
      state.byConversation[key] ?? const <ChatMessage>[];

  bool isHistoryLoading(String key) => state.historyLoading.contains(key);

  bool isHistoryDone(String key) => state.historyDone.contains(key);

  bool isHistoryFailed(String key) => state.historyFailed.contains(key);

  /// Single definition of "the session this call started for is gone": the
  /// cubit closed or the account moved on. A login-JWT renewal rotates the
  /// token for the SAME account and is NOT a session replacement — pages
  /// fetched for this account stay valid and their bookkeeping must complete.
  bool _sessionReplaced(int? me) => isClosed || _currentAccountId() != me;

  void clearHistoryFailure(String key) {
    if (!state.historyFailed.contains(key)) {
      return;
    }
    final Set<String> next = <String>{...state.historyFailed}..remove(key);
    _emitNext(state.copyWith(historyFailed: Set<String>.unmodifiable(next)));
  }

  List<ChatMessage> _listFor(String key) {
    final List<ChatMessage>? existing = state.byConversation[key];
    if (existing != null) {
      return existing;
    }
    final List<ChatMessage> created = <ChatMessage>[];
    _emitNext(
      state.copyWith(
        byConversation: Map<String, List<ChatMessage>>.unmodifiable(
          <String, List<ChatMessage>>{...state.byConversation, key: created},
        ),
      ),
    );
    return created;
  }

  void clearMessages() {
    _emitNext(
      state.copyWith(byConversation: const <String, List<ChatMessage>>{}),
    );
  }

  void clearHistoryFlags() {
    _emitNext(
      state.copyWith(
        historyLoading: const <String>{},
        historyDone: const <String>{},
        historyFailed: const <String>{},
      ),
    );
  }

  void cancelCatchUps() {
    _catchUps.clear();
    _catchUpStuck.clear();
  }

  void clearCatchUpStuck(String key) => _catchUpStuck.remove(key);

  /// Restores the per-account cache; lists are re-sorted because cache order
  /// is not trusted.
  void restoreMessages(Map<String, List<ChatMessage>> parsed) {
    final Map<String, List<ChatMessage>> next = <String, List<ChatMessage>>{};
    parsed.forEach((String key, List<ChatMessage> list) {
      if (list.isEmpty) {
        return;
      }
      list.sort(_compareMessages);
      next[key] = list;
    });
    _emitNext(
      state.copyWith(
        byConversation: Map<String, List<ChatMessage>>.unmodifiable(next),
      ),
    );
  }

  /// Merges one realtime/backfill message; on `gap` the caller repairs via
  /// `after_seq` first and does not apply the unread delta.
  MessageApply applyMessage(MessageRecord message, {bool fromHistory = false}) {
    final String key = message.conversationKey;
    final int me = _currentAccountId() ?? 0;
    final bool mine = message.senderId == me;
    final ConversationState? current = _conversations.stateOf(key);
    if (current == null) {
      if (!_isSyncing()) {
        // Claim the local bubble / paint the open conversation first, then
        // resync for the authoritative state.
        upsertUi(message);
        return MessageApply.needSync;
      }
      _conversations.putState(
        ConversationState(
          conversationId: message.conversationId,
          readSeq: 0,
          latestSeq: message.convSeq,
          unreadCount: mine ? 0 : (fromHistory ? 1 : message.unreadDelta),
          conversationType: message.conversationType,
          conversationRef: message.conversationRef,
          latestMessage: message,
        ),
      );
      upsertUi(message);
      if (!mine) {
        _conversations.afterPeerMessage(key, message);
      }
      return MessageApply.applied;
    }
    if (message.convSeq <= current.latestSeq) {
      // Duplicate/backfill: upsert the UI by message_id only, unread untouched.
      upsertUi(message);
      return MessageApply.applied;
    }
    if (message.convSeq > current.latestSeq + 1) {
      upsertUi(message);
      return MessageApply.gap;
    }
    final int delta = mine
        ? 0
        : (fromHistory
              ? 1
              : (message.unreadDelta < 0 ? 0 : message.unreadDelta));
    _conversations.putState(
      ConversationState(
        conversationId: message.conversationId.isEmpty
            ? current.conversationId
            : message.conversationId,
        readSeq: current.readSeq,
        latestSeq: message.convSeq,
        unreadCount: current.unreadCount + delta,
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        latestMessage: message,
      ),
    );
    upsertUi(message);
    if (!mine) {
      _conversations.afterPeerMessage(key, message);
    }
    return MessageApply.applied;
  }

  /// Message landing in the UI: dedupes by [MessageRecord.messageId] only; own
  /// echoes claim the pending bubble via `client_message_id`.
  void upsertUi(MessageRecord message) {
    final String key = message.conversationKey;
    _catchUpStuck.remove(key);
    final bool active = key == _activeConversationKey();
    final List<ChatMessage>? list = state.byConversation[key];
    if (list != null) {
      for (final ChatMessage known in list) {
        if (known.serverIdText == message.messageId) {
          return;
        }
        if (known.serverIdText == null &&
            known.mine &&
            message.clientMessageId != null &&
            known.clientMessageId == message.clientMessageId) {
          known
            ..serverIdText = message.messageId
            ..convSeq = message.convSeq
            ..sentAt = message.sentAt ?? known.sentAt
            ..state = MessageState.sent
            ..replyTo = message.replyTo ?? known.replyTo;
          list.sort(_compareMessages);
          _onCacheSave();
          _notify();
          return;
        }
      }
    }
    final List<ChatMessage> target = list ?? _listFor(key);
    target.add(
      ChatMessage(
        localId: 'srv:${message.messageId}',
        conversationKey: key,
        text: message.text,
        sentAt: message.sentAt ?? DateTime.now().toUtc(),
        state: MessageState.sent,
        mine: message.senderId == _currentAccountId(),
        senderAccountId: message.senderId,
        serverIdText: message.messageId.isEmpty ? null : message.messageId,
        convSeq: message.convSeq,
        clientMessageId: message.clientMessageId,
        replyTo: message.replyTo,
      ),
    );
    target.sort(_compareMessages);
    // Unopened conversations keep only the last screen; realtime events must
    // not accumulate the whole history in memory.
    if (!active && target.length > 200) {
      target.removeRange(0, target.length - 200);
    }
    _onCacheSave();
    _notify();
    // Message just arrived while the conversation is open and the window is
    // focused: the 200ms read window may expire before history lands, so top
    // it up here; a background window must not silently report read now.
    if (active && _windowFocused() && _conversations.unreadFor(key) > 0) {
      _conversations.scheduleReadReport(key);
    }
  }

  static int _compareMessages(ChatMessage a, ChatMessage b) {
    final int? sa = a.convSeq;
    final int? sb = b.convSeq;
    if (sa != null && sb != null && sa != sb) {
      return sa.compareTo(sb);
    }
    return a.sentAt.compareTo(b.sentAt);
  }

  /// Backfills from the local `latest_seq`; when it cannot make progress the
  /// next snapshot takes over.
  Future<bool> repairGap(String key, int me) async {
    final String? token = _currentToken();
    final ConversationState? before = _conversations.stateOf(key);
    if (token == null || before == null) {
      return false;
    }
    final List<MessageRecord> page;
    try {
      page = await _api.history(
        token: token,
        conversationType: before.conversationType,
        conversationRef: before.conversationRef,
        afterSeq: before.latestSeq,
        limit: 100,
      );
    } catch (_) {
      return false;
    }
    if (_currentAccountId() != me || !_isSyncing()) {
      return false;
    }
    for (final MessageRecord message in page) {
      if (message.convSeq <= (_conversations.stateOf(key)?.latestSeq ?? 0)) {
        upsertUi(message);
        continue;
      }
      if (applyMessage(message, fromHistory: true) == MessageApply.gap) {
        return false;
      }
    }
    final ConversationState? after = _conversations.stateOf(key);
    return after != null && after.latestSeq > before.latestSeq;
  }

  /// End of the contiguous `conv_seq` run in the loaded list, which writers
  /// keep ascending by `convSeq`; gap upserts must not count as caught up.
  int _localRunEndSeq(String key) {
    final List<int> seqs = <int>[
      for (final ChatMessage message in messagesOf(key))
        if (message.convSeq != null) message.convSeq!,
    ];
    int i = 1;
    while (i < seqs.length && seqs[i] <= seqs[i - 1] + 1) {
      i += 1;
    }
    return seqs.isEmpty ? 0 : seqs[i - 1];
  }

  /// One catch-up per conversation; concurrent callers share the same future.
  Future<bool> catchUpToLatest(String key) {
    final Future<bool>? running = _catchUps[key];
    if (running != null) {
      return running;
    }
    late final Future<bool> future;
    future = _runCatchUp(key).whenComplete(() {
      if (identical(_catchUps[key], future)) {
        _catchUps.remove(key);
      }
    });
    _catchUps[key] = future;
    return future;
  }

  /// Catches the local tail up to `latest_seq` via `after_seq` (newest page
  /// when nothing is loaded). Returns whether a gap was handled; already
  /// up-to-date conversations issue no request at all.
  Future<bool> _runCatchUp(String key) async {
    final ConversationState? convState = _conversations.stateOf(key);
    final String? token = _currentToken();
    final int me = _currentAccountId() ?? 0;
    if (convState == null || token == null || isClosed) {
      return false;
    }
    final int runEnd = _localRunEndSeq(key);
    final bool empty = runEnd == 0;
    if (empty ? convState.latestSeq <= 0 : runEnd >= convState.latestSeq) {
      return false;
    }
    if (_catchUpStuck[key] == (convState.latestSeq, runEnd)) {
      return false;
    }
    _catchUpStuck.remove(key);
    try {
      if (empty) {
        // Nothing loaded locally: fetch the newest page instead of paging
        // from the oldest.
        final List<MessageRecord> page = await _api.history(
          token: token,
          conversationType: convState.conversationType,
          conversationRef: convState.conversationRef,
          limit: 100,
        );
        if (_sessionReplaced(me)) {
          return false;
        }
        for (final MessageRecord message in page) {
          upsertUi(message);
        }
        return true;
      }
      int cursor = runEnd;
      for (int pageIndex = 0; pageIndex < _catchUpPageLimit; pageIndex++) {
        final int target =
            _conversations.stateOf(key)?.latestSeq ?? convState.latestSeq;
        if (cursor >= target) {
          break;
        }
        final List<MessageRecord> page = await _api.history(
          token: token,
          conversationType: convState.conversationType,
          conversationRef: convState.conversationRef,
          afterSeq: cursor,
          limit: 100,
        );
        if (_sessionReplaced(me)) {
          return false;
        }
        for (final MessageRecord message in page) {
          upsertUi(message);
        }
        if (page.isEmpty || page.first.convSeq > cursor + 1) {
          // conv_seq commits are serialized, so withheld seqs sit below this
          // account's visibility floor for good; refetching never converges.
          _catchUpStuck[key] = (target, cursor);
          return false;
        }
        cursor = page.last.convSeq;
        if (page.length < 100) {
          break;
        }
      }
      return true;
    } catch (_) {
      // A failed catch-up leaves unread alone; the next open or snapshot
      // retries.
      return false;
    }
  }

  /// Pages one step back when opening: the cursor is the smallest loaded
  /// `conv_seq`. Repeated calls keep paging older; an empty page or no new
  /// messages marks the end. With [open] true, gaps after the local tail are
  /// caught up first, and a successful catch-up skips old-page fetching.
  Future<void> loadHistory(Conversation conv, {bool open = false}) async {
    final String? token = _currentToken();
    final int? me = _currentAccountId();
    if (token == null ||
        isClosed ||
        state.historyLoading.contains(conv.key) ||
        (!open && state.historyDone.contains(conv.key)) ||
        state.historyFailed.contains(conv.key)) {
      return;
    }
    _emitNext(
      state.copyWith(
        historyLoading: Set<String>.unmodifiable(<String>{
          ...state.historyLoading,
          conv.key,
        }),
      ),
    );
    try {
      if (open && await catchUpToLatest(conv.key)) {
        return;
      }
      if (state.historyDone.contains(conv.key)) {
        return;
      }
      final List<ChatMessage> existing = messagesOf(conv.key);
      int? before;
      for (final ChatMessage message in existing) {
        final int? seq = message.convSeq;
        if (seq != null && (before == null || seq < before)) {
          before = seq;
        }
      }
      final List<MessageRecord> page = await _api.history(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
        beforeSeq: before,
      );
      if (_sessionReplaced(me)) {
        return;
      }
      final int beforeCount = existing.length;
      for (final MessageRecord message in page) {
        upsertUi(message);
      }
      if (page.isEmpty ||
          (state.byConversation[conv.key]?.length ?? 0) == beforeCount) {
        _emitNext(
          state.copyWith(
            historyDone: Set<String>.unmodifiable(<String>{
              ...state.historyDone,
              conv.key,
            }),
          ),
        );
      }
    } catch (_) {
      // Stop on failure instead of hammering inside scroll; reopening the
      // conversation clears the mark. A replaced session never inherits it.
      if (!_sessionReplaced(me)) {
        _emitNext(
          state.copyWith(
            historyFailed: Set<String>.unmodifiable(<String>{
              ...state.historyFailed,
              conv.key,
            }),
          ),
        );
      }
    } finally {
      // Logout/switchAccount clear the history flags themselves and must not
      // see emits or notifications from the superseded fetch; a same-account
      // token renewal is not a replacement, so the cleanup below still runs.
      if (!_sessionReplaced(me)) {
        final Set<String> nextLoading = <String>{...state.historyLoading}
          ..remove(conv.key);
        _emitNext(
          state.copyWith(historyLoading: Set<String>.unmodifiable(nextLoading)),
        );
        if (conv.key == _activeConversationKey() &&
            _conversations.unreadFor(conv.key) > 0) {
          _conversations.scheduleReadReport(conv.key);
        }
        _notify();
      }
    }
  }

  /// Inserts a "sending" bubble locally first; the REST response settles it,
  /// and failures keep the body for retry.
  Future<void> sendMessage(
    Conversation conv,
    String text, {
    ChatMessage? replyTo,
  }) async {
    final String body = text.trim();
    if (body.isEmpty) {
      return;
    }
    // The peer clears the typing hint on delivery; the next message does not
    // have to wait out the throttle again.
    _removeTypingThrottle(conv.key);
    _conversations.removeDraft(conv.key);
    final int stamp = DateTime.now().microsecondsSinceEpoch;
    // Only messages settled on the server can be quoted; a local "sending"
    // bubble has no message_id yet.
    final MessageReply? reply = replyTo == null || replyTo.serverIdText == null
        ? null
        : MessageReply(
            messageId: replyTo.serverIdText!,
            senderId: replyTo.senderAccountId,
            text: replyTo.text,
          );
    final ChatMessage local = ChatMessage(
      localId: '$stamp-${conv.key}',
      conversationKey: conv.key,
      text: body,
      sentAt: DateTime.now().toUtc(),
      state: MessageState.sending,
      mine: true,
      senderAccountId: _currentAccountId() ?? 0,
      clientMessageId: '$stamp-${conv.key}',
      replyTo: reply,
    );
    _append(local);
    await _writeMessage(conv, local);
  }

  Future<void> retryMessage(Conversation conv, ChatMessage message) async {
    message.state = MessageState.sending;
    _notify();
    await _writeMessage(conv, message);
  }

  /// Sending goes through Biz REST; retries reuse the same
  /// `client_message_id` and the server dedupes by it.
  Future<void> _writeMessage(Conversation conv, ChatMessage message) async {
    final String? token = _currentToken();
    try {
      if (token == null) {
        throw ApiException(code: 'unauthenticated', message: 'signed out');
      }
      final String clientMessageId = message.clientMessageId ??=
          '${DateTime.now().microsecondsSinceEpoch}-${conv.key}';
      final MessageRecord sent = await _api.sendMessage(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
        text: message.text,
        clientMessageId: clientMessageId,
        replyToMessageId: message.replyTo?.messageId,
      );
      upsertUi(sent);
      message
        ..state = MessageState.sent
        ..serverIdText ??= sent.messageId
        ..convSeq ??= sent.convSeq
        ..sentAt = sent.sentAt ?? message.sentAt
        ..replyTo = sent.replyTo ?? message.replyTo;
      _conversations.bumpAfterOwnSend(conv.key, sent);
    } on ApiException catch (error) {
      if (error.code == 'conflict' && await _claimSentConflict(conv, message)) {
        return;
      }
      message.state = MessageState.failed;
      rethrow;
    } catch (_) {
      message.state = MessageState.failed;
      rethrow;
    } finally {
      _notify();
      _onCacheSave();
    }
  }

  /// A retry hitting "already committed": claim the message back from the
  /// newest page by `client_message_id`.
  Future<bool> _claimSentConflict(
    Conversation conv,
    ChatMessage message,
  ) async {
    final String? token = _currentToken();
    if (token == null) {
      return false;
    }
    try {
      final List<MessageRecord> page = await _api.history(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
      );
      for (final MessageRecord sent in page) {
        if (sent.clientMessageId != message.clientMessageId) {
          continue;
        }
        upsertUi(sent);
        message
          ..state = MessageState.sent
          ..serverIdText ??= sent.messageId
          ..convSeq ??= sent.convSeq
          ..sentAt = sent.sentAt ?? message.sentAt
          ..replyTo = sent.replyTo ?? message.replyTo;
        _conversations.bumpAfterOwnSend(conv.key, sent);
        _notify();
        _onCacheSave();
        return true;
      }
    } catch (_) {
      // Unclaimed sends stay failed for a manual retry.
    }
    return false;
  }

  void _append(ChatMessage message) {
    _listFor(message.conversationKey).add(message);
    _notify();
    _onCacheSave();
  }
}
