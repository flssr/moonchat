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
import '../stickers.dart';
import '../i18n/moon_strings.dart';
import 'contacts_cubit.dart';
import 'navigation_cubit.dart';
import 'profile_cubit.dart';
import 'rooms_cubit.dart';
import 'stickers_cubit.dart';
import 'timer_registry.dart';

enum AuthPhase { loggedOut, busy, ready }

enum MessageState { sending, sent, failed }

/// SYNC 缓冲里的事件：READY 后先缓冲，快照落地后再按版本规则归并。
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

enum _Apply { applied, gap, needSync }

/// 会话坐标：私聊是对端账号 id，群聊是 `room_id`（`docs/truth/frontend/README.md`）。
class Conversation {
  Conversation({
    required this.type,
    required this.targetId,
    required this.title,
    this.ownerAccountId,
    this.memberCount,
  });

  final String type; // 'dm' | 'room'
  final int targetId;
  final String title;
  final int? ownerAccountId;
  final int? memberCount;

  String get key => '$type:$targetId';
  bool get isRoom => type == 'room';
}

class ChatMessage {
  ChatMessage({
    required this.localId,
    required this.conversationKey,
    required this.text,
    required this.sentAt,
    required this.state,
    required this.mine,
    required this.senderAccountId,
    this.serverIdText,
    this.convSeq,
    this.clientMessageId,
    this.senderName,
    this.replyTo,
  });

  final String localId;
  final String conversationKey;
  String text;
  DateTime sentAt;
  MessageState state;
  final bool mine;

  /// `message_id` 是消息身份，可能超过 JS 的 2^53；比较一律用字符串。
  String? serverIdText;

  /// 会话内严格顺序；本地「发送中」还没有序号。
  int? convSeq;

  /// 网络重试时复用，服务端按它防重。
  String? clientMessageId;
  String? senderName;

  /// 被引用消息的快照；发送中的本地消息先带着它显示，服务端回声后以服务端为准。
  MessageReply? replyTo;

  /// 群聊里用来取发送者的名字与头像；私聊对端就是会话的目标账号。
  int senderAccountId;
}

/// 客户端唯一的可变状态源。视图只读它、只调它的动作。
///
/// 实时事件与未读快照来自 Dispatch `/im`；发送、历史与已读走 Biz REST，
/// 归并规则见 `docs/truth/frontend/dispatch-sync.md`。
class AppState extends ChangeNotifier {
  AppState({
    ApiClient? api,
    DispatchChannel? dispatch,
    SettingsStore? store,
    SessionStore? session,
    MessageNotifier? notifier,
    MessageCacheStore? cache,
    StickerCacheStore? stickerCache,
    LocalImageCache? imageCache,
    CaptchaChallenge? captcha,
    DateTime Function()? now,
  }) : api = api ?? ApiClient(),
       dispatch = dispatch ?? createDispatchChannel(),
       _store = store ?? createSettingsStore(),
       _session = session ?? createSessionStore(),
       _notifier = notifier ?? const NoopNotifier(),
       _cache = cache ?? const NoopMessageCacheStore(),
       _imageCache = imageCache ?? const NoopImageCache(),
       _captcha = captcha ?? BrowserCaptchaChallenge(),
       _now = now ?? DateTime.now {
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
    // 401 一律回登录页（`docs/truth/frontend/README.md`）：凭据没了就别再让界面假装还在线。
    this.api.onUnauthenticated = logout;
    // 头像/表情图片走同一个 Biz 基地址；token 用闭包读当前值，切号与续期不用再同步。
    // 登录页的「记住我」卡片还没换到账号会话：本地图片缓存未命中时用记住的登录 JWT 现拉
    // 头像（媒体接口只校验已认证），否则只能退回首字头像。
    MediaSource.bind(
      this.api.baseUrl,
      () => loginToken ?? _session.load()?.token,
    );
    MediaImageStore.bind(_imageCache, client: this.api.httpClient);
  }

  final ApiClient api;
  final DispatchChannel dispatch;
  final MessageNotifier _notifier;
  final MessageCacheStore _cache;
  final LocalImageCache _imageCache;
  final CaptchaChallenge _captcha;
  final DateTime Function() _now;
  final TimerRegistry _timers = TimerRegistry();
  late final StickersCubit _stickers;
  late final ProfileCubit _profile;
  late final NavigationCubit _navigation;
  late final ContactsCubit _contacts;
  late final RoomsCubit _rooms;

  /// 收到消息时的通知开关（设置页）；未读与列表预览不受它影响。
  bool notifyOnMessage = true;

  /// 窗口是否在前台；桌面壳监听焦点变化后写进来。
  bool windowFocused = true;

  /// 服务端下发的完整会话状态：未读、read_seq、latest_seq 与预览都只认它。
  final Map<String, ConversationState> _states = <String, ConversationState>{};
  Set<int> get _blocked => _contacts.state.blocked;
  final Map<String, String> _drafts = <String, String>{};
  final Map<String, String> _dmTitles = <String, String>{};

  /// 群聊里被 @ 的会话（“有人@我”），打开会话或切号时清掉。
  final Set<String> _mentioned = <String>{};

  final Set<String> _pendingReadReports = <String>{};
  Timer? _readTimer;

  // —— 对方正在输入（仅私聊） ——
  /// 打开输入框或内容变化时立刻发一帧；对端 2 秒没有收到新帧就隐藏。
  /// 发送端只做 1 秒节流，给服务端 1 秒节流留出余量，避免把最后一帧吞掉。
  static const Duration _typingSendInterval = Duration(seconds: 1);
  static const Duration _typingDisplayTtl = Duration(seconds: 2);

  final Map<String, DateTime> _typingLastSent = <String, DateTime>{};
  final Map<String, DateTime> _incomingTypingUntil = <String, DateTime>{};
  final Map<String, Timer> _incomingTypingTimers = <String, Timer>{};

  /// READY 后先缓冲事件，快照落地后再归并；溢出就关连接、重连重新同步。
  final List<_SyncEvent> _syncBuffer = <_SyncEvent>[];
  final Map<String, ConversationState> _syncBaseline =
      <String, ConversationState>{};
  bool _syncing = false;
  int _syncRetries = 0;
  Timer? _syncRetryTimer;
  Timer? _snapshotTimer;

  /// 会话内序号参与比较的窗口；缓冲上限按事件条数算。
  static const int _syncBufferLimit = 512;

  /// Web/桌面统一由状态层退避重连；桌面壳不再自带重连。
  Timer? _reconnectTimer;
  int _reconnectAttempt = 0;

  /// 登录页“记住我”的选择：续期与切号要沿用，不能当成一次新的“记住”。
  bool _rememberSession = true;

  /// 当前界面语言：通知正文这类没有 widget 上下文的文案按它翻译。
  String languageCode = 'zh';

  String draftFor(String key) => _drafts[key] ?? '';

  void setDraft(String key, String text) {
    if (text.trim().isEmpty) {
      _drafts.remove(key);
    } else {
      _drafts[key] = text;
    }
    _scheduleCacheSave();
    notifyListeners();
  }

  final SettingsStore _store;

  /// 本机记住的登录态：刷新页面后用它恢复会话（issue #24）。
  final SessionStore _session;

  /// 上次登录用的邮箱（本机偏好）：登录页预填，不跟“记住我”绑定。
  String? get lastEmail => _store.loadLastEmail();

  void rememberEmail(String email) => _store.saveLastEmail(email);

  /// Local avatar cache facade backed by [ProfileCubit].
  Map<int, String> get avatars => _profile.state.avatars;
  set avatars(Map<int, String> value) => _profile.replaceAvatars(value);

  /// Dispatch 通道是否已 READY；历史/收发都走 REST，不再以它为前置。
  bool realtimeUp = false;

