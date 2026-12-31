import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../account_id.dart';
import '../api/api_client.dart';
import '../api/models.dart';
import '../i18n/moon_strings.dart';
import '../notify.dart';
import '../stickers.dart';
import '../util/timer_registry.dart';
import 'chat_models.dart';

class ConversationsState extends Equatable {
  const ConversationsState({
    this.states = const <String, ConversationState>{},
    this.drafts = const <String, String>{},
    this.dmTitles = const <String, String>{},
    this.mentioned = const <String>{},
    this.pendingReadReports = const <String>{},
  });

  /// Full server conversation states: unread, read_seq, latest_seq and the
  /// preview all come only from these.
  final Map<String, ConversationState> states;
  final Map<String, String> drafts;
  final Map<String, String> dmTitles;

  /// Rooms where someone mentioned me; cleared on open and account switch.
  final Set<String> mentioned;

  /// Conversations whose read report waits for the merge timer.
  final Set<String> pendingReadReports;

  ConversationsState copyWith({
    Map<String, ConversationState>? states,
    Map<String, String>? drafts,
    Map<String, String>? dmTitles,
    Set<String>? mentioned,
    Set<String>? pendingReadReports,
  }) => ConversationsState(
    states: states ?? this.states,
    drafts: drafts ?? this.drafts,
    dmTitles: dmTitles ?? this.dmTitles,
    mentioned: mentioned ?? this.mentioned,
    pendingReadReports: pendingReadReports ?? this.pendingReadReports,
  );

  @override
  List<Object?> get props => <Object?>[
    states,
    drafts,
    dmTitles,
    mentioned,
    pendingReadReports,
  ];
}

/// Owns conversation-list state: server conversation states (unread, read and
/// latest seq), drafts, DM titles, mention badges, merged read reporting and
/// the periodic unread-snapshot refresh.
class ConversationsCubit extends Cubit<ConversationsState> {
  ConversationsCubit({
    required this._api,
    required this._notifier,
    required this._currentToken,
    required this._currentAccountId,
    required this._currentDisplayName,
    required this._friends,
    required this._rooms,
    required this._blocked,
    required this._roomMemberCountOf,
    required this._messageKeys,
    required this._messagesOf,
    required this._isHiddenAt,
    required this._activeConversationKey,
    required this._isMessagesView,
    required this._windowFocused,
    required this._notifyOnMessage,
    required this._languageCode,
    required this._isSyncing,
    required this._isRealtimeUp,
    required this._catchUpToLatest,
    required this._onCacheSave,
    required this._onLoudState,
    TimerRegistry? timers,
    this._snapshotInterval = const Duration(minutes: 1),
    this._readReportDelay = const Duration(milliseconds: 200),
  }) : _timers = timers ?? TimerRegistry(),
       _ownsTimers = timers == null,
       super(const ConversationsState());

  static const String readReportTimerKey = 'read_report';
  static const String snapshotTimerKey = 'snapshot';

  final ApiClient _api;
  final MessageNotifier _notifier;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final String Function() _currentDisplayName;
  final List<Friendship> Function() _friends;
  final List<Room> Function() _rooms;
  final Set<int> Function() _blocked;
  final int? Function(int roomId) _roomMemberCountOf;
  final Iterable<String> Function() _messageKeys;
  final List<ChatMessage> Function(String key) _messagesOf;
  final bool Function(String key, int latestSeq) _isHiddenAt;
  final String? Function() _activeConversationKey;
  final bool Function() _isMessagesView;
  final bool Function() _windowFocused;
  final bool Function() _notifyOnMessage;
  final String Function() _languageCode;
  final bool Function() _isSyncing;
  final bool Function() _isRealtimeUp;
  final Future<bool> Function(String key) _catchUpToLatest;
  final void Function() _onCacheSave;
  final void Function() _onLoudState;
  final TimerRegistry _timers;
  final bool _ownsTimers;
  final Duration _snapshotInterval;
  final Duration _readReportDelay;

