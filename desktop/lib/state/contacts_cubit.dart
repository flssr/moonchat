import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../util/timer_registry.dart';

class ContactsState extends Equatable {
  const ContactsState({
    this.friends = const <Friendship>[],
    this.pending = const <Friendship>[],
    this.blocked = const <int>{},
    this.loading = false,
    this.error,
  });

  static const Object _unset = Object();

  final List<Friendship> friends;
  final List<Friendship> pending;
  final Set<int> blocked;
  final bool loading;
  final String? error;

  ContactsState copyWith({
    List<Friendship>? friends,
    List<Friendship>? pending,
    Set<int>? blocked,
    bool? loading,
    Object? error = _unset,
  }) => ContactsState(
    friends: friends ?? this.friends,
    pending: pending ?? this.pending,
    blocked: blocked ?? this.blocked,
    loading: loading ?? this.loading,
    error: identical(error, _unset) ? this.error : error as String?,
  );

  @override
  List<Object?> get props => <Object?>[
    friends,
    pending,
    blocked,
    loading,
    error,
  ];
}

/// Manages friendships, incoming friend requests, blocklist state, relationship
/// polling, and the post-accept welcome retry timer.
class ContactsCubit extends Cubit<ContactsState> {
  ContactsCubit({
    required this._api,
    required this._currentToken,
    required this._currentAccountId,
    TimerRegistry? timers,
    this._pollInterval = const Duration(seconds: 15),
    this._welcomeRetryDelay = const Duration(seconds: 2),
    this._onSilentState,
    this._onLoudState,
  }) : _timers = timers ?? TimerRegistry(),
       _ownsTimers = timers == null,
       super(const ContactsState());

  static const String pollTimerKey = 'poll';
  static const String welcomeRetryTimerKey = 'welcome_retry';

  final ApiClient _api;
  final String? Function() _currentToken;
  final int? Function() _currentAccountId;
  final TimerRegistry _timers;
  final bool _ownsTimers;
  final Duration _pollInterval;
  final Duration _welcomeRetryDelay;
  final void Function(ContactsState state)? _onSilentState;
  final void Function()? _onLoudState;

  void _emitSilent(ContactsState next) {
    if (isClosed || next == state) {
      return;
    }
    _onSilentState?.call(next);
    emit(next);
  }

  void _emitLoud(ContactsState next) {
    if (isClosed || next == state) {
      return;
    }
    emit(next);
    _onLoudState?.call();
  }

  bool _isStale(String token, int? accountId) =>
      isClosed || _currentToken() != token || _currentAccountId() != accountId;

