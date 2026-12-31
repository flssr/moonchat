import 'dart:async';

import 'package:flutter/foundation.dart';

import '../api/api_client.dart';
import '../api/json.dart';
import '../api/models.dart';
import '../avatars.dart';
import '../captcha/captcha_challenge.dart';
import '../image_cache.dart';
import '../session/session_store.dart';
import '../settings/settings.dart';
import '../settings/settings_store.dart';
import '../sticker_cache.dart';
import '../account_id.dart';
import '../dispatch/client.dart';
import '../message_cache.dart';
import '../notify.dart';
import '../util/timer_registry.dart';
import 'auth_cubit.dart';
import 'chat_models.dart';
import 'contacts_cubit.dart';
import 'conversations_cubit.dart';
import 'messages_cubit.dart';
import 'navigation_cubit.dart';
import 'profile_cubit.dart';
import 'rooms_cubit.dart';
import 'stickers_cubit.dart';
import 'sync_cubit.dart';

export 'auth_cubit.dart' show AuthPhase;
export 'chat_models.dart';

/// Backward-compatible facade over the domain cubits: views read it and call
/// its actions. Conversation state lives in [ConversationsCubit], the
/// per-conversation message lists in [MessagesCubit], the Dispatch READY/SYNC
/// engine and typing hints in [SyncCubit] and the session lifecycle in
/// [AuthCubit]; what remains here is construction/wiring, delegation and the
/// genuinely cross-cutting orchestration.
///
/// Realtime events and the unread snapshot arrive via Dispatch `/im`; sending,
/// history and read state go through Biz REST. Merge rules:
/// `docs/truth/frontend/dispatch-sync.md`.
class AppState extends ChangeNotifier {
  AppState({
    ApiClient? api,
    DispatchChannel? dispatch,
    SettingsStore? store,
    SessionStore? session,
    this.notifier = const NoopNotifier(),
    MessageCacheStore? cache,
    StickerCacheStore? stickerCache,
    LocalImageCache? imageCache,
    CaptchaChallenge? captcha,
    DateTime Function()? now,
  }) : api = api ?? ApiClient(),
       dispatch = dispatch ?? createDispatchChannel(),
       _store = store ?? createSettingsStore(),
       _session = session ?? createSessionStore(),
       _cache = cache ?? const NoopMessageCacheStore(),
       _imageCache = imageCache ?? const NoopImageCache(),
       _captcha = captcha ?? BrowserCaptchaChallenge() {
    // Emit synchronously so facade rebuilds stay aligned with silent resets.
    _stickers = StickersCubit(
      api: this.api,
      cache: stickerCache ?? const NoopStickerCacheStore(),
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      withUploadRetry: _withUploadRetry,
      onLoudState: notifyListeners,
    );
    _profile = ProfileCubit(
      api: this.api,
      store: _store,
      currentToken: () => loginToken,
      currentAccount: () => account,
      withUploadRetry: _withUploadRetry,
      onLoudState: notifyListeners,
    );
    _navigation = NavigationCubit(onLoudState: notifyListeners);
    _contacts = ContactsCubit(
      api: this.api,
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      onLoudState: notifyListeners,
    );
    _rooms = RoomsCubit(
      api: this.api,
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      onAvatars: _profile.syncAvatars,
      onLoudState: notifyListeners,
    );
    _conversations = ConversationsCubit(
      api: this.api,
      notifier: notifier,
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      currentDisplayName: () => account?.displayName ?? '',
      friends: () => _contacts.state.friends,
      rooms: () => _rooms.state.rooms,
      blocked: () => _contacts.state.blocked,
      roomMemberCountOf: _rooms.memberCountOf,
      messageKeys: () => _messages.conversationKeys,
      messagesOf: (String key) => _messages.messagesOf(key),
      isHiddenAt: _navigation.isHidden,
      activeConversationKey: () => activeConversationKey,
      isMessagesView: () => view == 'messages',
      windowFocused: () => windowFocused,
      notifyOnMessage: () => notifyOnMessage,
      languageCode: () => languageCode,
      isSyncing: () => _sync.syncing,
      isRealtimeUp: () => _sync.realtimeUp,
      catchUpToLatest: (String key) => _messages.catchUpToLatest(key),
      onCacheSave: _scheduleCacheSave,
      onLoudState: notifyListeners,
    );
    _messages = MessagesCubit(
      api: this.api,
      conversations: _conversations,
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      activeConversationKey: () => activeConversationKey,
      windowFocused: () => windowFocused,
      isSyncing: () => _sync.syncing,
      removeTypingThrottle: (String key) => _sync.removeTypingThrottle(key),
      onCacheSave: _scheduleCacheSave,
      onLoudState: notifyListeners,
    );
    _sync = SyncCubit(
      api: this.api,
      dispatch: this.dispatch,
      conversations: _conversations,
      messages: _messages,
      contacts: _contacts,
      currentToken: () => loginToken,
      currentAccountId: () => account?.accountId,
      currentCredential: () => credential,
      sessionActive: () => account != null && phase != AuthPhase.loggedOut,
      renewCredential: () => _auth.renewDispatchSession(),
      now: now ?? DateTime.now,
      onCacheSave: _scheduleCacheSave,
      onLoudState: notifyListeners,
    );
    _auth = AuthCubit(
      api: this.api,
      session: _session,
      sync: _sync,
      conversations: _conversations,
      messages: _messages,
      contacts: _contacts,
      rooms: _rooms,
      navigation: _navigation,
      profile: _profile,
      stickers: _stickers,
      flushCache: flushCache,
      restoreCache: _restoreCache,
      startPolling: _startPolling,
      stopPolling: _stopPolling,
      onLoudState: notifyListeners,
    );
    this.api.onUnauthenticated = () => logout(reason: '登录状态已过期，请重新登录');
    // Bind media downloads to the current token or remembered login JWT.
    MediaSource.bind(
      this.api.baseUrl,
      () => loginToken ?? _session.load()?.token,
    );
    MediaImageStore.bind(_imageCache, client: this.api.httpClient);
  }