  /// READY 后正在等快照/归并缓冲；测试与窄屏提示可用，不作为界面开关。
  bool get isSyncing => _syncing;

  AuthPhase phase = AuthPhase.loggedOut;

  /// 切账号进行中：外壳保持挂载，只显示忙碌态。
  bool switching = false;

  /// 归属者的登录 JWT：切号与 `GET /api/accounts/mine` 永远用它。
  /// 切进 agent 后 `loginToken` 会变成该 agent 的 JWT，但 agent 不能替归属者再切号。
  String? identityToken;

  String? loginToken;
  DateTime? loginExpiresAt;
  Account? account;
  List<Account> accounts = const <Account>[];

  /// `/im` 首帧认证与到期换新用的凭据；业务 REST 仍用 [loginToken]。
  DispatchCredential? credential;

  /// Relations and rooms facades backed by [ContactsCubit] and [RoomsCubit].
  List<Friendship> get friends => _contacts.state.friends;
  set friends(List<Friendship> value) => _contacts.replaceFriends(value);
  List<Friendship> get pending => _contacts.state.pending;
  set pending(List<Friendship> value) => _contacts.replacePending(value);
  List<Room> get rooms => _rooms.state.rooms;
  set rooms(List<Room> value) => _rooms.replaceRooms(value);

  /// Compatibility facade backed by [StickersCubit].
  List<StickerPack> get stickerPacks => _stickers.state.packs;
  set stickerPacks(List<StickerPack> value) => _stickers.replacePacks(value);

  bool get hasLocalStickerPacks => _stickers.state.hasCache;
  String? get stickerPacksEtag => _stickers.state.etag;
  List<String> get recentStickerIds => _stickers.state.recentIds;

  final Map<String, List<ChatMessage>> _messages =
      <String, List<ChatMessage>>{};

  Timer? _renewTimer;
  Timer? _credentialTimer;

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
      _navigation.isHidden(key, _states[key]?.latestSeq ?? 0);

  void togglePin(String key) {
    _navigation.togglePin(key);
    _scheduleCacheSave();
  }

  void hideConversation(String key) {
    _navigation.hideConversation(key, latestSeq: _states[key]?.latestSeq ?? 0);
    _scheduleCacheSave();
  }

  void showView(String v) => _navigation.showView(v);

