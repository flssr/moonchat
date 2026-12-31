import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../dispatch/client.dart';
import '../util/timer_registry.dart';
import 'chat_models.dart';
import 'contacts_cubit.dart';
import 'conversations_cubit.dart';
import 'messages_cubit.dart';

/// Events held in the SYNC buffer: after READY they queue until the snapshot
/// lands, then merge under the version rules.
sealed class _SyncEvent {
  const _SyncEvent();
}

class _SyncMessage extends _SyncEvent {
  const _SyncMessage(this.message);
  final MessageRecord message;
}

class _SyncRead extends _SyncEvent {
  const _SyncRead(this.state);
  final ConversationState state;
}

class SyncState extends Equatable {
  const SyncState({this.realtimeUp = false, this.syncing = false});

  /// The Dispatch channel is READY; history and sending go through REST and
  /// never use this as a precondition.
  final bool realtimeUp;

  /// Waiting for the snapshot after READY and merging the buffer; tests and
  /// the narrow-screen hint read it, it is not a UI switch.
  final bool syncing;

  SyncState copyWith({bool? realtimeUp, bool? syncing}) => SyncState(
    realtimeUp: realtimeUp ?? this.realtimeUp,
    syncing: syncing ?? this.syncing,
  );

  @override
  List<Object?> get props => <Object?>[realtimeUp, syncing];
}

/// Owns the Dispatch READY/SYNC state machine: connection lifecycle with
/// backoff reconnect, event buffering until the unread snapshot lands, the
/// drain with inline gap repair, the 512-event overflow restart rule, and
/// the DM typing hints that live and die with the realtime channel.
///
/// A Cubit, not a Bloc, for the same reason as [MessagesCubit]: the drain
/// loop consumes `applyMessage`'s return value synchronously, re-inserts the
/// event at the buffer head and awaits `repairGap` inline, and the sibling
/// cubits read `syncing` synchronously inside their merge logic. An event
/// queue cannot return values to callers and would reorder all of that; no
/// consumer subscribes to a stream here.
class SyncCubit extends Cubit<SyncState> {
  SyncCubit({
    required this._api,
    required this._dispatch,
    required this._conversations,
    required this._messages,
    required this._contacts,
    required this._currentToken,
    required this._currentAccountId,
    required this._currentCredential,
    required this._sessionActive,
    required this._renewCredential,
    required this._now,
    required this._onCacheSave,
    required this._onLoudState,
  }) : super(const SyncState());

  final ApiClient _api;
  final DispatchChannel _dispatch;
  final ConversationsCubit _conversations;
  final MessagesCubit _messages;
  final ContactsCubit _contacts;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final DispatchCredential? Function() _currentCredential;
  final bool Function() _sessionActive;
  final Future<bool> Function() _renewCredential;
  final DateTime Function() _now;
  final void Function() _onCacheSave;
  final void Function() _onLoudState;

  final List<_SyncEvent> _syncBuffer = <_SyncEvent>[];
  final Map<String, ConversationState> _syncBaseline =
      <String, ConversationState>{};
  int _syncRetries = 0;

  /// Buffer cap counted in events.
  static const int _syncBufferLimit = 512;

  /// Backoff reconnect is owned by the state layer on web and desktop alike;
  /// the desktop shell does not reconnect on its own.
  int _reconnectAttempt = 0;

  static const String _syncRetryTimerKey = 'sync_retry';
  static const String _reconnectTimerKey = 'reconnect';

  // —— Peer typing (DMs only) ——
  /// One frame goes out immediately when the input opens or its content
  /// changes; the peer hides the hint after 2s without a fresh frame. The
  /// sender throttles at 1s, leaving headroom for the server-side 1s
  /// throttle so the last frame is never swallowed.
  static const Duration _typingSendInterval = Duration(seconds: 1);
  static const Duration _typingDisplayTtl = Duration(seconds: 2);
  static const String _typingTimerPrefix = 'typing:';

  final Map<String, DateTime> _typingLastSent = <String, DateTime>{};
  final Map<String, DateTime> _incomingTypingUntil = <String, DateTime>{};