  final ApiClient api;
  final DispatchChannel dispatch;
  final MessageCacheStore _cache;
  final LocalImageCache _imageCache;
  final CaptchaChallenge _captcha;
  final TimerRegistry _timers = TimerRegistry();
  late final StickersCubit _stickers;
  late final ProfileCubit _profile;
  late final NavigationCubit _navigation;
  late final ContactsCubit _contacts;
  late final RoomsCubit _rooms;
  late final ConversationsCubit _conversations;
  late final MessagesCubit _messages;
  late final SyncCubit _sync;
  late final AuthCubit _auth;

  /// 收到消息时的通知开关（设置页）；未读与列表预览不受它影响。
  bool notifyOnMessage = true;

  /// 窗口是否在前台；桌面壳监听焦点变化后写进来。
  bool windowFocused = true;

  /// 当前界面语言：通知正文这类没有 widget 上下文的文案按它翻译。
  String languageCode = 'zh';

  String draftFor(String key) => _conversations.draftFor(key);

  void setDraft(String key, String text) => _conversations.setDraft(key, text);

  final SettingsStore _store;
  final SessionStore _session;

  String? get lastEmail => _store.loadLastEmail();
  void rememberEmail(String email) => _store.saveLastEmail(email);

  Map<int, String> get avatars => _profile.state.avatars;
  set avatars(Map<int, String> value) => _profile.replaceAvatars(value);

  bool get realtimeUp => _sync.realtimeUp;
  bool get isSyncing => _sync.syncing;
  void reconnectNow() => _sync.reconnectNow();
  String? get logoutReason => _auth.logoutReason;
  String? get restoreError => _auth.restoreError;
  void clearLogoutReason() => _auth.clearLogoutReason();

  // Session identity facade backed by `AuthCubit`; the doc for every field
  // lives on `AuthState`.

  AuthPhase get phase => _auth.state.phase;
  set phase(AuthPhase value) => _auth.setPhase(value);

  bool get switching => _auth.state.switching;
  set switching(bool value) => _auth.setSwitching(value);

  String? get identityToken => _auth.state.identityToken;
  set identityToken(String? value) => _auth.setIdentityToken(value);

  String? get loginToken => _auth.state.loginToken;
  set loginToken(String? value) => _auth.setLoginToken(value);

  DateTime? get loginExpiresAt => _auth.state.loginExpiresAt;
  set loginExpiresAt(DateTime? value) => _auth.setLoginExpiresAt(value);

  Account? get account => _auth.state.account;
  set account(Account? value) => _auth.setAccount(value);

  List<Account> get accounts => _auth.state.accounts;
  set accounts(List<Account> value) => _auth.setAccounts(value);

  DispatchCredential? get credential => _auth.state.credential;
  set credential(DispatchCredential? value) => _auth.setCredential(value);

  /// Relations and rooms facades backed by [ContactsCubit] and [RoomsCubit].
  List<Friendship> get friends => _contacts.state.friends;
  set friends(List<Friendship> value) => _contacts.replaceFriends(value);
  List<Friendship> get pending => _contacts.state.pending;
  set pending(List<Friendship> value) => _contacts.replacePending(value);
  RoomsCubit get roomsCubit => _rooms;
  List<Room> get rooms => _rooms.state.rooms;
  set rooms(List<Room> value) => _rooms.replaceRooms(value);

  /// Compatibility facade backed by [StickersCubit].
  List<StickerPack> get stickerPacks => _stickers.state.packs;
  set stickerPacks(List<StickerPack> value) => _stickers.replacePacks(value);