  void selectConversation(String? key) {
    final bool navChanged = _navigation.selectConversation(key, notify: false);
    bool mentionCleared = false;
    if (key != null) {
      mentionCleared = _mentioned.remove(key);
      _historyFailed.remove(key);
      if (unreadFor(key) > 0) {
        _scheduleReadReport(key);
      }
      unawaited(_catchUpToLatest(key));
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

  int unreadFor(String key) => _states[key]?.unreadCount ?? 0;

  /// 仅私聊使用；过期后即使清理定时器还没跑，也不再显示。
  bool isTyping(String key) {
    final DateTime? until = _incomingTypingUntil[key];
    return until != null && _now().isBefore(until);
  }

  bool isMentioned(String key) => _mentioned.contains(key);

  /// 会话分类的未读合计：私聊/群聊页签右上角用它。
  int unreadForType(String type) => conversations
      .where((Conversation c) => type == 'dm' ? c.type == 'dm' : c.isRoom)
      .fold<int>(0, (int sum, Conversation c) => sum + unreadFor(c.key));

  int get totalUnread => conversations.fold<int>(
    0,
    (int sum, Conversation c) => sum + unreadFor(c.key),
  );

  /// 列表预览优先用已加载的最后一条；没加载过就用快照里的 `latest_message`。
  ChatMessage? lastMessage(String key) {
    final List<ChatMessage>? list = _messages[key];
    if (list != null && list.isNotEmpty) {
      return list.last;
    }
    final ConversationState? state = _states[key];
    final MessageRecord? latest = state?.latestMessage;
    if (latest == null) {
      return null;
    }
    return ChatMessage(
      localId: 'preview:${latest.messageId}',
      conversationKey: key,
      text: latest.text,
      sentAt: latest.sentAt ?? DateTime.now().toUtc(),
      state: MessageState.sent,
      mine: latest.senderId == account?.accountId,
      senderAccountId: latest.senderId,
      serverIdText: latest.messageId,
      convSeq: latest.convSeq,
      replyTo: latest.replyTo,
    );
  }

  bool isBlocked(int accountId) => _contacts.isBlocked(accountId);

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
      if (unreadFor(key) > 0) {
        unawaited(_catchUpToLatest(key));
        _scheduleReadReport(key);
      }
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
    _states.remove(key);
    _typingLastSent.remove(key);
    _clearIncomingTyping(key);
    if (activeConversationKey == key) {
      activeConversationKey = null;
    }
  }

  Future<List<BlocklistItem>> loadBlocklist() => _contacts.loadBlocklist();
  Future<void> unblockAccount(int accountId) =>
      _contacts.unblockAccount(accountId);
  void setFilter(String f) => _navigation.setFilter(f);
  void setContactsTab(String t) => _navigation.setContactsTab(t);
  void setSelectedContact(int? id) => _navigation.setSelectedContact(id);
  void openProfile(int id) => _navigation.openProfile(id);
  void closeProfile() => _navigation.closeProfile();

  void _resetNavigation() {
    _navigation.reset();
    _states.clear();
  }

  /// 历史翻页的运行状态：同一个会话不并发拉；空页即到底；失败后先不重试。
  final Set<String> _historyLoading = <String>{};
  final Set<String> _historyDone = <String>{};
  final Set<String> _historyFailed = <String>{};

  /// 正在把本地会话补齐到最新：同一会话复用同一个 Future，避免选中、
  /// 快照回填与历史加载各拉一遍。
  final Map<String, Future<bool>> _catchUps = <String, Future<bool>>{};

  /// Catch-ups blocked by a permanent visibility hole: (latestSeq, runEnd).
  final Map<String, (int, int)> _catchUpStuck = <String, (int, int)>{};

  /// 一次打开最多补的页数（每页 100 条）。极端积压分多次打开收敛，
  /// 不因一条会话把打开动作放大成几十个请求。
  static const int _catchUpPageLimit = 10;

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
  bool? peerOnlineOf(int accountId) => _contacts.peerOnlineOf(accountId);
  Profile? profileOf(int accountId) => _profile.profileOf(accountId);
  RoomDetail? roomOf(int roomId) => _rooms.roomOf(roomId);
  Future<Profile> loadProfile(int accountId) => _profile.loadProfile(accountId);
  Future<RoomDetail> loadRoom(int roomId) => _rooms.loadRoom(roomId);
  Future<void> loadRoomMemberCount(int roomId) =>
      _rooms.loadRoomMemberCount(roomId);

  List<ChatMessage> messagesOf(String key) =>
      _messages[key] ?? const <ChatMessage>[];

  /// 会话列表：好友 → 私聊，我加入的群 → 群聊。顺序稳定，不按活跃度排。
  /// 我拉黑的人不出现在聊天界面（解黑后自动回来）；拉黑不删好友，联系人页仍然看得见。
  List<Conversation> get conversations {
    final List<Conversation> out = <Conversation>[
      for (final Friendship f in friends)
        if (!_blocked.contains(f.peerAccountId))
          Conversation(
            type: 'dm',
            targetId: f.peerAccountId,
            title: f.displayName,
          ),
      for (final Room r in rooms)
        Conversation(
          type: 'room',
          targetId: r.roomId,
          title: r.name,
          ownerAccountId: r.ownerAccountId,
          memberCount: roomMemberCountOf(r.roomId),
        ),
    ];
    // 删好友后历史私聊仍然保留：被删的一方不会收到通知，下一次刷新好友列表后就靠
    // 本地消息把会话补回来，发送时再提示“不是好友”。
    final Set<String> known = out.map((Conversation c) => c.key).toSet();
    final Set<String> keys = <String>{..._messages.keys, ..._states.keys};
    for (final String key in keys) {
      if (!key.startsWith('dm:') || known.contains(key)) {
        continue;
      }
      final int? id = int.tryParse(key.substring(3));
      if (id == null || _blocked.contains(id)) {
        continue;
      }
      out.add(
        Conversation(
          type: 'dm',
          targetId: id,
          title: _dmTitles[key] ?? '#${shortAccountId(id)}',
        ),
      );
    }
    return out.where((Conversation c) => !isHidden(c.key)).toList();
  }

  Conversation? conversationOf(String key) {
    for (final Conversation c in conversations) {
      if (c.key == key) {
        return c;
      }
    }
    return null;
  }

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

  /// 取消进行中的注册人机验证。
  void cancelCaptcha() => _captcha.cancel();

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
  }) async {
    phase = AuthPhase.busy;
    notifyListeners();
    try {
      final LoginResult result = await api.login(
        email: email,
        password: password,
      );
      identityToken = result.token;
      loginToken = result.token;
      loginExpiresAt = result.expiresAt;
      account = result.account;
      await _openSession(result.account.accountId);
      phase = AuthPhase.ready;
      _scheduleLoginRenewal();
      _rememberSession = remember;
      _persistSession();
      _startPolling();
    } catch (e) {
      // 会话可能已经建了一半（token、读通道、推送订阅）：清干净再回登录页。
      logout();
      rethrow;
    } finally {
      notifyListeners();
    }
  }

  /// 用本机记住的登录态恢复会话：登录页的「记住我」卡片点登录时调用。
  ///
  /// 只负责把会话恢复成 `ready`；登舱过渡由登录页播完再交棒（两条入口同一条出口）。
  /// 令牌失效时由 `ApiClient.onUnauthenticated` 统一登出并清掉本机副本；
  /// 网络失败也回登录页，不在界面上留半截会话。
  Future<void> restore() async {
    final StoredSession? saved = _session.load();
    if (saved == null || phase != AuthPhase.loggedOut) {
      return;
    }
    identityToken = saved.token;
    loginToken = saved.token;
    phase = AuthPhase.busy;
    notifyListeners();
    try {
      await _openSession(saved.accountId);
      phase = AuthPhase.ready;
      _scheduleLoginRenewal();
      _rememberSession = true;
      _persistSession();
      _startPolling();
    } catch (_) {
      logout();
    } finally {
      notifyListeners();
    }
  }

  /// 记住当前登录态：归属者 JWT + 最后用的账号 id（切号后是 agent 的 id）。
  void _persistSession() {
    if (!_rememberSession) {
      _session.clear();
      return;
    }
    final String? token = identityToken;
    final Account? me = account;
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

  /// 登录页“记住我”用的本机会话；没有就还是账号密码表单。
  StoredSession? get rememberedSession => _session.load();

  /// 登录后先换账号会话与 Dispatch 凭据，再拉账号、好友、群（`docs/truth/frontend/README.md`）。
  Future<void> _openSession(int accountId) async {
    _readTimer?.cancel();
    _readTimer = null;
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _reconnectAttempt = 0;
    _contacts.cancelWelcomeRetry();
    _pendingReadReports.clear();
    _catchUps.clear();
    _catchUpStuck.clear();
    _stopSync();
    _clearTypingState();
    _states.clear();
    // 上一个账号的草稿、会话标题与黑名单不能带进新账号：缓存会按账号各自恢复。
    _drafts.clear();
    _dmTitles.clear();
    _contacts.clearBlocked();
    _mentioned.clear();
    _navigation.clearPinnedAndHidden();
    // 用归属者 JWT 换目标账号的会话；切进 agent 后仍靠它切回来。
    final AccountSession session = await api.sessionForOwner(
      token: identityToken!,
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
    account = session.account;
    _syncAvatars(<(int, String?)>[
      (session.account.accountId, session.account.avatar),
    ]);
    credential = nextCredential;
    if (session.loginToken != null) {
      loginToken = session.loginToken;
      loginExpiresAt = session.loginExpiresAt;
    }
    _restoreCache(accountId);
    _restoreStickerCache(accountId);
    await refreshAll();
    // 列表只依赖好友/群数据；WS 握手放到后台，别让左侧栏陪着等。
    unawaited(_connectDispatch());
    _scheduleCredentialRenewal();
  }

  /// 重登先把本机缓存的最后一段消息和上次会话铺回去，再让快照与历史覆盖。
  void _restoreCache(int accountId) {
    final JsonMap? data = _cache.load(accountId);
    if (data == null) {
      return;
    }
    final JsonMap? rawTitles = asJsonMap(data['dm_titles']);
    if (rawTitles != null) {
      _dmTitles.clear();
      rawTitles.forEach((String key, Object? value) {
        if (value is String && value.isNotEmpty) {
          _dmTitles[key] = value;
        }
      });
    }
    final JsonMap? rawDrafts = asJsonMap(data['drafts']);
    if (rawDrafts != null) {
      _drafts.clear();
      rawDrafts.forEach((String key, Object? value) {
        if (value is String && value.trim().isNotEmpty) {
          _drafts[key] = value;
        }
      });
    }
    final Object? rawMentioned = data['mentioned'];
    if (rawMentioned is JsonList) {
      _mentioned
        ..clear()
        ..addAll(rawMentioned.whereType<String>());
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
      _messages.clear();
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
          parsed.sort(_compareMessages);
          _messages[key] = parsed;
        }
      });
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
    _messages.forEach((String key, List<ChatMessage> list) {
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
      'drafts': _drafts,
      'dm_titles': _dmTitles,
      'mentioned': _mentioned.toList(growable: false),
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

  /// 登录 JWT 是 `/im` 的认证凭据；到期前换一份并重连。
  void _scheduleCredentialRenewal() {
    _credentialTimer?.cancel();
    final DispatchCredential? current = credential;
    final Account? me = account;
    if (current?.expiresAt == null || me == null) {
      return;
    }
    final Duration lead =
        current!.expiresAt!.difference(DateTime.now().toUtc()) -
        const Duration(minutes: 30);
    final Duration wait = lead.isNegative ? const Duration(minutes: 5) : lead;
    _credentialTimer = Timer(wait, () async {
      if (await _renewDispatchSession()) {
        await _connectDispatch();
      } else {
        _scheduleReconnect();
      }
    });
  }

  /// 重新走 `POST /api/sessions` 换一份 Dispatch 凭据；失败返回 false。
  Future<bool> _renewDispatchSession() async {
    final Account? me = account;
    final String? token = identityToken ?? loginToken;
    if (me == null || token == null) {
      return false;
    }
    try {
      final AccountSession session = await api.sessionForOwner(
        token: token,
        accountId: me.accountId,
      );
      final DispatchCredential? next = session.dispatch;
      if (account?.accountId != me.accountId ||
          next == null ||
          next.credential.isEmpty) {
        return false;
      }
      credential = next;
      if (session.loginToken != null) {
        loginToken = session.loginToken;
        loginExpiresAt = session.loginExpiresAt;
      }
      _scheduleCredentialRenewal();
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _connectDispatch() async {
    final DispatchCredential? current = credential;
    final Account? me = account;
    if (current == null ||
        current.credential.isEmpty ||
        current.gatewayUrl.isEmpty ||
        me == null) {
      return;
    }
    try {
      await dispatch.connect(
        credential: current,
        handlers: DispatchHandlers(
          onReady: _onDispatchReady,
          onMessage: _onDispatchMessage,
          onRead: _onDispatchRead,
          onTyping: _onDispatchTyping,
          onClosed: _onDispatchClosed,
          onProtocolError: (String code) => debugPrint('Dispatch 协议错误：$code'),
        ),
      );
    } catch (error) {
      _onDispatchClosed(error);
    }
  }

  void _onDispatchReady(int heartbeatIntervalMs) {
    if (_disposed) {
      return;
    }
    realtimeUp = true;
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _reconnectAttempt = 0;
    _syncBuffer.clear();
    _startSync();
    notifyListeners();
  }

  void _onDispatchClosed(Object? error) {
    if (_disposed) {
      return;
    }
    realtimeUp = false;
    _stopSync();
    _clearTypingState();
    notifyListeners();
    _scheduleReconnect();
  }

  /// 断线/凭据失效统一退避加抖动；每次重连都换新凭据、重新 READY/SYNC。
  void _scheduleReconnect() {
    if (_disposed || account == null || phase == AuthPhase.loggedOut) {
      return;
    }
    _reconnectTimer?.cancel();
    final int seconds = 1 << (_reconnectAttempt < 5 ? _reconnectAttempt : 5);
    final int capped = seconds > 30 ? 30 : seconds;
    final int jitterMs = DateTime.now().microsecondsSinceEpoch % 500;
    _reconnectAttempt++;
    _reconnectTimer = Timer(
      Duration(seconds: capped, milliseconds: jitterMs),
      () {
        if (_disposed || account == null || phase == AuthPhase.loggedOut) {
          return;
        }
        unawaited(() async {
          if (!await _renewDispatchSession()) {
            _scheduleReconnect();
            return;
          }
          await _connectDispatch();
        }());
      },
    );
  }

  // —— Dispatch 同步 ——

  void _startSync() {
    _syncing = true;
    _syncRetries = 0;
    _syncBaseline
      ..clear()
      ..addAll(_states);
    _syncRetryTimer?.cancel();
    _syncRetryTimer = null;
    _snapshotTimer?.cancel();
    _snapshotTimer = null;
    unawaited(_syncSnapshot());
  }

  void _stopSync() {
    _syncing = false;
    _syncBuffer.clear();
    _syncBaseline.clear();
    _syncRetryTimer?.cancel();
    _syncRetryTimer = null;
    _snapshotTimer?.cancel();
    _snapshotTimer = null;
  }

  /// READY 后先 SYNCING，再拉完整快照；快照与缓冲按版本规则整体替换。
  Future<void> _syncSnapshot() async {
    if (!_syncing || _disposed) {
      return;
    }
    final String? token = loginToken;
    final int me = account?.accountId ?? 0;
    if (token == null || me == 0) {
      return;
    }
    final List<ConversationState> snapshot;
    try {
      snapshot = await api.unreadSnapshot(token);
    } catch (_) {
      _retrySync();
      return;
    }
    if (!_syncing || _disposed || account?.accountId != me) {
      return;
    }
    final Map<String, ConversationState> next = <String, ConversationState>{};
    for (final ConversationState state in snapshot) {
      final ConversationState? baseline = _syncBaseline[state.conversationKey];
      if (baseline != null &&
          (state.latestSeq < baseline.latestSeq ||
              state.readSeq < baseline.readSeq)) {
        // 任一次序后退：整体丢弃这份快照，保留缓冲重新同步。
        _retrySync();
        return;
      }
      next[state.conversationKey] = state;
    }
    _states
      ..clear()
      ..addAll(next);
    if (!await _drainSyncBuffer(me)) {
      return;
    }
    if (!_syncing) {
      return;
    }
    _syncing = false;
    _syncBuffer.clear();
    final String? active = activeConversationKey;
    if (active != null && unreadFor(active) > 0) {
      // 快照给了未读，但离线消息可能还没进本地列表：先按 after_seq 补齐。
      unawaited(_catchUpToLatest(active));
      _scheduleReadReport(active);
    }
    notifyListeners();
    _scheduleCacheSave();
    _scheduleSnapshot();
  }

  void _retrySync() {
    if (!_syncing || _disposed) {
      return;
    }
    _syncRetries++;
    if (_syncRetries > 5) {
      // 快照版本持续回退/补不齐：换一条连接重新 READY/SYNC，不能无限重试。
      unawaited(_restartConnection());
      return;
    }
    _syncRetryTimer?.cancel();
    _syncRetryTimer = Timer(const Duration(seconds: 1), () {
      if (_syncing) {
        unawaited(_syncSnapshot());
      }
    });
  }

  /// Merges buffered events; stale reads drop, gaps repair via `after_seq`.
  Future<bool> _drainSyncBuffer(int me) async {
    while (_syncing && _syncBuffer.isNotEmpty) {
      final _SyncEvent event = _syncBuffer.removeAt(0);
      if (event is _SyncRead) {
        // The snapshot postdates this buffered event and cursors only advance,
        // so a rejected read never applies; retrying only churns reconnects.
        _applyReadState(event.state);
        continue;
      }
      final MessageRecord message = (event as _SyncMessage).message;
      // _Apply.needSync is unreachable here: the loop only runs while syncing.
      if (_applyMessage(message) == _Apply.gap) {
        if (!await _repairGap(message.conversationKey, me)) {
          _syncBuffer.insert(0, event);
          _retrySync();
          return false;
        }
        _syncBuffer.insert(0, event);
      }
    }
    return true;
  }

  /// 从本地 `latest_seq` 往后补缺口；补不动就交给下一次快照。
  Future<bool> _repairGap(String key, int me) async {
    final String? token = loginToken;
    final ConversationState? before = _states[key];
    if (token == null || before == null) {
      return false;
    }
    final List<MessageRecord> page;
    try {
      page = await api.history(
        token: token,
        conversationType: before.conversationType,
        conversationRef: before.conversationRef,
        afterSeq: before.latestSeq,
        limit: 100,
      );
    } catch (_) {
      return false;
    }
    if (account?.accountId != me || !_syncing) {
      return false;
    }
    for (final MessageRecord message in page) {
      if (message.convSeq <= (_states[key]?.latestSeq ?? 0)) {
        _upsertUi(message);
        continue;
      }
      if (_applyMessage(message, fromHistory: true) == _Apply.gap) {
        return false;
      }
    }
    final ConversationState? after = _states[key];
    return after != null && after.latestSeq > before.latestSeq;
  }

  void _onDispatchMessage(MessageRecord message) {
    if (_disposed) {
      return;
    }
    if (message.senderId != (account?.accountId ?? 0)) {
      _clearIncomingTyping(message.conversationKey);
    }
    if (_syncing) {
      _bufferSync(_SyncMessage(message));
      return;
    }
    final _Apply applied = _applyMessage(message);
    if (applied != _Apply.applied) {
      _syncBuffer.add(_SyncMessage(message));
      _startSync();
    }
  }

  void _onDispatchRead(ConversationState state) {
    if (_disposed) {
      return;
    }
    if (_syncing) {
      _bufferSync(_SyncRead(state));
      return;
    }
    if (!_applyReadState(state)) {
      _syncBuffer.add(_SyncRead(state));
      _startSync();
    }
  }

  void _onDispatchTyping(TypingEvent event) {
    if (_disposed || event.senderId == (account?.accountId ?? 0)) {
      return;
    }
    // 服务端只做本节点转发，不校验关系；接收端只认当前好友，挡住伪装的非好友。
    if (_blocked.contains(event.senderId) ||
        !friends.any((Friendship f) => f.peerAccountId == event.senderId)) {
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
    // 服务端默认给 5 秒；显示端固定最多 2 秒，输入停下 2 秒就隐藏。
    final Duration ttl = ttlMs < _typingDisplayTtl.inMilliseconds
        ? Duration(milliseconds: ttlMs)
        : _typingDisplayTtl;
    _incomingTypingUntil[key] = _now().add(ttl);
    _incomingTypingTimers.remove(key)?.cancel();
    _incomingTypingTimers[key] = Timer(ttl, () {
      _incomingTypingUntil.remove(key);
      _incomingTypingTimers.remove(key);
      if (!_disposed) {
        notifyListeners();
      }
    });
    notifyListeners();
  }

  bool _hasMessageAtOrAfter(String key, int senderId, DateTime sentAt) {
    final List<ChatMessage>? list = _messages[key];
    if (list != null) {
      for (int i = list.length - 1; i >= 0; i--) {
        final ChatMessage message = list[i];
        if (message.senderAccountId == senderId &&
            !message.sentAt.isBefore(sentAt)) {
          return true;
        }
      }
    }
    final MessageRecord? latest = _states[key]?.latestMessage;
    return latest != null &&
        latest.senderId == senderId &&
        latest.sentAt != null &&
        !latest.sentAt!.isBefore(sentAt);
  }

  void _clearIncomingTyping(String key) {
    final bool removed = _incomingTypingUntil.remove(key) != null;
    _incomingTypingTimers.remove(key)?.cancel();
    if (removed) {
      notifyListeners();
    }
  }

  void _clearTypingState() {
    for (final Timer timer in _incomingTypingTimers.values) {
      timer.cancel();
    }
    _typingLastSent.clear();
    _incomingTypingUntil.clear();
    _incomingTypingTimers.clear();
  }

  void _bufferSync(_SyncEvent event) {
    if (_syncBuffer.length >= _syncBufferLimit) {
      unawaited(_restartConnection());
      return;
    }
    _syncBuffer.add(event);
  }

  /// 缓冲溢出或版本反复回退：关连接，重连带新缓冲重新同步。
  Future<void> _restartConnection() async {
    if (_disposed) {
      return;
    }
    _stopSync();
    _clearTypingState();
    await dispatch.disconnect();
    realtimeUp = false;
    _reconnectAttempt = 0;
    notifyListeners();
    _scheduleReconnect();
  }

  /// 归并一条实时/补拉消息；返回 `gap` 时调用方先补 `after_seq`，不应用未读增量。
  _Apply _applyMessage(MessageRecord message, {bool fromHistory = false}) {
    final String key = message.conversationKey;
    final int me = account?.accountId ?? 0;
    final bool mine = message.senderId == me;
    final ConversationState? current = _states[key];
    if (current == null) {
      if (!_syncing) {
        // 先认领本地气泡/落在当前会话的 UI 上，再重新同步拿权威状态。
        _upsertUi(message);
        return _Apply.needSync;
      }
      _states[key] = ConversationState(
        conversationId: message.conversationId,
        readSeq: 0,
        latestSeq: message.convSeq,
        unreadCount: mine ? 0 : (fromHistory ? 1 : message.unreadDelta),
        conversationType: message.conversationType,
        conversationRef: message.conversationRef,
        latestMessage: message,
      );
      _upsertUi(message);
      if (!mine) {
        _afterPeerMessage(key, message);
      }
      return _Apply.applied;
    }
    if (message.convSeq <= current.latestSeq) {
      // 重复/回填：只按 message_id upsert UI，不调整未读。
      _upsertUi(message);
      return _Apply.applied;
    }
    if (message.convSeq > current.latestSeq + 1) {
      _upsertUi(message);
      return _Apply.gap;
    }
    final int delta = mine
        ? 0
        : (fromHistory
              ? 1
              : (message.unreadDelta < 0 ? 0 : message.unreadDelta));
    _states[key] = ConversationState(
      conversationId: message.conversationId.isEmpty
          ? current.conversationId
          : message.conversationId,
      readSeq: current.readSeq,
      latestSeq: message.convSeq,
      unreadCount: current.unreadCount + delta,
      conversationType: message.conversationType,
      conversationRef: message.conversationRef,
      latestMessage: message,
    );
    _upsertUi(message);
    if (!mine) {
      _afterPeerMessage(key, message);
    }
    return _Apply.applied;
  }

  bool _applyReadState(ConversationState next) {
    final String key = next.conversationKey;
    final ConversationState? current = _states[key];
    if (current != null &&
        (next.readSeq < current.readSeq ||
            next.latestSeq < current.latestSeq)) {
      return false;
    }
    _states[key] = ConversationState(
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
    );
    notifyListeners();
    _scheduleCacheSave();
    return true;
  }

  /// 消息落 UI：只认 [MessageRecord.messageId] 去重；自己的回声按 `client_message_id` 认领气泡。
  void _upsertUi(MessageRecord message) {
    final String key = message.conversationKey;
    _catchUpStuck.remove(key);
    final bool active = key == activeConversationKey;
    List<ChatMessage>? list = _messages[key];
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
          _scheduleCacheSave();
          notifyListeners();
          return;
        }
      }
    }
    list ??= _messages[key] = <ChatMessage>[];
    list.add(
      ChatMessage(
        localId: 'srv:${message.messageId}',
        conversationKey: key,
        text: message.text,
        sentAt: message.sentAt ?? DateTime.now().toUtc(),
        state: MessageState.sent,
        mine: message.senderId == account?.accountId,
        senderAccountId: message.senderId,
        serverIdText: message.messageId.isEmpty ? null : message.messageId,
        convSeq: message.convSeq,
        clientMessageId: message.clientMessageId,
        replyTo: message.replyTo,
      ),
    );
    list.sort(_compareMessages);
    // 没打开的会话只留最后一屏，别让实时事件把整场会话攒进内存。
    if (!active && list.length > 200) {
      list.removeRange(0, list.length - 200);
    }
    _scheduleCacheSave();
    notifyListeners();
    // 消息刚到、会话正开着且窗口在前台：已读窗口（200ms）可能在历史到达前就过了，
    // 这里补一次；后台窗口不该在此时静默上报已读。
    if (active && windowFocused && unreadFor(key) > 0) {
      _scheduleReadReport(key);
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

  /// 对端消息落地的副作用：正在看就推读游标，否则累计角标、通知、群 @ 提醒。
  void _afterPeerMessage(String key, MessageRecord message) {
    final bool reading = key == activeConversationKey && windowFocused;
    if (reading) {
      if (!_syncing) {
        _scheduleReadReport(key);
      }
      return;
    }
    if (notifyOnMessage) {
      final Conversation? conv = conversationOf(key);
      if (conv != null) {
        unawaited(
          _notifier.show(
            title: conv.title,
            body: stickerIdOf(message.text) == null
                ? message.text
                : moonText(languageCode, '[表情]'),
          ),
        );
      }
    }
    if (message.conversationType == 'room' && _mentionsMe(message.text)) {
      _mentioned.add(key);
      // `_upsertUi` 已经在 `_afterPeerMessage` 之前通知过一轮；这里再通知一次，
      // 否则「有人@我」要等下一次无关的状态变化才画出来。
      notifyListeners();
    }
  }

  /// 周期快照校准「最后事件丢失且没有后续 seq 暴露缺口」；只接受不倒退的状态。
  void _scheduleSnapshot() {
    _snapshotTimer?.cancel();
    if (_disposed || !realtimeUp) {
      return;
    }
    _snapshotTimer = Timer(const Duration(minutes: 1), () {
      if (_disposed || !realtimeUp || _syncing) {
        return;
      }
      unawaited(_refreshSnapshot());
    });
  }

  Future<void> _refreshSnapshot() async {
    final String? token = loginToken;
    if (token == null) {
      return;
    }
    try {
      final List<ConversationState> snapshot = await api.unreadSnapshot(token);
      bool changed = false;
      for (final ConversationState state in snapshot) {
        final ConversationState? local = _states[state.conversationKey];
        if (local == null ||
            (state.latestSeq >= local.latestSeq &&
                state.readSeq >= local.readSeq)) {
          _states[state.conversationKey] = state;
          changed = true;
        }
      }
      if (changed) {
        notifyListeners();
        _scheduleCacheSave();
        // 切账号/启动时 WS 是后台连的，快照可能比「点开会话」更晚到：
        // 那一刻还没有状态可报，已读就漏过去了，这里补一次。
        final String? active = activeConversationKey;
        if (active != null && view == 'messages' && unreadFor(active) > 0) {
          unawaited(_catchUpToLatest(active));
          _scheduleReadReport(active);
        }
      }
    } catch (_) {
      // 下一轮再校准。
    }
    _scheduleSnapshot();
  }

  /// 群消息是否 @ 了我：按自己的显示名做文本匹配（没有结构化 mentions）。
  bool _mentionsMe(String text) {
    final String me = account?.displayName ?? '';
    if (me.isEmpty) {
      return false;
    }
    final String escaped = RegExp.escape(me);
    // 显示名是另一个名字的前缀时（@张三 vs @张三丰）不算被 @。
    return RegExp('@$escaped(?![A-Za-z0-9_\\u4e00-\\u9fff])').hasMatch(text);
  }

  /// 已读上报按会话合并：200 毫秒内的多次触发只写到最大已渲染位置。
  /// 窗口不在前台或会话已切走时不报，避免后台静默清未读并提前耗尽输入提示窗口。
  void _scheduleReadReport(String key) {
    if (!windowFocused ||
        key != activeConversationKey ||
        _states[key] == null) {
      return;
    }
    _pendingReadReports.add(key);
    _readTimer?.cancel();
    _readTimer = Timer(const Duration(milliseconds: 200), () {
      final List<String> keys = _pendingReadReports.toList(growable: false);
      _pendingReadReports.clear();
      for (final String pending in keys) {
        unawaited(_reportRead(pending));
      }
    });
  }

  /// 只上报已经渲染在列表里的最高位置；失败静默，等下次打开/回到前台再试。
  Future<void> _reportRead(String key) async {
    if (!windowFocused || key != activeConversationKey) {
      return;
    }
    final ConversationState? state = _states[key];
    final String? token = loginToken;
    final int me = account?.accountId ?? 0;
    if (state == null || token == null || me == 0) {
      return;
    }
    ChatMessage? target;
    for (final ChatMessage message in _messages[key] ?? const <ChatMessage>[]) {
      final int? seq = message.convSeq;
      if (seq == null || message.serverIdText == null || seq <= state.readSeq) {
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
      final ConversationState next = await api.markRead(
        token: token,
        conversationType: state.conversationType,
        conversationRef: state.conversationRef,
        readSeq: target.convSeq!,
        readMessageId: target.serverIdText!,
      );
      if (_disposed || account?.accountId != me || loginToken != token) {
        return;
      }
      _applyReadState(next);
    } catch (_) {
      // 已读不是聊天主路径；失败保留角标，下次再报。
    }
  }

  /// End of the contiguous `conv_seq` run in the loaded list, which writers
  /// keep ascending by `convSeq`; gap upserts must not count as caught up.
  int _localRunEndSeq(String key) {
    final List<int> seqs = <int>[
      for (final ChatMessage message in _messages[key] ?? const <ChatMessage>[])
        if (message.convSeq != null) message.convSeq!,
    ];
    int i = 1;
    while (i < seqs.length && seqs[i] <= seqs[i - 1] + 1) {
      i += 1;
    }
    return seqs.isEmpty ? 0 : seqs[i - 1];
  }

  /// 同一会话只补一次；并发调用共享同一个 Future。
  Future<bool> _catchUpToLatest(String key) {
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

  /// 从本地尾部用 `after_seq` 补到 `latest_seq`（本地为空时取最新一页）。
  /// 返回是否处理了缺口；本地已是最新时一次请求都不发。
  Future<bool> _runCatchUp(String key) async {
    final ConversationState? state = _states[key];
    final String? token = loginToken;
    final int me = account?.accountId ?? 0;
    if (state == null || token == null || _disposed) {
      return false;
    }
    final int runEnd = _localRunEndSeq(key);
    final bool empty = runEnd == 0;
    if (empty ? state.latestSeq <= 0 : runEnd >= state.latestSeq) {
      return false;
    }
    if (_catchUpStuck[key] == (state.latestSeq, runEnd)) {
      return false;
    }
    _catchUpStuck.remove(key);
    try {
      if (empty) {
        // 本地完全没有消息：直接拿最新一页，别从最老开始翻。
        final List<MessageRecord> page = await api.history(
          token: token,
          conversationType: state.conversationType,
          conversationRef: state.conversationRef,
          limit: 100,
        );
        if (_disposed || account?.accountId != me || loginToken != token) {
          return false;
        }
        for (final MessageRecord message in page) {
          _upsertUi(message);
        }
        return true;
      }
      int cursor = runEnd;
      for (int pageIndex = 0; pageIndex < _catchUpPageLimit; pageIndex++) {
        final int target = _states[key]?.latestSeq ?? state.latestSeq;
        if (cursor >= target) {
          break;
        }
        final List<MessageRecord> page = await api.history(
          token: token,
          conversationType: state.conversationType,
          conversationRef: state.conversationRef,
          afterSeq: cursor,
          limit: 100,
        );
        if (_disposed || account?.accountId != me || loginToken != token) {
          return false;
        }
        for (final MessageRecord message in page) {
          _upsertUi(message);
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
      // 补拉失败不改变未读；下次打开或快照再试。
      return false;
    }
  }

  /// 打开会话时往回翻一页：游标取已加载消息的最小 `conv_seq`。
  /// 反复调用就是持续往前翻，翻到空页或没有新消息就认为到底了。
  /// [open] 为 true 时先把本地尾部之后的缺口补到最新；补到了就不再翻旧页。
  Future<void> loadHistory(Conversation conv, {bool open = false}) async {
    final String? token = loginToken;
    if (token == null ||
        _disposed ||
        _historyLoading.contains(conv.key) ||
        (!open && _historyDone.contains(conv.key)) ||
        _historyFailed.contains(conv.key)) {
      return;
    }
    _historyLoading.add(conv.key);
    try {
      if (open && await _catchUpToLatest(conv.key)) {
        return;
      }
      if (_historyDone.contains(conv.key)) {
        return;
      }
      final List<ChatMessage> existing =
          _messages[conv.key] ?? const <ChatMessage>[];
      int? before;
      for (final ChatMessage message in existing) {
        final int? seq = message.convSeq;
        if (seq != null && (before == null || seq < before)) {
          before = seq;
        }
      }
      final List<MessageRecord> page = await api.history(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
        beforeSeq: before,
      );
      final int beforeCount = existing.length;
      for (final MessageRecord message in page) {
        _upsertUi(message);
      }
      if (page.isEmpty || (_messages[conv.key]?.length ?? 0) == beforeCount) {
        _historyDone.add(conv.key);
      }
    } catch (_) {
      // 失败就停手，别在滚动里反复打；重新打开会话会清掉这个标记。
      _historyFailed.add(conv.key);
    } finally {
      _historyLoading.remove(conv.key);
      if (conv.key == activeConversationKey && unreadFor(conv.key) > 0) {
        _scheduleReadReport(conv.key);
      }
      notifyListeners();
    }
  }

  bool isHistoryLoading(String key) => _historyLoading.contains(key);
  bool isHistoryDone(String key) => _historyDone.contains(key);

  /// 清凭据回登录页。
  void logout() {
    flushCache();
    _renewTimer?.cancel();
    _credentialTimer?.cancel();
    _readTimer?.cancel();
    _reconnectTimer?.cancel();
    _reconnectTimer = null;
    _reconnectAttempt = 0;
    _contacts.reset();
    _rooms.reset();
    _mentioned.clear();
    _pendingReadReports.clear();
    _catchUps.clear();
    _catchUpStuck.clear();
    _stopSync();
    _clearTypingState();
    _stopPolling();
    _session.clear();
    unawaited(dispatch.disconnect());
    realtimeUp = false;
    identityToken = null;
    loginToken = null;
    loginExpiresAt = null;
    account = null;
    credential = null;
    accounts = const <Account>[];
    _stickers.reset(clearStore: true);
    // 退登/401 保留本地图片磁盘缓存（仅含哈希文件名与图片字节、不含 token，供重登复用）；
    // 用户可在设置页「图片缓存 -> 清理」手动清空，注销账号也会一并清空。
    _messages.clear();
    _profile.clearProfiles();
    _historyDone.clear();
    _historyLoading.clear();
    _historyFailed.clear();
    _resetNavigation();
    phase = AuthPhase.loggedOut;
    notifyListeners();
  }

  /// 注销真人账号：密码确认成功后清掉本机会话、消息缓存与该账号头像，再统一回登录页。
  /// 服务端消息历史保留；本机不留下已注销账号的缓存。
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
    // logout 会先把当前缓存落一次盘，所以清缓存必须放在它之后。
    logout();
    _cache.clear(current.accountId);
    _syncAvatars(<(int, String?)>[(current.accountId, null)]);
    // 注销是明确的一次性动作，等图片缓存真正删完再返回，避免刚提示成功就被关进程留下残留。
    await MediaImageStore.clearAll();
  }

  /// 当前本地图片磁盘缓存占用字节数（设置页展示用）。
  Future<int> imageCacheBytes() => MediaImageStore.totalBytes();

  /// 清空本地图片磁盘缓存与解码内存缓存（设置页「清理缓存」入口）。
  Future<void> clearImageCache() => MediaImageStore.clearAll();

  void _scheduleLoginRenewal() {
    _renewTimer?.cancel();
    final DateTime? expires = loginExpiresAt;
    if (expires == null) {
      return;
    }
    final Duration lead =
        expires.difference(DateTime.now().toUtc()) - const Duration(hours: 1);
    final Duration wait = lead.isNegative ? const Duration(minutes: 5) : lead;
    _renewTimer = Timer(wait, () async {
      final String? token = identityToken;
      if (token == null) {
        return;
      }
      try {
        final LoginResult r = await api.refresh(token);
        identityToken = r.token;
        // 当前账号就是归属者时，数据调用也跟着换成新 token；切在 agent 上时别覆盖它的 JWT。
        if (loginToken == token) {
          loginToken = r.token;
        }
        loginExpiresAt = r.expiresAt;
        _persistSession();
        _scheduleLoginRenewal();
      } catch (_) {
        logout();
      }
    });
  }

  // —— 账号 ——

  bool _isSessionStale(String? token, int? meId) =>
      _disposed || loginToken != token || account?.accountId != meId;

  Future<void> refreshAll() async {
    final String token = loginToken!;
    final String ownerToken = identityToken ?? token;
    final int? meId = account?.accountId;
    final List<Object> results = await Future.wait(<Future<Object>>[
      // Query by owner JWT so switching into an agent can still switch back.
      api.mine(ownerToken),
      api.friendships(token: token, status: 'accepted'),
      api.friendships(token: token, status: 'pending'),
      api.rooms(token),
    ]);
    if (_isSessionStale(token, meId)) {
      return;
    }
    accounts = results[0] as List<Account>;
    final List<Friendship> nextFriends = results[1] as List<Friendship>;
    final List<Friendship> nextPending = (results[2] as List<Friendship>)
        .where((Friendship f) => f.incoming)
        .toList();
    final List<Room> nextRooms = results[3] as List<Room>;
    _contacts.applyRelations(friends: nextFriends, pending: nextPending);
    _rooms.replaceRooms(nextRooms);
    _syncAvatars(<(int, String?)>[
      ...accounts.map((Account a) => (a.accountId, a.avatar)),
      ...nextFriends.map((Friendship f) => (f.peerAccountId, f.avatar)),
    ]);
    for (final Friendship f in nextFriends) {
      _dmTitles['dm:${f.peerAccountId}'] = f.displayName;
    }
    _dropStaleActive();
    await _contacts.fetchAndApplyBlocklist(token, meId);
    if (_isSessionStale(token, meId)) {
      return;
    }
    notifyListeners();
  }

  void _dropStaleActive() {
    final String? key = activeConversationKey;
    if (key != null && conversationOf(key) == null) {
      activeConversationKey = null;
    }
  }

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
      if (_disposed || loginToken != token || account?.accountId != meId) {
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
      _dropStaleActive();
      notifyListeners();
    } catch (_) {
      // Retry on the next poll cycle; 401 is handled by ApiClient.onUnauthenticated.
    }
  }

  /// 切到自己名下的另一个账号：与新登录同一条签发路径。
  /// 用独立的 [switching] 而不是 `phase`，否则外壳会被拆掉、整屏跳回登录页。
  Future<void> switchAccount(int accountId) async {
    switching = true;
    notifyListeners();
    try {
      _renewTimer?.cancel();
      _credentialTimer?.cancel();
      flushCache();
      _rooms.clearDetailsAndMembers();
      _messages.clear();
      _profile.clearProfiles();
      _historyDone.clear();
      _historyLoading.clear();
      _historyFailed.clear();
      _stickers.reset();
      _resetNavigation();
      await _openSession(accountId);
      _scheduleLoginRenewal();
      phase = AuthPhase.ready;
      _persistSession();
    } catch (e) {
      // 换号失败就把会话收回登录页，别把界面留在切换中。
      logout();
      rethrow;
    } finally {
      switching = false;
      notifyListeners();
    }
  }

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
        if (_isSessionStale(token, meId) ||
            attempt >= uploadRetryDelays.length ||
            !_retryableUpload(e)) {
          rethrow;
        }
        await Future<void>.delayed(uploadRetryDelays[attempt]);
        if (_isSessionStale(token, meId)) {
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
  void _restoreStickerCache(int accountId) => _stickers.restoreCache(accountId);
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
    // 密钥只在创建响应里出现一次；列表刷新失败不能把这次响应一起吞掉，否则密钥永久丢失。
    try {
      accounts = await api.mine(identityToken ?? loginToken!);
      // 新 agent 的默认头像由服务端在创建时分配，跟着 `mine` 回显进本机缓存。
      _syncAvatars(accounts.map((Account a) => (a.accountId, a.avatar)));
    } catch (_) {
      // 账号列表下次 refreshAll 会补回来；这里保住 created 才是第一优先级。
    }
    // 后端在建 agent 的同一事务里把归属者与 agent 设成 accepted 好友：立刻重拉关系，
    // 不等 15 秒轮询，创建完就能在好友列表里看到它。
    await refreshRelations();
    notifyListeners();
    return created;
  }

  /// 归属者删除名下 agent：先本地移除再重拉关系，刷新失败不回滚删除结果。
  /// 服务端硬删账号与关联数据，消息历史保留。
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
    _drafts.remove('dm:$accountId');
    if (activeConversationKey == 'dm:$accountId') {
      activeConversationKey = null;
    }
    accounts = accounts.where((Account a) => a.accountId != accountId).toList();
    _contacts.removePeer(accountId);
    _dmTitles.remove('dm:$accountId');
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
    if (_isSessionStale(token, meId)) {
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
      if (_isSessionStale(token, meId)) {
        return;
      }
      // Retry once after friendship projection settles.
      _contacts.scheduleWelcomeRetry(() {
        if (_isSessionStale(token, meId)) {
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
    _drafts.remove('dm:$peerAccountId');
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
    _drafts.remove('dm:$peerAccountId');
    hideConversation('dm:$peerAccountId');
    await refreshAll();
  }

  /// 删除好友并拉黑：双方均不能再发起好友申请或私聊。
  Future<void> deleteFriendAndBlock(int peerAccountId) async {
    if (!await _contacts.deleteFriendAndBlock(peerAccountId)) {
      return;
    }
    _drafts.remove('dm:$peerAccountId');
    _profile.removeProfile(peerAccountId);
    if (activeConversationKey == 'dm:$peerAccountId') {
      activeConversationKey = null;
    }
    await refreshAll();
  }

  Future<Room> createRoom(String name, {String? description}) async {
    final String? token = loginToken;
    final int? meId = account?.accountId;
    final Room room = await _rooms.createRoom(name, description: description);
    if (_isSessionStale(token, meId)) {
      return room;
    }
    await refreshAll();
    return room;
  }

  Future<RoomSearchResult> searchRoom(int groupNo) =>
      _rooms.searchRoom(groupNo);

  Future<void> joinRoom(int roomId) async {
    if (await _rooms.joinRoom(roomId)) {
      await refreshAll();
    }
  }

  Future<void> addMember(int roomId, int accountId) async {
    await _rooms.addMember(roomId, accountId);
  }

  Future<void> leaveRoom(int roomId) async {
    if (!await _rooms.leaveRoom(roomId)) {
      return;
    }
    if (activeConversationKey == 'room:$roomId') {
      activeConversationKey = null;
    }
    _states.remove('room:$roomId');
    _catchUpStuck.remove('room:$roomId');
    await refreshAll();
  }

  Future<void> removeMember(int roomId, int accountId) async {
    await _rooms.removeMember(roomId, accountId);
  }

  Future<Paged<RoomMember>> loadMembers(int roomId, {bool force = false}) =>
      _rooms.loadMembers(roomId, force: force);

  // —— 发言 ——

  /// 输入框获得焦点或内容变化时调用。私聊立刻发一帧；对端显示最多 2 秒，
  /// 2 秒内没有新帧自动消失。`opened` 表示刚打开输入框，草稿为空也发。
  void noteTyping(Conversation conv, {bool opened = false}) {
    if (conv.isRoom) {
      return;
    }
    final String key = conv.key;
    if (!opened && draftFor(key).trim().isEmpty) {
      return;
    }
    if (_blocked.contains(conv.targetId) ||
        !friends.any((Friendship f) => f.peerAccountId == conv.targetId)) {
      return;
    }
    final DateTime now = _now();
    final DateTime? last = _typingLastSent[key];
    if (last != null && now.difference(last) < _typingSendInterval) {
      return;
    }
    _typingLastSent[key] = now;
    dispatch.sendTyping('${conv.targetId}');
  }

  /// 本地先插「发送中」，REST 返回已提交消息后落定；失败保留正文可重试。
  Future<void> sendMessage(
    Conversation conv,
    String text, {
    ChatMessage? replyTo,
  }) async {
    final String body = text.trim();
    if (body.isEmpty) {
      return;
    }
    // 发出去后对端会立刻清掉输入提示；下一条消息重新输入时不用再等节流。
    _typingLastSent.remove(conv.key);
    _drafts.remove(conv.key);
    final int stamp = DateTime.now().microsecondsSinceEpoch;
    // 只引用已落定到服务端的消息；本地「发送中」还没有 message_id。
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
      senderAccountId: account?.accountId ?? 0,
      clientMessageId: '$stamp-${conv.key}',
      replyTo: reply,
    );
    _append(local);
    await _writeMessage(conv, local);
  }

  Future<void> retryMessage(Conversation conv, ChatMessage message) async {
    message.state = MessageState.sending;
    notifyListeners();
    await _writeMessage(conv, message);
  }

  /// 发消息走 Biz REST；重试复用同一个 `client_message_id`，服务端按它防重。
  Future<void> _writeMessage(Conversation conv, ChatMessage message) async {
    final String? token = loginToken;
    try {
      if (token == null) {
        throw ApiException(code: 'unauthenticated', message: 'signed out');
      }
      final String clientMessageId = message.clientMessageId ??=
          '${DateTime.now().microsecondsSinceEpoch}-${conv.key}';
      final MessageRecord sent = await api.sendMessage(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
        text: message.text,
        clientMessageId: clientMessageId,
        replyToMessageId: message.replyTo?.messageId,
      );
      _upsertUi(sent);
      message
        ..state = MessageState.sent
        ..serverIdText ??= sent.messageId
        ..convSeq ??= sent.convSeq
        ..sentAt = sent.sentAt ?? message.sentAt
        ..replyTo = sent.replyTo ?? message.replyTo;
      _bumpAfterOwnSend(conv.key, sent);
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
      notifyListeners();
      _scheduleCacheSave();
    }
  }

  /// 重试撞上「已提交」：从最新一页里按 `client_message_id` 认回那条消息。
  Future<bool> _claimSentConflict(
    Conversation conv,
    ChatMessage message,
  ) async {
    final String? token = loginToken;
    if (token == null) {
      return false;
    }
    try {
      final List<MessageRecord> page = await api.history(
        token: token,
        conversationType: conv.type,
        conversationRef: '${conv.targetId}',
      );
      for (final MessageRecord sent in page) {
        if (sent.clientMessageId != message.clientMessageId) {
          continue;
        }
        _upsertUi(sent);
        message
          ..state = MessageState.sent
          ..serverIdText ??= sent.messageId
          ..convSeq ??= sent.convSeq
          ..sentAt = sent.sentAt ?? message.sentAt
          ..replyTo = sent.replyTo ?? message.replyTo;
        _bumpAfterOwnSend(conv.key, sent);
        notifyListeners();
        _scheduleCacheSave();
        return true;
      }
    } catch (_) {
      // 认不回来就留成失败，让用户手动重试。
    }
    return false;
  }

  /// 自己发的消息也推进本地 `latest_seq`，断线时也能判断后续事件有没有缺口。
  void _bumpAfterOwnSend(String key, MessageRecord sent) {
    final ConversationState? current = _states[key];
    if (current == null || sent.convSeq <= current.latestSeq) {
      return;
    }
    _states[key] = ConversationState(
      conversationId: sent.conversationId.isEmpty
          ? current.conversationId
          : sent.conversationId,
      readSeq: current.readSeq,
      latestSeq: sent.convSeq,
      unreadCount: current.unreadCount,
      conversationType: current.conversationType,
      conversationRef: current.conversationRef,
      latestMessage: sent,
    );
  }

  void _append(ChatMessage message) {
    final List<ChatMessage> list = _messages.putIfAbsent(
      message.conversationKey,
      () => <ChatMessage>[],
    );
    list.add(message);
    notifyListeners();
    _scheduleCacheSave();
  }

  @override
  void dispose() {
    if (_disposed) {
      return;
    }
    _disposed = true;
    _renewTimer?.cancel();
    _credentialTimer?.cancel();
    _readTimer?.cancel();
    _reconnectTimer?.cancel();
    _stopSync();
    _clearTypingState();
    _stopPolling();
    _timers.dispose();
    _captcha.cancel();
    flushCache();
    unawaited(_stickers.close());
    unawaited(_profile.close());
    unawaited(_navigation.close());
    unawaited(_contacts.close());
    unawaited(_rooms.close());
    // 先摘掉回调再关连接：晚到的 401 或推送不能对已 dispose 的 notifier 调 notifyListeners。
    api.onUnauthenticated = null;
    unawaited(dispatch.disconnect());
    api.close();
    super.dispose();
  }
}