  (String, int?) _requireSession() {
    final String? token = _currentToken();
    if (token == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    return (token, _currentAccountId());
  }

  bool isBlocked(int accountId) => state.blocked.contains(accountId);

  bool? peerOnlineOf(int accountId) {
    if (state.blocked.contains(accountId)) {
      return null;
    }
    for (final Friendship f in state.friends) {
      if (f.peerAccountId == accountId) {
        return f.online;
      }
    }
    return null;
  }

  void replaceFriends(List<Friendship> friends, {bool silent = true}) {
    final ContactsState next = state.copyWith(
      friends: List<Friendship>.unmodifiable(friends),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void replacePending(List<Friendship> pending, {bool silent = true}) {
    final ContactsState next = state.copyWith(
      pending: List<Friendship>.unmodifiable(pending),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void replaceBlocked(Iterable<int> blocked, {bool silent = true}) {
    final ContactsState next = state.copyWith(
      blocked: Set<int>.unmodifiable(blocked),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void applyRelations({
    required List<Friendship> friends,
    required List<Friendship> pending,
    bool silent = true,
  }) {
    final ContactsState next = state.copyWith(
      friends: List<Friendship>.unmodifiable(friends),
      pending: List<Friendship>.unmodifiable(pending),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void removePeer(int accountId, {bool silent = true}) {
    final ContactsState next = state.copyWith(
      friends: List<Friendship>.unmodifiable(
        state.friends.where((Friendship f) => f.peerAccountId != accountId),
      ),
      pending: List<Friendship>.unmodifiable(
        state.pending.where((Friendship f) => f.peerAccountId != accountId),
      ),
      blocked: Set<int>.unmodifiable(
        state.blocked.where((int id) => id != accountId),
      ),
    );
    if (silent) {
      _emitSilent(next);
    } else {
      _emitLoud(next);
    }
  }

  void clearBlocked({bool silent = true}) =>
      replaceBlocked(const <int>{}, silent: silent);

  void reset() {
    cancelWelcomeRetry();
    stopPolling();
    _emitSilent(const ContactsState());
  }

  void startPolling(Future<void> Function() onTick) {
    if (isClosed) {
      return;
    }
    _timers.schedulePeriodic(pollTimerKey, _pollInterval, () {
      if (!isClosed) {
        unawaited(onTick());
      }
    });
  }

  void stopPolling() => _timers.cancel(pollTimerKey);

  void scheduleWelcomeRetry(void Function() onRetry) {
    final String? token = _currentToken();
    final int? meId = _currentAccountId();
    if (isClosed || token == null) {
      return;
    }
    _timers.schedule(welcomeRetryTimerKey, _welcomeRetryDelay, () {
      if (_isStale(token, meId)) {
        return;
      }
      onRetry();
    });
  }

  void cancelWelcomeRetry() => _timers.cancel(welcomeRetryTimerKey);

  Future<List<BlocklistItem>> loadBlocklist() async {
    final (String token, int? meId) = _requireSession();
    final BlocklistPage page = await _api.blocklist(token: token, size: 100);
    if (_isStale(token, meId)) {
      return page.items;
    }
    final Set<int> next = Set<int>.unmodifiable(
      page.items.map((BlocklistItem item) => item.accountId),
    );
    _emitLoud(state.copyWith(blocked: next));
    return page.items;
  }

  Future<void> fetchAndApplyBlocklist(String token, int? accountId) async {
    try {
      final BlocklistPage page = await _api.blocklist(token: token, size: 100);
      if (isClosed ||
          _currentToken() != token ||
          _currentAccountId() != accountId) {
        return;
      }
      _emitSilent(
        state.copyWith(
          blocked: Set<int>.unmodifiable(
            page.items.map((BlocklistItem item) => item.accountId),
          ),
        ),
      );
    } catch (_) {
      // Blocklist sync failure must not block the primary relation refresh.
    }
  }

  /// Returns `true` when the peer is now blocked, `false` when unblocked, or
  /// `null` when the session changed while the request was in flight.
  Future<bool?> toggleBlock(int accountId, {bool notify = true}) async {
    final (String token, int? meId) = _requireSession();
    final bool wasBlocked = state.blocked.contains(accountId);
    if (wasBlocked) {
      await _api.unblockAccount(token: token, accountId: accountId);
    } else {
      await _api.blockAccount(token: token, accountId: accountId);
    }
    if (_isStale(token, meId)) {
      return null;
    }
    final Set<int> next = Set<int>.of(state.blocked);
    if (wasBlocked) {
      next.remove(accountId);
    } else {
      next.add(accountId);
    }
    final ContactsState updated = state.copyWith(
      blocked: Set<int>.unmodifiable(next),
    );
    if (notify) {
      _emitLoud(updated);
    } else {
      _emitSilent(updated);
    }
    return !wasBlocked;
  }

  Future<void> unblockAccount(int accountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.unblockAccount(token: token, accountId: accountId);
    if (_isStale(token, meId)) {
      return;
    }
    final Set<int> next = Set<int>.of(state.blocked)..remove(accountId);
    _emitLoud(state.copyWith(blocked: Set<int>.unmodifiable(next)));
  }

  Future<bool> requestFriend(int peerAccountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.requestFriend(token: token, peerAccountId: peerAccountId);
    return !_isStale(token, meId);
  }

  Future<bool> respondFriend(int peerAccountId, String action) async {
    final (String token, int? meId) = _requireSession();
    await _api.respondFriend(
      token: token,
      peerAccountId: peerAccountId,
      action: action,
    );
    return !_isStale(token, meId);
  }

  Future<bool> deleteFriend(int peerAccountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.deleteFriend(token: token, peerAccountId: peerAccountId);
    return !_isStale(token, meId);
  }

  Future<bool> removeUnavailableFriend(int peerAccountId) async {
    final (String token, int? meId) = _requireSession();
    try {
      await _api.deleteFriend(token: token, peerAccountId: peerAccountId);
    } on ApiException catch (e) {
      if (!e.isNotFound) {
        rethrow;
      }
    }
    return !_isStale(token, meId);
  }

  Future<bool> deleteFriendAndBlock(int peerAccountId) async {
    final (String token, int? meId) = _requireSession();
    await _api.deleteFriend(token: token, peerAccountId: peerAccountId);
    if (_isStale(token, meId)) {
      return false;
    }
    try {
      await _api.blockAccount(token: token, accountId: peerAccountId);
      if (_isStale(token, meId)) {
        return false;
      }
      final Set<int> next = Set<int>.of(state.blocked)..add(peerAccountId);
      _emitSilent(state.copyWith(blocked: Set<int>.unmodifiable(next)));
    } catch (_) {
      // Friend deletion already committed; do not roll back if blocking fails.
    }
    return !_isStale(token, meId);
  }

  static bool sameFriends(List<Friendship> a, List<Friendship> b) {
    if (a.length != b.length) {
      return false;
    }
    for (int i = 0; i < a.length; i++) {
      if (a[i].peerAccountId != b[i].peerAccountId ||
          a[i].displayName != b[i].displayName ||
          a[i].avatar != b[i].avatar ||
          a[i].online != b[i].online) {
        return false;
      }
    }
    return true;
  }

  @override
  Future<void> close() {
    if (_ownsTimers) {
      _timers.dispose();
    } else {
      cancelWelcomeRetry();
      stopPolling();
    }
    return super.close();
  }
}
