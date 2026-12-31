import 'dart:async';

import 'package:bloc/bloc.dart';
import 'package:equatable/equatable.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../session/session_store.dart';
import '../util/timer_registry.dart';
import 'contacts_cubit.dart';
import 'conversations_cubit.dart';
import 'messages_cubit.dart';
import 'navigation_cubit.dart';
import 'profile_cubit.dart';
import 'rooms_cubit.dart';
import 'stickers_cubit.dart';
import 'sync_cubit.dart';

enum AuthPhase { loggedOut, busy, ready }

class AuthState extends Equatable {
  const AuthState({
    this.phase = AuthPhase.loggedOut,
    this.switching = false,
    this.identityToken,
    this.loginToken,
    this.loginExpiresAt,
    this.account,
    this.accounts = const <Account>[],
    this.credential,
    this.logoutReason,
    this.restoreError,
  });

  static const Object _unset = Object();

  final AuthPhase phase;

  /// Account switch in flight: the shell stays mounted and only shows a busy
  /// state instead of collapsing back to the login screen.
  final bool switching;

  /// The owner's login JWT: switching and `GET /api/accounts/mine` always use
  /// it. After switching into an agent, [loginToken] becomes the agent's JWT,
  /// but an agent can never switch again on the owner's behalf.
  final String? identityToken;

  final String? loginToken;
  final DateTime? loginExpiresAt;
  final Account? account;
  final List<Account> accounts;

  /// Credential for the `/im` first-frame auth and expiry renewal; business
  /// REST keeps using [loginToken].
  final DispatchCredential? credential;

  /// Explains why the user was returned to the login page (401, renewal, switch).
  final String? logoutReason;

  /// Transient failure when restoring a remembered session (card stays visible).
  final String? restoreError;

  AuthState copyWith({
    AuthPhase? phase,
    bool? switching,
    Object? identityToken = _unset,
    Object? loginToken = _unset,
    Object? loginExpiresAt = _unset,
    Object? account = _unset,
    List<Account>? accounts,
    Object? credential = _unset,
    Object? logoutReason = _unset,
    Object? restoreError = _unset,
  }) => AuthState(
    phase: phase ?? this.phase,
    switching: switching ?? this.switching,
    identityToken: identical(identityToken, _unset)
        ? this.identityToken
        : identityToken as String?,
    loginToken: identical(loginToken, _unset)
        ? this.loginToken
        : loginToken as String?,
    loginExpiresAt: identical(loginExpiresAt, _unset)
        ? this.loginExpiresAt
        : loginExpiresAt as DateTime?,
    account: identical(account, _unset) ? this.account : account as Account?,
    accounts: accounts ?? this.accounts,
    credential: identical(credential, _unset)
        ? this.credential
        : credential as DispatchCredential?,
    logoutReason: identical(logoutReason, _unset)
        ? this.logoutReason
        : logoutReason as String?,
    restoreError: identical(restoreError, _unset)
        ? this.restoreError
        : restoreError as String?,
  );

  @override
  List<Object?> get props => <Object?>[
    phase,
    switching,
    identityToken,
    loginToken,
    loginExpiresAt,
    account,
    accounts,
    credential,
    logoutReason,
    restoreError,
  ];
}

/// Owns the session lifecycle: login/restore/logout, opening the per-account
/// session (owner JWT exchange, credential validation, cache
/// clear-then-restore order), account switching, the full session refresh and
/// both renewal timers (login JWT and Dispatch credential).
///
/// A Cubit like the sibling domain units: every step is a direct call from
/// the facade or a timer, session fields must be readable synchronously by
/// the staleness guards of all other cubits, and no consumer subscribes to a
/// stream here.
class AuthCubit extends Cubit<AuthState> {
  AuthCubit({
    required this._api,
    required this._session,
    required this._sync,
    required this._conversations,
    required this._messages,
    required this._contacts,
    required this._rooms,
    required this._navigation,
    required this._profile,
    required this._stickers,
    required this._flushCache,
    required this._restoreCache,
    required this._startPolling,
    required this._stopPolling,
    required this._onLoudState,
  }) : super(const AuthState());

  final ApiClient _api;
  final SessionStore _session;
  final SyncCubit _sync;
  final ConversationsCubit _conversations;
  final MessagesCubit _messages;
  final ContactsCubit _contacts;
  final RoomsCubit _rooms;
  final NavigationCubit _navigation;
  final ProfileCubit _profile;
  final StickersCubit _stickers;
  final void Function() _flushCache;
  final void Function(int accountId) _restoreCache;
  final void Function() _startPolling;
  final void Function() _stopPolling;
  final void Function() _onLoudState;