  bool get hasLocalStickerPacks => _stickers.state.hasCache;
  String? get stickerPacksEtag => _stickers.state.etag;
  List<String> get recentStickerIds => _stickers.state.recentIds;

  // Navigation facade backed by `NavigationCubit`.
  String get view => _navigation.state.view;
  set view(String value) => _navigation.setView(value, silent: true);
  String? get activeConversationKey => _navigation.state.activeConversationKey;
  set activeConversationKey(String? value) =>
      _navigation.setActiveConversationKey(value, silent: true);
  String get filter => _navigation.state.filter;
  set filter(String value) => _navigation.setFilter(value, silent: true);
  String get contactsTab => _navigation.state.contactsTab;
  set contactsTab(String value) =>
      _navigation.setContactsTab(value, silent: true);
  int? get selectedContactId => _navigation.state.selectedContactId;
  set selectedContactId(int? value) =>
      _navigation.setSelectedContact(value, silent: true);
  int? get profileAccountId => _navigation.state.profileAccountId;
  set profileAccountId(int? value) =>
      _navigation.setProfileAccountId(value, silent: true);

  bool isPinned(String key) => _navigation.isPinned(key);

  bool isHidden(String key) =>
      _navigation.isHidden(key, _conversations.latestSeqOf(key));

  void togglePin(String key) {
    _navigation.togglePin(key);
    _scheduleCacheSave();
  }

  void hideConversation(String key) {
    _navigation.hideConversation(
      key,
      latestSeq: _conversations.latestSeqOf(key),
    );
    _scheduleCacheSave();
  }

  void showView(String v) {
    _navigation.showView(v);
    if (v == 'messages') {
      _conversations.promptActiveRead(requireMessagesView: true);
    }
  }

  void selectConversation(String? key) {
    final bool navChanged = _navigation.selectConversation(key, notify: false);
    bool mentionCleared = false;
    if (key != null) {
      mentionCleared = _conversations.clearMention(key);
      _messages.clearHistoryFailure(key);
      if (_conversations.unreadFor(key) > 0) {
        _conversations.scheduleReadReport(key);
      }
      unawaited(_messages.catchUpToLatest(key));
      if (key.startsWith('room:')) {
        final int? roomId = int.tryParse(key.substring('room:'.length));
        if (roomId != null) {
          unawaited(loadRoomMemberCount(roomId));
        }
      } else if (key.startsWith('dm:')) {
        final int? peerId = int.tryParse(key.substring('dm:'.length));
        if (peerId != null && peerOnlineOf(peerId) != null) {
          unawaited(refreshRelations());
        }
      }
    }
    if (navChanged || mentionCleared) {
      notifyListeners();
    }
    _scheduleCacheSave();
  }

  int unreadFor(String key) => _conversations.unreadFor(key);

  bool isTyping(String key) => _sync.isTyping(key);

  bool isMentioned(String key) => _conversations.isMentioned(key);

  int unreadForType(String type) => _conversations.unreadForType(type);

  int get totalUnread => _conversations.totalUnread;

  ChatMessage? lastMessage(String key) => _conversations.lastMessage(key);

  bool isBlocked(int accountId) => _contacts.isBlocked(accountId);

  final MessageNotifier notifier;
  void setNotifyOnMessage(bool value) => notifyOnMessage = value;

  /// 界面语言变了：通知正文等非 widget 文案跟着换。
  void setLanguageCode(String code) => languageCode = code;

  void setWindowFocused(bool value) {
    if (windowFocused == value) {
      return;
    }
    windowFocused = value;
    final String? key = activeConversationKey;
    if (value && key != null) {
      _conversations.promptActiveRead(requireMessagesView: true);
      if (key.startsWith('dm:')) {
        final int? peerId = int.tryParse(key.substring('dm:'.length));
        if (peerId != null && peerOnlineOf(peerId) != null) {
          unawaited(refreshRelations());
        }
      }
    }
    notifyListeners();
  }

  void openProfileById(int accountId) {
    openProfile(accountId);
    unawaited(() async {
      try {
        await loadProfile(accountId);
      } catch (_) {
        // 资料页自己会显示失败态。
      }
    }());
  }

  Future<void> toggleBlock(int accountId) async {
    final bool? blocked = await _contacts.toggleBlock(accountId, notify: false);
    if (blocked == null) {
      return;
    }
    if (blocked) {
      _hideBlockedConversation(accountId);
    }
    notifyListeners();
  }

  /// Removes a blocked peer from active conversation state so the chat list
  /// does not keep showing it.
  void _hideBlockedConversation(int accountId) {
    final String key = 'dm:$accountId';
    _conversations.removeState(key);
    _forgetTyping(accountId);
    if (activeConversationKey == key) {
      activeConversationKey = null;
    }
  }

  void _forgetTyping(int accountId) {
    final String key = 'dm:$accountId';
    _sync.removeTypingThrottle(key);
    _sync.clearIncomingTyping(key);
  }