  // bloc skips deep-equal emits; no flow relies on a skipped emit landing:
  // UI refresh is always the explicit _notify() call at the same site the
  // facade called notifyListeners pre-extraction, and a skipped emit only
  // retains a deep-equal state that reads identically.
  void _emitNext(ConversationsState next) {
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

  Map<String, ConversationState> get states => state.states;
  Map<String, String> get drafts => state.drafts;
  Map<String, String> get dmTitles => state.dmTitles;
  Set<String> get mentioned => state.mentioned;

  ConversationState? stateOf(String key) => state.states[key];

  int latestSeqOf(String key) => state.states[key]?.latestSeq ?? 0;

  int unreadFor(String key) => state.states[key]?.unreadCount ?? 0;

  bool isMentioned(String key) => state.mentioned.contains(key);

  /// Raw state write for the message merge engine; it notifies on its own.
  void putState(ConversationState next) {
    _emitNext(
      state.copyWith(
        states: Map<String, ConversationState>.unmodifiable(
          <String, ConversationState>{
            ...state.states,
            next.conversationKey: next,
          },
        ),
      ),
    );
  }

  void removeState(String key) {
    if (!state.states.containsKey(key)) {
      return;
    }
    final Map<String, ConversationState> next = <String, ConversationState>{
      ...state.states,
    }..remove(key);
    _emitNext(
      state.copyWith(states: Map<String, ConversationState>.unmodifiable(next)),
    );
  }

  void clearStates() =>
      _emitNext(state.copyWith(states: const <String, ConversationState>{}));

  void replaceAllStates(Map<String, ConversationState> next) {
    _emitNext(
      state.copyWith(states: Map<String, ConversationState>.unmodifiable(next)),
    );
  }

  /// Unread total per conversation category; the DM/room tab badges use it.
  int unreadForType(String type) => conversations
      .where((Conversation c) => type == 'dm' ? c.type == 'dm' : c.isRoom)
      .fold<int>(0, (int sum, Conversation c) => sum + unreadFor(c.key));

  int get totalUnread => conversations.fold<int>(
    0,
    (int sum, Conversation c) => sum + unreadFor(c.key),
  );

  /// Conversation list: friends first, then joined rooms. Stable order, not
  /// sorted by activity. Blocked peers never show up in the chat UI (they
  /// return after unblock); blocking does not delete the friendship, so the
  /// contacts page still lists them.
  List<Conversation> get conversations {
    final List<Conversation> out = <Conversation>[
      for (final Friendship f in _friends())
        if (!_blocked().contains(f.peerAccountId))
          Conversation(
            type: 'dm',
            targetId: f.peerAccountId,
            title: f.displayName,
          ),
      for (final Room r in _rooms())
        Conversation(
          type: 'room',
          targetId: r.roomId,
          title: r.name,
          ownerAccountId: r.ownerAccountId,
          memberCount: _roomMemberCountOf(r.roomId),
        ),
    ];
    // DM history survives friendship deletion: the removed side gets no
    // notice, so the next friends refresh restores the conversation from
    // local messages, and sending then reports "not friends".
    final Set<String> known = out.map((Conversation c) => c.key).toSet();
    final Set<String> keys = <String>{..._messageKeys(), ...state.states.keys};
    for (final String key in keys) {
      if (!key.startsWith('dm:') || known.contains(key)) {
        continue;
      }
      final int? id = int.tryParse(key.substring(3));
      if (id == null || _blocked().contains(id)) {
        continue;
      }
      out.add(
        Conversation(
          type: 'dm',
          targetId: id,
          title: state.dmTitles[key] ?? '#${shortAccountId(id)}',
        ),
      );
    }
    return out
        .where((Conversation c) => !_isHiddenAt(c.key, latestSeqOf(c.key)))
        .toList();
  }

  Conversation? conversationOf(String key) {
    for (final Conversation c in conversations) {
      if (c.key == key) {
        return c;
      }
    }
    return null;
  }

  /// List preview prefers the last loaded message; without any loaded message
  /// it falls back to the snapshot's `latest_message`.
  ChatMessage? lastMessage(String key) {
    final List<ChatMessage> list = _messagesOf(key);
    if (list.isNotEmpty) {
      return list.last;
    }
    final MessageRecord? latest = stateOf(key)?.latestMessage;
    if (latest == null) {
      return null;
    }
    return ChatMessage(
      localId: 'preview:${latest.messageId}',
      conversationKey: key,
      text: latest.text,
      sentAt: latest.sentAt ?? DateTime.now().toUtc(),
      state: MessageState.sent,
      mine: latest.senderId == _currentAccountId(),
      senderAccountId: latest.senderId,
      serverIdText: latest.messageId,
      convSeq: latest.convSeq,
      replyTo: latest.replyTo,
    );
  }

  String draftFor(String key) => state.drafts[key] ?? '';

  void setDraft(String key, String text) {
    final Map<String, String> next = <String, String>{...state.drafts};
    if (text.trim().isEmpty) {
      next.remove(key);
    } else {
      next[key] = text;
    }
    _emitNext(state.copyWith(drafts: Map<String, String>.unmodifiable(next)));
    _onCacheSave();
    _notify();
  }

  void removeDraft(String key) {
    if (!state.drafts.containsKey(key)) {
      return;
    }
    final Map<String, String> next = <String, String>{...state.drafts}
      ..remove(key);
    _emitNext(state.copyWith(drafts: Map<String, String>.unmodifiable(next)));
  }

  void replaceDrafts(Map<String, String> next) {
    _emitNext(state.copyWith(drafts: Map<String, String>.unmodifiable(next)));
  }

  void clearDrafts() =>
      _emitNext(state.copyWith(drafts: const <String, String>{}));

  void applyFriendTitles(List<Friendship> friends) {
    final Map<String, String> next = <String, String>{...state.dmTitles};
    for (final Friendship f in friends) {
      next['dm:${f.peerAccountId}'] = f.displayName;
    }
    _emitNext(state.copyWith(dmTitles: Map<String, String>.unmodifiable(next)));
  }

  void removeDmTitle(String key) {
    if (!state.dmTitles.containsKey(key)) {
      return;
    }
    final Map<String, String> next = <String, String>{...state.dmTitles}
      ..remove(key);
    _emitNext(state.copyWith(dmTitles: Map<String, String>.unmodifiable(next)));
  }

  void replaceDmTitles(Map<String, String> next) {
    _emitNext(state.copyWith(dmTitles: Map<String, String>.unmodifiable(next)));
  }

  void clearDmTitles() =>
      _emitNext(state.copyWith(dmTitles: const <String, String>{}));

  /// Returns whether a mention badge was actually removed.
  bool clearMention(String key) {
    if (!state.mentioned.contains(key)) {
      return false;
    }
    final Set<String> next = <String>{...state.mentioned}..remove(key);
    _emitNext(state.copyWith(mentioned: Set<String>.unmodifiable(next)));
    return true;
  }

  void addMention(String key) {
    _emitNext(
      state.copyWith(
        mentioned: Set<String>.unmodifiable(<String>{...state.mentioned, key}),
      ),
    );
  }

  void replaceMentioned(Iterable<String> keys) {
    _emitNext(state.copyWith(mentioned: Set<String>.unmodifiable(keys)));
  }

  void clearMentioned() =>
      _emitNext(state.copyWith(mentioned: const <String>{}));

  bool applyReadState(ConversationState next) {
    final String key = next.conversationKey;
    final ConversationState? current = state.states[key];
    if (current != null &&
        (next.readSeq < current.readSeq ||
            next.latestSeq < current.latestSeq)) {
      return false;
    }
    putState(
      ConversationState(
        conversationId: next.conversationId,
        readSeq: next.readSeq,
        latestSeq: next.latestSeq,
        unreadCount: next.unreadCount,
        conversationType: next.conversationType,
        conversationRef: next.conversationRef,
        latestMessage:
            next.latestMessage ??
            (current != null && current.latestSeq == next.latestSeq
                ? current.latestMessage
                : null),
      ),
    );
    _notify();
    _onCacheSave();
    return true;
  }

  /// Own sends also advance the local `latest_seq` so later events can still
  /// be checked for gaps while disconnected.
  void bumpAfterOwnSend(String key, MessageRecord sent) {
    final ConversationState? current = state.states[key];
    if (current == null || sent.convSeq <= current.latestSeq) {
      return;
    }
    putState(
      ConversationState(
        conversationId: sent.conversationId.isEmpty
            ? current.conversationId
            : sent.conversationId,
        readSeq: current.readSeq,
        latestSeq: sent.convSeq,
        unreadCount: current.unreadCount,
        conversationType: current.conversationType,
        conversationRef: current.conversationRef,
        latestMessage: sent,
      ),
    );
  }

  /// Side effects when a peer message lands: push the read cursor while it is
  /// being read, otherwise accrue the badge, notification and room mention.
  void afterPeerMessage(String key, MessageRecord message) {
    final bool reading =
        key == _activeConversationKey() &&
        _isMessagesView() &&
        _windowFocused();
    if (reading) {
      if (!_isSyncing()) {
        scheduleReadReport(key);
      }
      return;
    }
    if (_notifyOnMessage()) {
      final Conversation? conv = conversationOf(key);
      if (conv != null) {
        unawaited(
          _notifier.show(
            title: conv.title,
            body: stickerIdOf(message.text) == null
                ? message.text
                : moonText(_languageCode(), '[表情]'),
          ),
        );
      }
    }
    if (message.conversationType == 'room' && _mentionsMe(message.text)) {
      addMention(key);
      // `upsertUi` already notified once before `afterPeerMessage`; notify
      // again or the mention badge waits for the next unrelated change.
      _notify();
    }
  }

  /// Whether a room message mentions me, matched by display name text
  /// (mentions are not structured).
  bool _mentionsMe(String text) {
    final String me = _currentDisplayName();
    if (me.isEmpty) {
      return false;
    }
    final String escaped = RegExp.escape(me);
    // A display name that only prefixes another one (@Ann vs @Anna, including
    // CJK names) does not count as a mention.
    return RegExp('@$escaped(?![A-Za-z0-9_\\u4e00-\\u9fff])').hasMatch(text);
  }

  /// Read reports merge per conversation: triggers within 200ms only write the
  /// highest rendered position. Nothing is reported while the window is
  /// unfocused or the conversation is gone, so a background window never
  /// silently clears unread and burns the typing-hint window early.
  void scheduleReadReport(String key) {
    if (!_windowFocused() ||
        !_isMessagesView() ||
        key != _activeConversationKey() ||
        state.states[key] == null) {
      return;
    }
    _emitNext(
      state.copyWith(
        pendingReadReports: Set<String>.unmodifiable(<String>{
          ...state.pendingReadReports,
          key,
        }),
      ),
    );
    _timers.schedule(readReportTimerKey, _readReportDelay, () {
      final List<String> keys = state.pendingReadReports.toList(
        growable: false,
      );
      _emitNext(state.copyWith(pendingReadReports: const <String>{}));
      for (final String pending in keys) {
        unawaited(reportRead(pending));
      }
    });
  }

  /// Reports only the highest position already rendered in the list; failures
  /// stay silent and retry on the next open or refocus.
  Future<void> reportRead(String key) async {
    if (!_windowFocused() ||
        !_isMessagesView() ||
        key != _activeConversationKey()) {
      return;
    }
    final ConversationState? current = stateOf(key);
    final String? token = _currentToken();
    final int me = _currentAccountId() ?? 0;
    if (current == null || token == null || me == 0) {
      return;
    }
    ChatMessage? target;
    for (final ChatMessage message in _messagesOf(key)) {
      final int? seq = message.convSeq;
      if (seq == null ||
          message.serverIdText == null ||
          seq <= current.readSeq) {
        continue;
      }
      if (target == null || seq > (target.convSeq ?? 0)) {
        target = message;
      }
    }
    if (target == null) {
      return;
    }
    try {
      final ConversationState next = await _api.markRead(
        token: token,
        conversationType: current.conversationType,
        conversationRef: current.conversationRef,
        readSeq: target.convSeq!,
        readMessageId: target.serverIdText!,
      );
      if (isClosed || _currentAccountId() != me || _currentToken() != token) {
        return;
      }
      applyReadState(next);
    } catch (_) {
      // Read state is not the chat critical path; keep the badge and report
      // again next time.
    }
  }

  void cancelReadTimer() => _timers.cancel(readReportTimerKey);

  void clearPendingReadReports() {
    if (state.pendingReadReports.isEmpty) {
      return;
    }
    _emitNext(state.copyWith(pendingReadReports: const <String>{}));
  }

  /// The periodic snapshot recalibrates "the last event was lost and no later
  /// seq exposed a gap"; only non-regressing states are accepted.
  void scheduleSnapshot() {
    _timers.cancel(snapshotTimerKey);
    if (isClosed || !_isRealtimeUp()) {
      return;
    }
    _timers.schedule(snapshotTimerKey, _snapshotInterval, () {
      if (isClosed || !_isRealtimeUp() || _isSyncing()) {
        return;
      }
      unawaited(refreshSnapshot());
    });
  }

  void cancelSnapshot() => _timers.cancel(snapshotTimerKey);

  Future<void> refreshSnapshot() async {
    final String? token = _currentToken();
    if (token == null) {
      return;
    }
    try {
      final List<ConversationState> snapshot = await _api.unreadSnapshot(token);
      bool changed = false;
      final Map<String, ConversationState> next = <String, ConversationState>{
        ...state.states,
      };
      for (final ConversationState incoming in snapshot) {
        final ConversationState? local = next[incoming.conversationKey];
        if (local == null ||
            (incoming.latestSeq >= local.latestSeq &&
                incoming.readSeq >= local.readSeq)) {
          next[incoming.conversationKey] = incoming;
          changed = true;
        }
      }
      if (changed) {
        _emitNext(
          state.copyWith(
            states: Map<String, ConversationState>.unmodifiable(next),
          ),
        );
        _notify();
        _onCacheSave();
        // On switch/startup the WS connects in the background, so the snapshot
        // can land after the conversation was opened: no state existed to
        // report back then, so top the read report up here.
        promptActiveRead(requireMessagesView: true);
      }
    } catch (_) {
      // The next cycle recalibrates.
    }
    scheduleSnapshot();
  }

  /// Catch-up plus read report for the open conversation when unread exists
  /// but offline messages may not have reached the local list yet.
  void promptActiveRead({bool requireMessagesView = false}) {
    final String? active = _activeConversationKey();
    if (active == null) {
      return;
    }
    if (requireMessagesView && !_isMessagesView()) {
      return;
    }
    promptRead(active);
  }

  void promptRead(String key) {
    if (unreadFor(key) > 0) {
      unawaited(_catchUpToLatest(key));
      scheduleReadReport(key);
    }
  }

  @override
  Future<void> close() {
    if (_ownsTimers) {
      _timers.dispose();
    } else {
      cancelReadTimer();
      cancelSnapshot();
    }
    return super.close();
  }
}