  /// The login page's "remember me" choice: renewals and account switches
  /// carry it over instead of treating it as a fresh "remember".
  bool _rememberSession = true;

  static const String _loginRenewTimerKey = 'login_renew';
  static const String _credentialTimerKey = 'credential';

  final TimerRegistry _timers = TimerRegistry();

  // bloc skips deep-equal emits; nothing here relies on an emit landing:
  // UI refresh is the explicit _notify() call, never a side effect of emit.
  void _emitNext(AuthState next) {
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

  bool get isReady => state.phase == AuthPhase.ready;

  String? get logoutReason => state.logoutReason;

  String? get restoreError => state.restoreError;

  void clearLogoutReason() {
    if (state.logoutReason == null && state.restoreError == null) {
      return;
    }
    _emitNext(state.copyWith(logoutReason: null, restoreError: null));
    _notify();
  }

  void setPhase(AuthPhase value) => _emitNext(state.copyWith(phase: value));

  void setSwitching(bool value) => _emitNext(state.copyWith(switching: value));

  void setIdentityToken(String? value) =>
      _emitNext(state.copyWith(identityToken: value));

  void setLoginToken(String? value) =>
      _emitNext(state.copyWith(loginToken: value));

  void setLoginExpiresAt(DateTime? value) =>
      _emitNext(state.copyWith(loginExpiresAt: value));

  void setAccount(Account? value) => _emitNext(state.copyWith(account: value));

  void setAccounts(List<Account> value) =>
      _emitNext(state.copyWith(accounts: List<Account>.unmodifiable(value)));

  void setCredential(DispatchCredential? value) =>
      _emitNext(state.copyWith(credential: value));

  /// The remembered local session for the login page's "remember me" card;
  /// without one the email/password form stays.
  StoredSession? get rememberedSession => _session.load();

  Future<void> login({
    required String email,
    required String password,
    bool remember = true,
  }) async {
    _emitNext(
      state.copyWith(
        phase: AuthPhase.busy,
        logoutReason: null,
        restoreError: null,
      ),
    );
    _notify();
    try {
      final LoginResult result = await _api.login(
        email: email,
        password: password,
      );
      _emitNext(
        state.copyWith(
          identityToken: result.token,
          loginToken: result.token,
          loginExpiresAt: result.expiresAt,
          account: result.account,
        ),
      );
      await _openSession(result.account.accountId);
      _emitNext(state.copyWith(phase: AuthPhase.ready));
      _scheduleLoginRenewal();
      _rememberSession = remember;
      _persistSession();
      _startPolling();
    } catch (e) {
      // Preserve any previously remembered session when a manual login fails.
      logout(clearSession: false);
      rethrow;
    } finally {
      _notify();
    }
  }

  /// Restores the remembered session; only 401 wipes the stored token while
  /// transient network/5xx errors keep the remembered card ready for retry.
  Future<void> restore() async {
    final StoredSession? saved = _session.load();
    if (saved == null || state.phase != AuthPhase.loggedOut) {
      return;
    }
    _emitNext(
      state.copyWith(
        identityToken: saved.token,
        loginToken: saved.token,
        phase: AuthPhase.busy,
        logoutReason: null,
        restoreError: null,
      ),
    );
    _notify();
    try {
      await _openSession(saved.accountId);
      _emitNext(state.copyWith(phase: AuthPhase.ready));
      _scheduleLoginRenewal();
      _rememberSession = true;
      _persistSession();
      _startPolling();
    } on ApiException catch (e) {
      if (e.isUnauthenticated) {
        logout(reason: '登录状态已过期，请重新登录');
      } else {
        logout(clearSession: false, restoreError: e.displayText);
      }
    } catch (_) {
      logout(clearSession: false, restoreError: '操作失败，请重试');
    } finally {
      _notify();
    }
  }

  /// Remembers the current login: owner JWT + last used account id (the
  /// agent's id after a switch).
  void _persistSession() {
    if (!_rememberSession) {
      _session.clear();
      return;
    }
    final String? token = state.identityToken;
    final Account? me = state.account;
    if (token == null || me == null) {
      return;
    }
    _session.save(
      StoredSession(
        token: token,
        accountId: me.accountId,
        displayName: me.displayName,
      ),
    );
  }

  /// After login, exchange the account session and the Dispatch credential
  /// first, then fetch accounts, friends and rooms
  /// (`docs/truth/frontend/README.md`).
  Future<void> _openSession(int accountId) async {
    _conversations.cancelReadTimer();
    _sync.resetReconnect();
    _contacts.cancelWelcomeRetry();
    _conversations.clearPendingReadReports();
    _messages.cancelCatchUps();
    _sync.stop();
    _sync.clearTyping();
    _conversations.clearStates();
    // Drafts, DM titles and the blocklist of the previous account must not
    // leak into the new one; caches restore per account.
    _conversations.clearDrafts();
    _conversations.clearDmTitles();
    _contacts.clearBlocked();
    _conversations.clearMentioned();
    _navigation.clearPinnedAndHidden();
    // Exchange the target account's session with the owner JWT; after
    // switching into an agent it still switches back with it.
    final AccountSession session = await _api.sessionForOwner(
      token: state.identityToken!,
      accountId: accountId,
    );
    final DispatchCredential? nextCredential = session.dispatch;
    if (nextCredential == null ||
        nextCredential.credential.isEmpty ||
        nextCredential.gatewayUrl.isEmpty) {
      throw ApiException(
        code: 'upstream_unavailable',
        message: '会话没有下发 Dispatch 凭据',
      );
    }
    _emitNext(state.copyWith(account: session.account));
    _profile.syncAvatars(<(int, String?)>[
      (session.account.accountId, session.account.avatar),
    ]);
    _emitNext(state.copyWith(credential: nextCredential));
    if (session.loginToken != null) {
      _emitNext(
        state.copyWith(
          loginToken: session.loginToken,
          loginExpiresAt: session.loginExpiresAt,
        ),
      );
    }
    _restoreCache(accountId);
    _stickers.restoreCache(accountId);
    await refreshAll();
    // The lists only depend on friend/room data; the WS handshake runs in
    // the background so the sidebar never waits for it.
    unawaited(_sync.connect());
    _scheduleCredentialRenewal();
  }

  /// Clears runtime credentials and returns to the login page.
  void logout({
    String? reason,
    bool clearSession = true,
    String? restoreError,
  }) {
    _flushCache();
    _timers.cancel(_loginRenewTimerKey);
    _timers.cancel(_credentialTimerKey);
    _conversations.cancelReadTimer();
    _sync.resetReconnect();
    _contacts.reset();
    _rooms.reset();
    _conversations.clearMentioned();
    _conversations.clearPendingReadReports();
    _messages.cancelCatchUps();
    _sync.stop();
    _sync.clearTyping();
    _stopPolling();
    if (clearSession) {
      _session.clear();
    }
    unawaited(_sync.disconnect());
    _sync.markRealtimeDown();
    _emitNext(
      state.copyWith(
        identityToken: null,
        loginToken: null,
        loginExpiresAt: null,
        account: null,
        credential: null,
        accounts: const <Account>[],
        phase: AuthPhase.loggedOut,
        logoutReason: reason,
        restoreError: restoreError,
      ),
    );
    _stickers.reset(clearStore: true);
    // Logout/401 keeps the local image disk cache (only hashed filenames and
    // image bytes, no token, reusable after re-login); users clear it in
    // Settings -> Image cache -> Clear, and account deletion clears it too.
    _messages.clearMessages();
    _profile.clearProfiles();
    _messages.clearHistoryFlags();
    _navigation.reset();
    _conversations.clearStates();
    _notify();
  }

  /// Switches to another account owned by the same identity: the same issuing
  /// path as a fresh login. Uses the separate [AuthState.switching] flag
  /// instead of `phase`, or the shell would be torn down and the whole screen
  /// would jump back to the login page.
  Future<void> switchAccount(int accountId) async {
    _emitNext(state.copyWith(switching: true));
    _notify();
    try {
      _timers.cancel(_loginRenewTimerKey);
      _timers.cancel(_credentialTimerKey);
      _flushCache();
      _rooms.clearDetailsAndMembers();
      _messages.clearMessages();
      _profile.clearProfiles();
      _messages.clearHistoryFlags();
      _stickers.reset();
      _navigation.reset();
      _conversations.clearStates();
      await _openSession(accountId);
      _scheduleLoginRenewal();
      _emitNext(state.copyWith(phase: AuthPhase.ready));
      _persistSession();
    } catch (e) {
      // Surface the failure on the login screen instead of silently dropping the user.
      logout(reason: e is ApiException ? e.displayText : '切换账号失败，请重新登录');
      rethrow;
    } finally {
      _emitNext(state.copyWith(switching: false));
      _notify();
    }
  }

  /// The login JWT authenticates `/im`; renew it before expiry and reconnect.
  void _scheduleCredentialRenewal() {
    _timers.cancel(_credentialTimerKey);
    final DispatchCredential? current = state.credential;
    final Account? me = state.account;
    if (current?.expiresAt == null || me == null) {
      return;
    }
    final Duration lead =
        current!.expiresAt!.difference(DateTime.now().toUtc()) -
        const Duration(minutes: 30);
    final Duration wait = lead.isNegative ? const Duration(minutes: 5) : lead;
    _timers.schedule(_credentialTimerKey, wait, () async {
      if (await renewDispatchSession()) {
        await _sync.connect();
      } else {
        _sync.scheduleReconnect();
      }
    });
  }

  /// Re-runs `POST /api/sessions` for a fresh Dispatch credential; returns
  /// false on failure.
  Future<bool> renewDispatchSession() async {
    final Account? me = state.account;
    final String? token = state.identityToken ?? state.loginToken;
    if (me == null || token == null) {
      return false;
    }
    try {
      final AccountSession session = await _api.sessionForOwner(
        token: token,
        accountId: me.accountId,
      );
      final DispatchCredential? next = session.dispatch;
      if (state.account?.accountId != me.accountId ||
          next == null ||
          next.credential.isEmpty) {
        return false;
      }
      _emitNext(state.copyWith(credential: next));
      if (session.loginToken != null) {
        _emitNext(
          state.copyWith(
            loginToken: session.loginToken,
            loginExpiresAt: session.loginExpiresAt,
          ),
        );
      }
      _scheduleCredentialRenewal();
      return true;
    } catch (_) {
      return false;
    }
  }

  void _scheduleLoginRenewal() {
    _timers.cancel(_loginRenewTimerKey);
    final DateTime? expires = state.loginExpiresAt;
    if (expires == null) {
      return;
    }
    final Duration lead =
        expires.difference(DateTime.now().toUtc()) - const Duration(hours: 1);
    final Duration wait = lead.isNegative ? const Duration(minutes: 5) : lead;
    _timers.schedule(_loginRenewTimerKey, wait, () async {
      final String? token = state.identityToken;
      if (token == null) {
        return;
      }
      try {
        final LoginResult r = await _api.refresh(token);
        // When the current account is the owner, data calls follow the new
        // token; switched into an agent, never overwrite the agent's JWT.
        final bool ownsLogin = state.loginToken == token;
        _emitNext(
          state.copyWith(identityToken: r.token, loginExpiresAt: r.expiresAt),
        );
        if (ownsLogin) {
          _emitNext(state.copyWith(loginToken: r.token));
        }
        _persistSession();
        _scheduleLoginRenewal();
      } catch (_) {
        logout(reason: '登录状态已过期，请重新登录');
      }
    });
  }

  /// The single definition of a dead session, shared by [refreshAll] and the
  /// facade's async paths: the cubit closed, or token/account moved on.
  bool isSessionStale(String? token, int? meId) =>
      isClosed || state.loginToken != token || state.account?.accountId != meId;

  Future<void> refreshAll() async {
    final String token = state.loginToken!;
    final String ownerToken = state.identityToken ?? token;
    final int? meId = state.account?.accountId;
    final List<Object> results = await Future.wait(<Future<Object>>[
      // Query by owner JWT so switching into an agent can still switch back.
      _api.mine(ownerToken),
      _api.friendships(token: token, status: 'accepted'),
      _api.friendships(token: token, status: 'pending'),
      _api.rooms(token),
    ]);
    if (isSessionStale(token, meId)) {
      return;
    }
    final List<Account> nextAccounts = results[0] as List<Account>;
    final List<Friendship> nextFriends = results[1] as List<Friendship>;
    final List<Friendship> nextPending = (results[2] as List<Friendship>)
        .where((Friendship f) => f.incoming)
        .toList();
    final List<Room> nextRooms = results[3] as List<Room>;
    _emitNext(
      state.copyWith(accounts: List<Account>.unmodifiable(nextAccounts)),
    );
    _contacts.applyRelations(friends: nextFriends, pending: nextPending);
    _rooms.replaceRooms(nextRooms);
    _profile.syncAvatars(<(int, String?)>[
      ...nextAccounts.map((Account a) => (a.accountId, a.avatar)),
      ...nextFriends.map((Friendship f) => (f.peerAccountId, f.avatar)),
    ]);
    _conversations.applyFriendTitles(nextFriends);
    dropStaleActive();
    await _contacts.fetchAndApplyBlocklist(token, meId);
    if (isSessionStale(token, meId)) {
      return;
    }
    _notify();
  }

  /// Clears the open conversation when the refresh proved it no longer exists.
  void dropStaleActive() {
    final String? key = _navigation.state.activeConversationKey;
    if (key != null && _conversations.conversationOf(key) == null) {
      _navigation.setActiveConversationKey(null, silent: true);
    }
  }

  @override
  Future<void> close() {
    _timers.dispose();
    return super.close();
  }
}