  Future<List<BlocklistItem>> loadBlocklist() => _contacts.loadBlocklist();
  Future<void> unblockAccount(int accountId) =>
      _contacts.unblockAccount(accountId);
  void setFilter(String f) => _navigation.setFilter(f);
  void setContactsTab(String t) => _navigation.setContactsTab(t);
  void setSelectedContact(int? id) => _navigation.setSelectedContact(id);
  void openProfile(int id) => _navigation.openProfile(id);
  void closeProfile() => _navigation.closeProfile();

  bool _disposed = false;

  bool get isReady => phase == AuthPhase.ready;
  bool get isBusy => phase == AuthPhase.busy;

  /// 晚到的异步回调可能在 dispose 之后才 notify：统一在这里挡掉。
  @override
  void notifyListeners() {
    if (_disposed) {
      return;
    }
    super.notifyListeners();
  }

  Paged<RoomMember>? membersOf(int roomId) => _rooms.membersOf(roomId);

  /// 消息发送者显示名。消息 DTO 不带 `sender_name`：群聊从成员资料取，
  /// 私聊回退会话标题，自己回退当前账号名，最后才用短号。
  String senderNameFor(Conversation conv, ChatMessage message) {
    final String? cached = message.senderName;
    if (cached != null && cached.isNotEmpty) {
      return cached;
    }
    return senderNameForId(conv, message.senderAccountId);
  }

  /// 按账号取显示名：引用块只有 sender_id，没有现成的 ChatMessage。
  String senderNameForId(Conversation conv, int accountId) {
    final Account? me = account;
    if (me != null && accountId == me.accountId && me.displayName.isNotEmpty) {
      return me.displayName;
    }
    if (conv.isRoom) {
      for (final RoomMember member
          in membersOf(conv.targetId)?.items ?? const <RoomMember>[]) {
        if (member.accountId == accountId) {
          return member.displayName;
        }
      }
    } else if (me == null || accountId != me.accountId) {
      return conv.title;
    }
    return '#${shortAccountId(accountId)}';
  }

  int? roomMemberCountOf(int roomId) => _rooms.memberCountOf(roomId);
  int pendingJoinRequestsOf(int roomId) => _rooms.pendingJoinRequestsOf(roomId);
  int get totalPendingJoinRequests => _rooms.totalPendingJoinRequests;
  bool? peerOnlineOf(int accountId) => _contacts.peerOnlineOf(accountId);
  Profile? profileOf(int accountId) => _profile.profileOf(accountId);
  RoomDetail? roomOf(int roomId) => _rooms.roomOf(roomId);
  Future<Profile> loadProfile(int accountId) => _profile.loadProfile(accountId);
  Future<RoomDetail> loadRoom(int roomId) => _rooms.loadRoom(roomId);
  Future<void> loadRoomMemberCount(int roomId) =>
      _rooms.loadRoomMemberCount(roomId);

  List<ChatMessage> messagesOf(String key) => _messages.messagesOf(key);

  List<Conversation> get conversations => _conversations.conversations;

  Conversation? conversationOf(String key) =>
      _conversations.conversationOf(key);

  // —— 认证 ——

  /// 发送注册邮箱验证码：先向后端取阿里云公开配置，再唤起本地回环页完成人机验证，最后调发码接口。
  Future<EmailCodeResult> requestRegisterEmailCode({
    required String email,
  }) async {
    final CaptchaConfig config = await api.captchaConfig();
    final String verifyParam = await _captcha.verify(
      config: config,
      languageCode: languageCode,
    );
    return api.sendEmailCode(email: email, captchaVerifyParam: verifyParam);
  }

  void cancelCaptcha() => _captcha.cancel();
  Future<void> reopenCaptcha() => _captcha.reopen();

  /// 注册成功后不自动登录（#1 不签发 JWT），调用方自己再调 [login]。
  Future<void> register({
    required String email,
    required String password,
    required String displayName,
    required String emailCode,
  }) async {
    await api.register(
      email: email,
      password: password,
      displayName: displayName,
      emailCode: emailCode,
    );
  }

  Future<void> login({
    required String email,
    required String password,
    bool remember = true,
  }) => _auth.login(email: email, password: password, remember: remember);

  Future<void> restore() => _auth.restore();

  /// The remembered local session for the login page's "remember me" card;
  /// without one the email/password form stays.
  StoredSession? get rememberedSession => _auth.rememberedSession;