  final TimerRegistry _timers = TimerRegistry();

  bool get realtimeUp => state.realtimeUp;

  bool get syncing => state.syncing;

  // bloc skips deep-equal emits; nothing here relies on an emit landing:
  // UI refresh is the explicit _notify() call, never a side effect of emit.
  void _emitNext(SyncState next) {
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

  Future<void> disconnect() => _dispatch.disconnect();

  void markRealtimeDown() => _emitNext(state.copyWith(realtimeUp: false));

  /// Cancels a pending backoff reconnect; a fresh session starts at attempt 0.
  void resetReconnect() {
    _timers.cancel(_reconnectTimerKey);
    _reconnectAttempt = 0;
  }

  /// Triggered by the user from the offline banner: skips backoff and reconnects now.
  void reconnectNow() {
    if (isClosed || !_sessionActive() || state.realtimeUp) {
      return;
    }
    resetReconnect();
    unawaited(() async {
      if (!await _renewCredential()) {
        scheduleReconnect();
        return;
      }
      await connect();
    }());
  }

  Future<void> connect() async {
    final DispatchCredential? current = _currentCredential();
    if (current == null ||
        current.credential.isEmpty ||
        current.gatewayUrl.isEmpty ||
        _currentAccountId() == null) {
      return;
    }
    try {
      await _dispatch.connect(
        credential: current,
        handlers: DispatchHandlers(
          onReady: _onReady,
          onMessage: _onMessage,
          onRead: _onRead,
          onTyping: _onTyping,
          onClosed: _onClosed,
          onProtocolError: (String code) => debugPrint('Dispatch 协议错误：$code'),
        ),
      );
    } catch (error) {
      _onClosed(error);
    }
  }

  void _onReady(int heartbeatIntervalMs) {
    if (isClosed) {
      return;
    }
    _emitNext(state.copyWith(realtimeUp: true));
    resetReconnect();
    _syncBuffer.clear();
    start();
    _notify();
  }

  void _onClosed(Object? error) {
    if (isClosed) {
      return;
    }
    _emitNext(state.copyWith(realtimeUp: false));
    stop();
    clearTyping();
    _notify();
    scheduleReconnect();
  }

  /// Disconnect and credential expiry share one backoff with jitter; every
  /// reconnect renews the credential and restarts READY/SYNC.
  void scheduleReconnect() {
    if (isClosed || !_sessionActive()) {
      return;
    }
    final int seconds = 1 << (_reconnectAttempt < 5 ? _reconnectAttempt : 5);
    final int capped = seconds > 30 ? 30 : seconds;
    final int jitterMs = DateTime.now().microsecondsSinceEpoch % 500;
    _reconnectAttempt++;
    _timers.schedule(
      _reconnectTimerKey,
      Duration(seconds: capped, milliseconds: jitterMs),
      () {
        if (isClosed || !_sessionActive()) {
          return;
        }
        unawaited(() async {
          if (!await _renewCredential()) {
            scheduleReconnect();
            return;
          }
          await connect();
        }());
      },
    );
  }

  void start() {
    _emitNext(state.copyWith(syncing: true));
    _syncRetries = 0;
    _syncBaseline
      ..clear()
      ..addAll(_conversations.states);
    _timers.cancel(_syncRetryTimerKey);
    _conversations.cancelSnapshot();
    unawaited(_syncSnapshot());
  }

  void stop() {
    _emitNext(state.copyWith(syncing: false));
    _syncBuffer.clear();
    _syncBaseline.clear();
    _timers.cancel(_syncRetryTimerKey);
    _conversations.cancelSnapshot();
  }

  /// After READY, go SYNCING first, then fetch the full snapshot; snapshot
  /// and buffer merge under the whole-replace version rule.
  Future<void> _syncSnapshot() async {
    if (!state.syncing || isClosed) {
      return;
    }
    final String? token = _currentToken();
    final int me = _currentAccountId() ?? 0;
    if (token == null || me == 0) {
      return;
    }
    final List<ConversationState> snapshot;
    try {
      snapshot = await _api.unreadSnapshot(token);
    } catch (_) {
      _retrySync();
      return;
    }
    if (!state.syncing || isClosed || _currentAccountId() != me) {
      return;
    }
    final Map<String, ConversationState> next = <String, ConversationState>{};
    for (final ConversationState incoming in snapshot) {
      final ConversationState? baseline =
          _syncBaseline[incoming.conversationKey];
      if (baseline != null &&
          (incoming.latestSeq < baseline.latestSeq ||
              incoming.readSeq < baseline.readSeq)) {
        // Any seq regressed: drop the whole snapshot, keep the buffer and
        // resync.
        _retrySync();
        return;
      }
      next[incoming.conversationKey] = incoming;
    }
    _conversations.replaceAllStates(next);
    if (!await _drainSyncBuffer(me)) {
      return;
    }
    if (!state.syncing) {
      return;
    }
    _emitNext(state.copyWith(syncing: false));
    _syncBuffer.clear();
    // The snapshot provided unread but offline messages may not have reached
    // the local list yet: catch up via after_seq first.
    _conversations.promptActiveRead();
    _notify();
    _onCacheSave();
    _conversations.scheduleSnapshot();
  }

  void _retrySync() {
    if (!state.syncing || isClosed) {
      return;
    }
    _syncRetries++;
    if (_syncRetries > 5) {
      // Snapshot versions keep regressing or never complete: take a new
      // connection through READY/SYNC instead of retrying forever.
      unawaited(_restartConnection());
      return;
    }
    _timers.schedule(_syncRetryTimerKey, const Duration(seconds: 1), () {
      if (state.syncing) {
        unawaited(_syncSnapshot());
      }
    });
  }

  /// Merges buffered events; stale reads drop, gaps repair via `after_seq`.
  Future<bool> _drainSyncBuffer(int me) async {
    while (state.syncing && _syncBuffer.isNotEmpty) {
      final _SyncEvent event = _syncBuffer.removeAt(0);
      if (event is _SyncRead) {
        // The snapshot postdates this buffered event and cursors only advance,
        // so a rejected read never applies; retrying only churns reconnects.
        _conversations.applyReadState(event.state);
        continue;
      }
      final MessageRecord message = (event as _SyncMessage).message;
      // MessageApply.needSync is unreachable here: the loop only runs while
      // syncing.
      if (_messages.applyMessage(message) == MessageApply.gap) {
        if (!await _messages.repairGap(message.conversationKey, me)) {
          _syncBuffer.insert(0, event);
          _retrySync();
          return false;
        }
        _syncBuffer.insert(0, event);
      }
    }
    return true;
  }

  void _onMessage(MessageRecord message) {
    if (isClosed) {
      return;
    }
    if (message.senderId != (_currentAccountId() ?? 0)) {
      clearIncomingTyping(message.conversationKey);
    }
    if (state.syncing) {
      _bufferSync(_SyncMessage(message));
      return;
    }
    final MessageApply applied = _messages.applyMessage(message);
    if (applied != MessageApply.applied) {
      _syncBuffer.add(_SyncMessage(message));
      start();
    }
  }

  void _onRead(ConversationState readState) {
    if (isClosed) {
      return;
    }
    if (state.syncing) {
      _bufferSync(_SyncRead(readState));
      return;
    }
    if (!_conversations.applyReadState(readState)) {
      _syncBuffer.add(_SyncRead(readState));
      start();
    }
  }

  void _bufferSync(_SyncEvent event) {
    if (_syncBuffer.length >= _syncBufferLimit) {
      unawaited(_restartConnection());
      return;
    }
    _syncBuffer.add(event);
  }

  /// Buffer overflow or repeated version regressions: close the connection;
  /// the reconnect resyncs with a fresh buffer.
  Future<void> _restartConnection() async {
    if (isClosed) {
      return;
    }
    stop();
    clearTyping();
    await _dispatch.disconnect();
    _emitNext(state.copyWith(realtimeUp: false));
    _reconnectAttempt = 0;
    _notify();
    scheduleReconnect();
  }

  /// Called when the input gains focus or its content changes. DMs send one
  /// frame immediately; the peer shows it for at most 2s and it disappears
  /// without fresh frames. [opened] means the input just opened: send even
  /// when the draft is empty.
  void noteTyping(Conversation conv, {bool opened = false}) {
    if (conv.isRoom) {
      return;
    }
    final String key = conv.key;
    if (!opened && _conversations.draftFor(key).trim().isEmpty) {
      return;
    }
    if (!_canShowTypingFor(conv.targetId)) {
      return;
    }
    final DateTime now = _now();
    final DateTime? last = _typingLastSent[key];
    if (last != null && now.difference(last) < _typingSendInterval) {
      return;
    }
    _typingLastSent[key] = now;
    _dispatch.sendTyping('${conv.targetId}');
  }

  bool _canShowTypingFor(int accountId) =>
      !_contacts.state.blocked.contains(accountId) &&
      _contacts.state.friends.any(
        (Friendship f) => f.peerAccountId == accountId,
      );

  /// DMs only; past the expiry the hint stays hidden even when the cleanup
  /// timer has not run yet.
  bool isTyping(String key) {
    final DateTime? until = _incomingTypingUntil[key];
    if (until == null || !_now().isBefore(until)) {
      return false;
    }
    if (!key.startsWith('dm:')) {
      return false;
    }
    final int? peerId = int.tryParse(key.substring('dm:'.length));
    // Re-check at render time so blocking or removing a friend hides a hint
    // that was already accepted.
    return peerId != null && _canShowTypingFor(peerId);
  }

  void _onTyping(TypingEvent event) {
    if (isClosed || event.senderId == (_currentAccountId() ?? 0)) {
      return;
    }
    // Dispatch never checks relations; only current unblocked friends may show
    // a typing hint, so spoofed or stale senders are dropped here.
    if (!_canShowTypingFor(event.senderId)) {
      return;
    }
    final String key = event.conversationKey;
    if (event.sentAt != null &&
        _hasMessageAtOrAfter(key, event.senderId, event.sentAt!)) {
      return;
    }
    final int ttlMs = event.expiresInMs > 0
        ? event.expiresInMs
        : _typingDisplayTtl.inMilliseconds;
    // The server defaults to 5s; the display caps at 2s so the hint hides
    // 2s after typing stops.
    final Duration ttl = ttlMs < _typingDisplayTtl.inMilliseconds
        ? Duration(milliseconds: ttlMs)
        : _typingDisplayTtl;
    _incomingTypingUntil[key] = _now().add(ttl);
    _timers.schedule('$_typingTimerPrefix$key', ttl, () {
      _incomingTypingUntil.remove(key);
      _notify();
    });
    _notify();
  }

  bool _hasMessageAtOrAfter(String key, int senderId, DateTime sentAt) {
    final List<ChatMessage> list = _messages.messagesOf(key);
    for (int i = list.length - 1; i >= 0; i--) {
      final ChatMessage message = list[i];
      if (message.senderAccountId == senderId &&
          !message.sentAt.isBefore(sentAt)) {
        return true;
      }
    }
    final MessageRecord? latest = _conversations.stateOf(key)?.latestMessage;
    return latest != null &&
        latest.senderId == senderId &&
        latest.sentAt != null &&
        !latest.sentAt!.isBefore(sentAt);
  }

  void clearIncomingTyping(String key) {
    final bool removed = _incomingTypingUntil.remove(key) != null;
    _timers.cancel('$_typingTimerPrefix$key');
    if (removed) {
      _notify();
    }
  }

  void removeTypingThrottle(String key) => _typingLastSent.remove(key);

  void clearTyping() {
    _timers.cancelPrefix(_typingTimerPrefix);
    _typingLastSent.clear();
    _incomingTypingUntil.clear();
  }

  @override
  Future<void> close() {
    stop();
    clearTyping();
    _timers.dispose();
    return super.close();
  }
}