  /// 重登先把本机缓存的最后一段消息和上次会话铺回去，再让快照与历史覆盖。
  void _restoreCache(int accountId) {
    final JsonMap? data = _cache.load(accountId);
    if (data == null) {
      return;
    }
    final JsonMap? rawTitles = asJsonMap(data['dm_titles']);
    if (rawTitles != null) {
      final Map<String, String> titles = <String, String>{};
      rawTitles.forEach((String key, Object? value) {
        if (value is String && value.isNotEmpty) {
          titles[key] = value;
        }
      });
      _conversations.replaceDmTitles(titles);
    }
    final JsonMap? rawDrafts = asJsonMap(data['drafts']);
    if (rawDrafts != null) {
      final Map<String, String> drafts = <String, String>{};
      rawDrafts.forEach((String key, Object? value) {
        if (value is String && value.trim().isNotEmpty) {
          drafts[key] = value;
        }
      });
      _conversations.replaceDrafts(drafts);
    }
    final Object? rawMentioned = data['mentioned'];
    if (rawMentioned is JsonList) {
      _conversations.replaceMentioned(rawMentioned.whereType<String>());
    }
    final Object? rawPinned = data['pinned'];
    final JsonMap? rawHidden = asJsonMap(data['hidden']);
    _navigation.restorePinnedAndHidden(
      pinned: rawPinned is JsonList ? rawPinned.whereType<String>() : null,
      hidden: rawHidden == null
          ? null
          : <String, int>{
              for (final MapEntry<String, Object?> entry in rawHidden.entries)
                if (entry.value is num) entry.key: (entry.value as num).toInt(),
            },
    );
    final JsonMap? rawMessages = asJsonMap(data['messages']);
    if (rawMessages != null) {
      final Map<String, List<ChatMessage>> restored =
          <String, List<ChatMessage>>{};
      rawMessages.forEach((String key, Object? list) {
        if (list is! JsonList) {
          return;
        }
        final List<ChatMessage> parsed = <ChatMessage>[];
        for (final JsonMap item in list.whereType<JsonMap>()) {
          final DateTime? sentAt = DateTime.tryParse(
            item['sent_at'] as String? ?? '',
          );
          final String text = item['text'] as String? ?? '';
          if (sentAt == null || text.isEmpty) {
            continue;
          }
          final JsonMap? rawReply = asJsonMap(item['reply_to']);
          parsed.add(
            ChatMessage(
              localId: item['local_id'] as String? ?? 'cache:${parsed.length}',
              conversationKey: key,
              text: text,
              sentAt: sentAt,
              state: MessageState.values.firstWhere(
                (MessageState s) => s.name == item['state'],
                orElse: () => MessageState.sent,
              ),
              mine: item['mine'] == true,
              senderAccountId: (item['sender'] as num?)?.toInt() ?? 0,
              serverIdText: item['server_id_text'] as String?,
              convSeq: (item['conv_seq'] as num?)?.toInt(),
              clientMessageId: item['client_message_id'] as String?,
              senderName: item['sender_name'] as String?,
              replyTo: rawReply == null
                  ? null
                  : MessageReply.fromJson(rawReply),
            ),
          );
        }
        if (parsed.isNotEmpty) {
          restored[key] = parsed;
        }
      });
      _messages.restoreMessages(restored);
    }
    final Object? active = data['active'];
    if (active is String &&
        conversations.any((Conversation c) => c.key == active)) {
      activeConversationKey = active;
      view = 'messages';
    }
    notifyListeners();
  }

  JsonMap _exportCache() {
    final JsonMap messages = <String, Object?>{};
    _messages.byConversation.forEach((String key, List<ChatMessage> list) {
      final int start = list.length > 200 ? list.length - 200 : 0;
      messages[key] = <JsonMap>[
        for (final ChatMessage m in list.skip(start))
          <String, Object?>{
            'local_id': m.localId,
            'text': m.text,
            'sent_at': m.sentAt.toIso8601String(),
            'state': m.state.name,
            'mine': m.mine,
            'sender': m.senderAccountId,
            'server_id_text': m.serverIdText,
            'conv_seq': m.convSeq,
            'client_message_id': m.clientMessageId,
            'sender_name': m.senderName,
            if (m.replyTo != null) 'reply_to': m.replyTo!.toJson(),
          },
      ];
    });
    return <String, Object?>{
      'active': activeConversationKey,
      'drafts': _conversations.drafts,
      'dm_titles': _conversations.dmTitles,
      'mentioned': _conversations.mentioned.toList(growable: false),
      'pinned': _navigation.state.pinned.toList(growable: false),
      'hidden': _navigation.state.hidden,
      'messages': messages,
    };
  }

  void _scheduleCacheSave() {
    _timers.schedule('cache', const Duration(milliseconds: 300), flushCache);
  }

  /// 退出前同步落盘；桌面壳在关闭时直接调用。
  void flushCache() {
    _timers.cancel('cache');
    final int? id = account?.accountId;
    if (id == null) {
      return;
    }
    _cache.save(id, _exportCache());
  }

  bool isHistoryLoading(String key) => _messages.isHistoryLoading(key);
  bool isHistoryDone(String key) => _messages.isHistoryDone(key);
  bool isHistoryFailed(String key) => _messages.isHistoryFailed(key);

  Future<void> loadHistory(Conversation conv, {bool open = false}) =>
      _messages.loadHistory(conv, open: open);

  Future<void> retryHistory(Conversation conv) {
    _messages.clearHistoryFailure(conv.key);
    return _messages.loadHistory(conv, open: true);
  }

  void logout({String? reason}) => _auth.logout(reason: reason);

  Future<void> deleteAccount({required String password}) async {
    final Account? current = account;
    final String? token = loginToken;
    if (current == null || token == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    if (current.isAgent) {
      throw ApiException(code: 'forbidden', message: 'agent 账号不能注销');
    }
    await api.deleteAccount(token: token, password: password);
    // Clear caches after logout because logout flushes the current account cache.
    logout();
    _cache.clear(current.accountId);
    _syncAvatars(<(int, String?)>[(current.accountId, null)]);
    await MediaImageStore.clearAll();
  }

  Future<int> imageCacheBytes() => MediaImageStore.totalBytes();
  Future<void> clearImageCache() => MediaImageStore.clearAll();

  // —— 账号 ——

  Future<void> refreshAll() => _auth.refreshAll();

  void _startPolling() => _contacts.startPolling(refreshRelations);

  void _stopPolling() => _contacts.stopPolling();

  Future<void> refreshRelations() async {
    final String? token = loginToken;
    final int? meId = account?.accountId;
    if (!isReady || switching || token == null) {
      return;
    }
    final String? active = activeConversationKey;
    if (active != null && active.startsWith('room:')) {
      final int? roomId = int.tryParse(active.substring('room:'.length));
      if (roomId != null) {
        unawaited(loadRoomMemberCount(roomId));
      }
    }
    try {
      final List<Object> results = await Future.wait(<Future<Object>>[
        api.friendships(token: token, status: 'accepted'),
        api.friendships(token: token, status: 'pending'),
        api.rooms(token),
      ]);
      if (_auth.isSessionStale(token, meId)) {
        return;
      }
      final List<Friendship> nextFriends = results[0] as List<Friendship>;
      final List<Friendship> nextPending = (results[1] as List<Friendship>)
          .where((Friendship f) => f.incoming)
          .toList();
      final List<Room> nextRooms = results[2] as List<Room>;
      if (ContactsCubit.sameFriends(nextFriends, friends) &&
          ContactsCubit.sameFriends(nextPending, pending) &&
          RoomsCubit.sameRooms(nextRooms, rooms)) {
        return;
      }
      _contacts.applyRelations(friends: nextFriends, pending: nextPending);
      _rooms.replaceRooms(nextRooms);
      _syncAvatars(
        nextFriends.map((Friendship f) => (f.peerAccountId, f.avatar)),
      );
      _auth.dropStaleActive();
      notifyListeners();
    } catch (_) {
      // Retry on the next poll cycle; 401 is handled by ApiClient.onUnauthenticated.
    }
  }

  Future<void> switchAccount(int accountId) => _auth.switchAccount(accountId);

  // Profile and avatars are delegated to `ProfileCubit`.

  Future<MyProfile> myProfile() => _profile.fetchMyProfile();

  Future<void> updateProfile({
    required String displayName,
    required String gender,
    DateTime? birthday,
  }) async {
    final Account? current = account;
    if (current == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    final MyProfile? updated = await _profile.updateProfile(
      displayName: displayName,
      gender: gender,
      birthday: birthday,
    );
    if (updated == null) {
      return;
    }
    account = Account(
      accountId: current.accountId,
      type: current.type,
      displayName: updated.displayName,
      avatar: updated.avatar,
      gender: updated.gender,
      birthday: updated.birthday,
    );
    try {
      await refreshAll();
    } catch (_) {
      // Profile save already committed; list refresh recovers on the next poll.
    }
    final Account? me = account;
    if (me == null || me.accountId != current.accountId) {
      return;
    }
    accounts = accounts
        .map((Account a) => a.accountId == current.accountId ? me : a)
        .toList();
    notifyListeners();
  }

  String? avatarOf(int accountId) => _profile.avatarOf(accountId);
  bool _syncAvatars(Iterable<(int, String?)> entries) =>
      _profile.syncAvatars(entries);
  Future<void> updateAvatar(String? key) => _profile.updateAvatar(key);
  Future<String> uploadAvatar({
    required Uint8List bytes,
    required String contentType,
    bool alreadyPrepared = false,
    void Function(String stage)? onStage,
  }) => _profile.uploadAvatar(
    bytes: bytes,
    contentType: contentType,
    alreadyPrepared: alreadyPrepared,
    onStage: onStage,
  );

  static const List<Duration> _uploadRetryDelays = <Duration>[
    Duration(milliseconds: 500),
    Duration(seconds: 1),
    Duration(seconds: 2),
  ];

  /// 测试接缝：退避节奏可整体替换（生产默认 0.5/1/2 秒），单测置零避免真实等待。
  @visibleForTesting
  static List<Duration> uploadRetryDelays = _uploadRetryDelays;

  @visibleForTesting
  static void debugResetUploadRetryDelays() =>
      uploadRetryDelays = _uploadRetryDelays;

  /// 只重试网络、超时与 5xx；4xx（校验/权限/额度）重试也不会变好，直接抛给界面。
  Future<T> _withUploadRetry<T>(Future<T> Function() action) async {
    final String? token = loginToken;
    final int? meId = account?.accountId;
    for (int attempt = 0; ; attempt++) {
      try {
        return await action();
      } on ApiException catch (e) {
        if (_auth.isSessionStale(token, meId) ||
            attempt >= uploadRetryDelays.length ||
            !_retryableUpload(e)) {
          rethrow;
        }
        await Future<void>.delayed(uploadRetryDelays[attempt]);
        if (_auth.isSessionStale(token, meId)) {
          rethrow;
        }
      }
    }
  }

  static bool _retryableUpload(ApiException e) =>
      e.code == 'network' ||
      e.code == 'upstream_unavailable' ||
      (e.statusCode ?? 0) >= 500;

  // Personal sticker packs are delegated to `StickersCubit`.

  static const int kRecentStickerLimit = StickersCubit.kRecentStickerLimit;
  bool primeStickerCache() => _stickers.primeCache();
  void noteStickerUsed(String stickerId) =>
      _stickers.noteStickerUsed(stickerId);
  Future<bool> loadStickerPacks({bool force = false}) =>
      _stickers.loadStickerPacks(force: force);
  Future<StickerPack> createStickerPack(String name) =>
      _stickers.createStickerPack(name);
  Future<void> renameStickerPack(int packId, String name) =>
      _stickers.renameStickerPack(packId, name);
  Future<void> deleteStickerPack(int packId) =>
      _stickers.deleteStickerPack(packId);

  Future<Sticker> uploadSticker({
    required int packId,
    required Uint8List bytes,
    required String contentType,
    bool alreadyPrepared = false,
    String? reuseStickerId,
    void Function(String stage)? onStage,
    void Function(String stickerId)? onTicketIssued,
  }) => _stickers.uploadSticker(
    packId: packId,
    bytes: bytes,
    contentType: contentType,
    alreadyPrepared: alreadyPrepared,
    reuseStickerId: reuseStickerId,
    onStage: onStage,
    onTicketIssued: onTicketIssued,
  );

  Future<void> deleteSticker({
    required int packId,
    required String stickerId,
  }) => _stickers.deleteSticker(packId: packId, stickerId: stickerId);

  Future<CreatedAgent> createAgent(String displayName) async {
    final CreatedAgent created = await api.createAgent(
      token: loginToken!,
      displayName: displayName,
    );
    // Preserve the one-time key even if refreshing accounts fails.
    try {
      accounts = await api.mine(identityToken ?? loginToken!);
      _syncAvatars(accounts.map((Account a) => (a.accountId, a.avatar)));
    } catch (_) {
      // Next refreshAll reconciles accounts; returning created takes precedence.
    }
    await refreshRelations();
    notifyListeners();
    return created;
  }

  Future<void> deleteAgent(int accountId) async {
    final Account? current = account;
    final String? token = identityToken ?? loginToken;
    if (current == null || token == null) {
      throw ApiException(code: 'unauthenticated', message: 'signed out');
    }
    if (current.isAgent) {
      throw ApiException(code: 'forbidden', message: 'agent 账号不能删除账号');
    }
    await api.deleteAgent(token: token, accountId: accountId);
    if (_disposed || account?.accountId != current.accountId) {
      return;
    }
    _profile.removeProfile(accountId);
    _conversations.removeDraft('dm:$accountId');
    if (activeConversationKey == 'dm:$accountId') {
      activeConversationKey = null;
    }
    accounts = accounts.where((Account a) => a.accountId != accountId).toList();
    _contacts.removePeer(accountId);
    _conversations.removeDmTitle('dm:$accountId');
    _syncAvatars(<(int, String?)>[(accountId, null)]);
    notifyListeners();
    try {
      await refreshAll();
    } catch (_) {
      // Deletion committed; next poll recovers if refresh fails.
    }
  }

  // Contacts and rooms are delegated to `ContactsCubit` and `RoomsCubit`.

  Future<void> requestFriend(int peerAccountId) async {
    if (await _contacts.requestFriend(peerAccountId)) {
      await refreshAll();
    }
  }

  Future<void> respondFriend(int peerAccountId, String action) async {
    final String? token = loginToken;
    final int? meId = account?.accountId;
    if (!await _contacts.respondFriend(peerAccountId, action)) {
      return;
    }
    _profile.removeProfile(peerAccountId);
    await refreshAll();
    if (_auth.isSessionStale(token, meId)) {
      return;
    }
    if (action != 'accept') {
      return;
    }
    final Conversation? conv = conversationOf('dm:$peerAccountId');
    if (conv == null) {
      return;
    }
    final String key = conv.key;
    try {
      await sendMessage(conv, '我们已经是好友啦，一起来聊天吧OWO');
    } catch (_) {
      if (_auth.isSessionStale(token, meId)) {
        return;
      }
      // Retry once after friendship projection settles.
      _contacts.scheduleWelcomeRetry(() {
        if (_auth.isSessionStale(token, meId)) {
          return;
        }
        final ChatMessage? msg = lastMessage(key);
        final Conversation? live = conversationOf(key);
        if (msg == null || msg.state != MessageState.failed || live == null) {
          return;
        }
        unawaited(retryMessage(live, msg).catchError((Object _) {}));
      });
    }
  }

  Future<void> deleteFriend(int peerAccountId) async {
    if (!await _contacts.deleteFriend(peerAccountId)) {
      return;
    }
    _profile.removeProfile(peerAccountId);
    _conversations.removeDraft('dm:$peerAccountId');
    _forgetTyping(peerAccountId);
    if (activeConversationKey == 'dm:$peerAccountId') {
      activeConversationKey = null;
    }
    await refreshAll();
  }

  Future<void> removeUnavailableFriend(int peerAccountId) async {
    if (!await _contacts.removeUnavailableFriend(peerAccountId)) {
      return;
    }
    _profile.removeProfile(peerAccountId);
    _conversations.removeDraft('dm:$peerAccountId');
    _forgetTyping(peerAccountId);
    hideConversation('dm:$peerAccountId');
    await refreshAll();
  }

  /// 删除好友并拉黑：双方均不能再发起好友申请或私聊。
  Future<void> deleteFriendAndBlock(int peerAccountId) async {
    if (!await _contacts.deleteFriendAndBlock(peerAccountId)) {
      return;
    }
    _conversations.removeDraft('dm:$peerAccountId');
    _profile.removeProfile(peerAccountId);
    _forgetTyping(peerAccountId);
    if (activeConversationKey == 'dm:$peerAccountId') {
      activeConversationKey = null;
    }
    await refreshAll();
  }

  Future<Room> createRoom(String name, {String? description}) async {
    final String? token = loginToken;
    final int? meId = account?.accountId;
    final Room room = await _rooms.createRoom(name, description: description);
    if (_auth.isSessionStale(token, meId)) {
      return room;
    }
    await refreshAll();
    return room;
  }

  Future<bool> addMember(int roomId, int accountId) =>
      _rooms.addMember(roomId, accountId);

  Future<void> leaveRoom(int roomId) async {
    if (!await _rooms.leaveRoom(roomId)) {
      return;
    }
    if (activeConversationKey == 'room:$roomId') {
      activeConversationKey = null;
    }
    _conversations.removeState('room:$roomId');
    _messages.clearCatchUpStuck('room:$roomId');
    await refreshAll();
  }

  Future<void> removeMember(int roomId, int accountId) async {
    await _rooms.removeMember(roomId, accountId);
  }

  Future<Paged<RoomMember>> loadMembers(int roomId, {bool force = false}) =>
      _rooms.loadMembers(roomId, force: force);

  Future<Paged<RoomMember>> loadMoreMembers(int roomId) =>
      _rooms.loadMoreMembers(roomId);

  // —— 发言 ——

  void noteTyping(Conversation conv, {bool opened = false}) =>
      _sync.noteTyping(conv, opened: opened);

  Future<void> sendMessage(
    Conversation conv,
    String text, {
    ChatMessage? replyTo,
  }) => _messages.sendMessage(conv, text, replyTo: replyTo);

  Future<void> retryMessage(Conversation conv, ChatMessage message) =>
      _messages.retryMessage(conv, message);
  @override
  void dispose() {
    if (_disposed) {
      return;
    }
    _disposed = true;
    unawaited(_auth.close());
    _conversations.cancelReadTimer();
    unawaited(_sync.close());
    _stopPolling();
    _timers.dispose();
    _captcha.cancel();
    flushCache();
    unawaited(_stickers.close());
    unawaited(_profile.close());
    unawaited(_navigation.close());
    unawaited(_contacts.close());
    unawaited(_rooms.close());
    unawaited(_conversations.close());
    unawaited(_messages.close());
    // 先摘掉回调再关连接：晚到的 401 或推送不能对已 dispose 的 notifier 调 notifyListeners。
    api.onUnauthenticated = null;
    unawaited(dispatch.disconnect());
    // The production client owns a timer registry that must not outlive it;
    // fakes implement the bare channel interface with nothing to dispose.
    final DispatchChannel channel = dispatch;
    if (channel is DispatchClient) {
      channel.dispose();
    }
    api.close();
    super.dispose();
  }
}
