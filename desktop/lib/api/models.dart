/// 与 `docs/truth/backend/README.md` 一一对应的传输模型。
/// 字段名保持契约里的 snake_case，转换只在这一层做，UI 不碰 Map。
library;

import 'json.dart';

/// 契约里的整数可能是 Jackson 的 `long` 或 `double`（如 `1.0`），两种都接受；
/// 解析不出来就让异常冒出去，由 `ApiClient` 统一转成 `upstream_unavailable`。
int _int(Object? v) => v is num ? v.toInt() : int.parse(v.toString());
int? _intOrNull(Object? v) => v == null ? null : _int(v);

/// 序号在 Web 边界是十进制字符串；`conv_seq` 远小于 2^53，按 int 参与比较即可。
int _seq(Object? v) => v is num ? v.toInt() : int.parse(v.toString());
String _str(Object? v) => v as String? ?? '';
String? _strOrNull(Object? v) => v as String?;
bool _bool(Object? v) => v == true;
DateTime? _date(Object? v) =>
    v == null ? null : DateTime.parse(v as String).toUtc();

/// 生日是日历日，不是时刻：只取年月日。
/// 契约是 `YYYY-MM-DD`；带偏移的完整时间戳先截日期段，避免按 UTC 取「日」差一天。
DateTime? _dateOnly(Object? v) {
  if (v is! String) {
    return null;
  }
  final String raw = v.length > 10 ? v.substring(0, 10) : v;
  final DateTime? parsed = DateTime.tryParse(raw);
  return parsed == null
      ? null
      : DateTime(parsed.year, parsed.month, parsed.day);
}

/// 阿里云验证码 2.0 客户端公开配置（绝不包含 ekey 或 AK/SK）。
class CaptchaConfig {
  const CaptchaConfig({
    required this.prefix,
    required this.sceneId,
    required this.region,
  });

  factory CaptchaConfig.fromJson(JsonMap j) => CaptchaConfig(
    prefix: _str(j['prefix']),
    sceneId: _str(j['scene_id']),
    region: _str(j['region']).isEmpty ? 'cn' : _str(j['region']),
  );

  final String prefix;
  final String sceneId;
  final String region;
}

/// 发送注册邮箱验证码响应：有效期与重发冷却秒数。
class EmailCodeResult {
  const EmailCodeResult({
    required this.ttlSeconds,
    required this.cooldownSeconds,
  });

  factory EmailCodeResult.fromJson(JsonMap j) => EmailCodeResult(
    ttlSeconds: _int(j['ttl_seconds']),
    cooldownSeconds: _int(j['cooldown_seconds']),
  );

  final int ttlSeconds;
  final int cooldownSeconds;
}

/// #1 注册的响应：没有 token。
class RegisteredAccount {
  const RegisteredAccount({
    required this.accountId,
    required this.displayName,
    required this.type,
  });

  factory RegisteredAccount.fromJson(JsonMap j) => RegisteredAccount(
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    type: _str(j['type']),
  );

  final int accountId;
  final String displayName;
  final String type;
}

class Account {
  const Account({
    required this.accountId,
    required this.type,
    required this.displayName,
    this.avatar,
    this.gender,
    this.birthday,
  });

  factory Account.fromJson(JsonMap j) => Account(
    accountId: _int(j['account_id']),
    type: _str(j['type']),
    displayName: _str(j['display_name']),
    avatar: _strOrNull(j['avatar']),
    gender: _strOrNull(j['gender']),
    birthday: _dateOnly(j['birthday']),
  );

  final int accountId;
  final String type;
  final String displayName;

  /// 平台默认头像 key；null 表示客户端按 id 生成首字头像（服务端头像列见 issue #10）。
  final String? avatar;

  /// `male` / `female` / `other` / `private`；后端未上线时为空。
  final String? gender;

  /// 只到日；星座由客户端按它推导，不落库。
  final DateTime? birthday;

  bool get isAgent => type == 'agent';
}

/// #6 / #24 本人完整资料：`GET /api/accounts/me` 与 `PUT /api/accounts/me` 同形。
class MyProfile {
  const MyProfile({
    required this.accountId,
    required this.displayName,
    required this.gender,
    required this.birthday,
    this.avatar,
  });

  factory MyProfile.fromJson(JsonMap j) => MyProfile(
    accountId: j.containsKey('account_id') ? _int(j['account_id']) : 0,
    displayName: j['display_name'] is String ? j['display_name'] as String : '',
    gender: j['gender'] is String ? j['gender'] as String : null,
    birthday: _dateOnly(j['birthday']),
    avatar: j['avatar'] is String ? j['avatar'] as String : null,
  );

  final int accountId;
  final String displayName;
  final String? gender;
  final DateTime? birthday;
  final String? avatar;
}

/// #2 登录 / #20 续期：登录 JWT 与它归属的账号。
class LoginResult {
  const LoginResult({
    required this.token,
    required this.expiresAt,
    required this.account,
  });

  factory LoginResult.fromJson(JsonMap j) => LoginResult(
    token: _str(j['token']),
    expiresAt: _date(j['expires_at']),
    account: Account.fromJson(j['account'] as JsonMap),
  );

  final String token;
  final DateTime? expiresAt;
  final Account account;
}

/// #3 换实时通道凭据的响应。`login_token` 只在「归属者切账号」形态出现。
class AccountSession {
  const AccountSession({
    required this.account,
    required this.loginToken,
    required this.loginExpiresAt,
    required this.dispatch,
  });

  factory AccountSession.fromJson(JsonMap j) {
    final JsonMap? dispatch = j['dispatch'] as JsonMap?;
    return AccountSession(
      account: Account.fromJson(j),
      loginToken: _strOrNull(j['login_token']),
      loginExpiresAt: _date(j['login_expires_at']),
      dispatch: dispatch == null
          ? null
          : DispatchCredential(
              gatewayUrl: _str(dispatch['gateway_url']),
              credential: _str(dispatch['credential']),
              expiresAt: _date(j['expires_at']),
            ),
    );
  }

  final Account account;
  final String? loginToken;
  final DateTime? loginExpiresAt;
  final DispatchCredential? dispatch;
}

/// Dispatch `/im` 的首帧认证材料；`credential` 同时是业务 REST 的登录 JWT。
class DispatchCredential {
  const DispatchCredential({
    required this.gatewayUrl,
    required this.credential,
    required this.expiresAt,
  });

  final String gatewayUrl;
  final String credential;
  final DateTime? expiresAt;
}

/// 一条消息引用的被回复消息摘要：接收端不用再查一次原文。
class MessageReply {
  const MessageReply({
    required this.messageId,
    required this.senderId,
    required this.text,
  });

  factory MessageReply.fromJson(JsonMap j) => MessageReply(
    messageId: _str(j['message_id']),
    senderId: _int(j['sender_id']),
    text: _str(j['text']),
  );

  JsonMap toJson() => <String, Object?>{
    'message_id': messageId,
    'sender_id': senderId,
    'text': text,
  };

  final String messageId;
  final int senderId;
  final String text;
}

/// 一条服务端消息：`conv_seq` 是会话内严格顺序，`message_id` 才是消息身份。
class MessageRecord {
  const MessageRecord({
    required this.messageId,
    required this.conversationId,
    required this.convSeq,
    required this.senderId,
    required this.text,
    required this.sentAt,
    required this.conversationType,
    required this.conversationRef,
    this.clientMessageId,
    this.replyTo,
    this.unreadDelta = 0,
  });

  factory MessageRecord.fromJson(JsonMap j) {
    final JsonMap? rawReply = asJsonMap(j['reply_to']);
    return MessageRecord(
      messageId: _str(j['message_id']),
      conversationId: _str(j['conversation_id']),
      convSeq: _seq(j['conv_seq']),
      senderId: _int(j['sender_id']),
      text: _str(j['text']),
      sentAt: _date(j['sent_at']),
      conversationType: _str(j['conversation_type']),
      conversationRef: _str(j['conversation_ref']),
      clientMessageId: _strOrNull(j['client_message_id']),
      replyTo: rawReply == null ? null : MessageReply.fromJson(rawReply),
      unreadDelta: _intOrNull(j['unread_delta']) ?? 0,
    );
  }

  final String messageId;
  final String conversationId;
  final int convSeq;
  final int senderId;
  final String text;
  final DateTime? sentAt;
  final String conversationType;
  final String conversationRef;
  final String? clientMessageId;

  /// 被引用消息的短摘要；普通消息为 null。
  final MessageReply? replyTo;

  /// 只出现在 WS `MessageCreated`：发送者回声为 0，接收人通常为 1。
  final int unreadDelta;

  String get conversationKey => '$conversationType:$conversationRef';
}

/// 完整会话状态：未读快照、已读响应与 `conversation.read` 事件共用这一形状。
class ConversationState {
  const ConversationState({
    required this.conversationId,
    required this.readSeq,
    required this.latestSeq,
    required this.unreadCount,
    required this.conversationType,
    required this.conversationRef,
    this.latestMessage,
  });

  factory ConversationState.fromJson(JsonMap j) {
    final JsonMap? rawLatest = asJsonMap(j['latest_message']);
    return ConversationState(
      conversationId: _str(j['conversation_id']),
      readSeq: _seq(j['read_seq']),
      latestSeq: _seq(j['latest_seq']),
      unreadCount: _intOrNull(j['unread_count']) ?? 0,
      conversationType: _str(j['conversation_type']),
      conversationRef: _str(j['conversation_ref']),
      latestMessage: rawLatest == null
          ? null
          : MessageRecord.fromJson(rawLatest),
    );
  }

  final String conversationId;
  final int readSeq;
  final int latestSeq;
  final int unreadCount;
  final String conversationType;
  final String conversationRef;
  final MessageRecord? latestMessage;

  String get conversationKey => '$conversationType:$conversationRef';
}

/// WS 瞬时事件：只用于私聊的“对方正在输入”，不进入消息、未读或快照。
class TypingEvent {
  const TypingEvent({
    required this.senderId,
    required this.sentAt,
    required this.expiresInMs,
  });

  final int senderId;
  final DateTime? sentAt;
  final int expiresInMs;

  String get conversationKey => 'dm:$senderId';
}

/// #5 建 agent：明文密钥只在这个响应里出现一次。
class CreatedAgent {
  const CreatedAgent({
    required this.accountId,
    required this.displayName,
    required this.accountKey,
  });

  factory CreatedAgent.fromJson(JsonMap j) => CreatedAgent(
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    accountKey: _str(j['account_key']),
  );

  final int accountId;
  final String displayName;
  final String accountKey;
}

/// #7 资料页：只有三项，没有 type、邮箱、归属者。
class Profile {
  const Profile({
    required this.accountId,
    required this.displayName,
    required this.isFriend,
    this.avatar,
  });

  factory Profile.fromJson(JsonMap j) => Profile(
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    isFriend: _bool(j['is_friend']),
    avatar: _strOrNull(j['avatar']),
  );

  final int accountId;
  final String displayName;
  final bool isFriend;
  final String? avatar;
}

class Friendship {
  const Friendship({
    required this.peerAccountId,
    required this.displayName,
    required this.status,
    required this.incoming,
    required this.requestedAt,
    this.avatar,
    this.online = false,
  });

  factory Friendship.fromJson(JsonMap j) => Friendship(
    peerAccountId: _int(j['peer_account_id']),
    displayName: _str(j['display_name']),
    status: _str(j['status']),
    incoming: _bool(j['incoming']),
    requestedAt: _date(j['requested_at']),
    avatar: _strOrNull(j['avatar']),
    online: _bool(j['online']),
  );

  final int peerAccountId;
  final String displayName;
  final String status;
  final bool incoming;
  final DateTime? requestedAt;
  final String? avatar;
  final bool online;
}

class Room {
  const Room({
    required this.roomId,
    required this.name,
    required this.ownerAccountId,
    required this.joinedAt,
    this.myRole,
    this.pendingJoinRequests = 0,
  });

  factory Room.fromJson(JsonMap j) => Room(
    roomId: _int(j['room_id']),
    name: _str(j['name']),
    ownerAccountId: _int(j['owner_account_id']),
    joinedAt: _date(j['joined_at'] ?? j['created_at']),
    myRole: RoomRole.parse(j['my_role']),
    pendingJoinRequests: _intOrNull(j['pending_join_request_count']) ?? 0,
  );

  Room copyWith({RoomRole? myRole, int? pendingJoinRequests}) => Room(
    roomId: roomId,
    name: name,
    ownerAccountId: ownerAccountId,
    joinedAt: joinedAt,
    myRole: myRole ?? this.myRole,
    pendingJoinRequests: pendingJoinRequests ?? this.pendingJoinRequests,
  );

  final int roomId;
  final String name;
  final int ownerAccountId;
  final DateTime? joinedAt;
  final RoomRole? myRole;
  final int pendingJoinRequests;
}

/// `null` on the wire means the server predates room roles; the UI then keeps the legacy layout.
enum RoomRole {
  owner,
  admin,
  member;

  static RoomRole? parse(Object? value) => switch (value) {
    'owner' => owner,
    'admin' => admin,
    'member' => member,
    _ => null,
  };

  bool get canReview => this != member;
}

class RoomDetail {
  const RoomDetail({
    required this.name,
    required this.ownerAccountId,
    required this.memberCount,
    required this.memberLimit,
    required this.createdAt,
    this.description,
    this.myRole,
    this.pendingJoinRequests = 0,
  });

  factory RoomDetail.fromJson(JsonMap j) => RoomDetail(
    name: _str(j['name']),
    ownerAccountId: _int(j['owner_account_id']),
    memberCount: _intOrNull(j['member_count']) ?? 0,
    memberLimit: _intOrNull(j['member_limit']) ?? 0,
    createdAt: _date(j['created_at']),
    description: _strOrNull(j['description']),
    myRole: RoomRole.parse(j['my_role']),
    pendingJoinRequests: _intOrNull(j['pending_join_request_count']) ?? 0,
  );

  final String name;
  final int ownerAccountId;
  final int memberCount;

  /// 后端下发的群有效成员上限（含群主）；前端不写死数字，0 表示旧响应没带。
  final int memberLimit;
  final DateTime? createdAt;

  /// 群简介：建群时可填，空就是没写（issue #38）。
  final String? description;
  final RoomRole? myRole;
  final int pendingJoinRequests;
}

class RoomMember {
  const RoomMember({
    required this.accountId,
    required this.displayName,
    required this.isFriend,
    required this.joinedAt,
    this.avatar,
    this.role,
    this.type,
  });

  factory RoomMember.fromJson(JsonMap j) => RoomMember(
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    isFriend: _bool(j['is_friend']),
    joinedAt: _date(j['joined_at']),
    avatar: _strOrNull(j['avatar']),
    role: RoomRole.parse(j['role']),
    type: _strOrNull(j['type']),
  );

  final int accountId;
  final String displayName;
  final bool isFriend;
  final DateTime? joinedAt;
  final String? avatar;
  final RoomRole? role;
  final String? type;

  bool get isHuman => type == 'human';
}

class RoomJoinRequest {
  const RoomJoinRequest({
    required this.requestId,
    required this.accountId,
    required this.displayName,
    required this.inviterDisplayName,
    this.avatar,
  });

  factory RoomJoinRequest.fromJson(JsonMap j) => RoomJoinRequest(
    requestId: _int(j['request_id']),
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    inviterDisplayName: _str(j['inviter_display_name']),
    avatar: _strOrNull(j['avatar']),
  );

  final int requestId;
  final int accountId;
  final String displayName;
  final String inviterDisplayName;
  final String? avatar;
}

/// 唯一分页的接口（群成员）额外的三个字段。
class Paged<T> {
  const Paged({
    required this.items,
    required this.page,
    required this.size,
    required this.total,
  });

  final List<T> items;
  final int page;
  final int size;
  final int total;
}

/// #19 发言的响应：201 只表示消息已提交到 PG，投递由提交后通知异步进行。
class BlocklistItem {
  const BlocklistItem({
    required this.accountId,
    required this.displayName,
    this.createdAt,
  });

  factory BlocklistItem.fromJson(JsonMap j) => BlocklistItem(
    accountId: _int(j['account_id']),
    displayName: _str(j['display_name']),
    createdAt: _date(j['created_at']),
  );

  final int accountId;
  final String displayName;
  final DateTime? createdAt;
}

class BlocklistPage {
  const BlocklistPage({required this.items, required this.total});

  factory BlocklistPage.fromJson(JsonMap j) => BlocklistPage(
    items: jsonMapList(j['items'])
        .map(BlocklistItem.fromJson)
        .toList(growable: false),
    total: _intOrNull(j['total']) ?? 0,
  );

  final List<BlocklistItem> items;
  final int total;
}

/// 一次性上传凭证：`alreadyExists` 为 true 时表示内容去重命中，`uploadUrl` 与 `expiresAt` 为 null，
/// 客户端跳过直传直接确认落库。
class UploadTicket {
  const UploadTicket({
    required this.objectKey,
    this.uploadUrl,
    this.expiresAt,
    this.stickerId,
    this.alreadyExists = false,
  });

  factory UploadTicket.fromJson(JsonMap j) => UploadTicket(
    uploadUrl: _strOrNull(j['upload_url']),
    objectKey: _str(j['object_key']),
    expiresAt: _date(j['expires_at']),
    stickerId: _strOrNull(j['sticker_id']),
    alreadyExists: _bool(j['already_exists']),
  );

  final String? uploadUrl;
  final String objectKey;
  final DateTime? expiresAt;

  /// 只有表情上传凭证带：客户端确认时原样回传。
  final String? stickerId;

  /// 同内容对象已存在时为 true，客户端无需再次 PUT。
  final bool alreadyExists;
}

class Sticker {
  const Sticker({
    required this.stickerId,
    required this.contentType,
    required this.sizeBytes,
    required this.createdAt,
  });

  factory Sticker.fromJson(JsonMap j) => Sticker(
    stickerId: _str(j['sticker_id']),
    contentType: _str(j['content_type']),
    sizeBytes: _intOrNull(j['size_bytes']) ?? 0,
    createdAt: _date(j['created_at']),
  );

  JsonMap toJson() => <String, Object?>{
    'sticker_id': stickerId,
    'content_type': contentType,
    'size_bytes': sizeBytes,
    'created_at': createdAt?.toUtc().toIso8601String(),
  };

  final String stickerId;
  final String contentType;
  final int sizeBytes;
  final DateTime? createdAt;
}

/// Reserved by the server for the read-only pack every account gets.
const int kBuiltinStickerPackId = 0;

class StickerPack {
  const StickerPack({
    required this.packId,
    required this.name,
    required this.createdAt,
    required this.stickers,
  });

  factory StickerPack.fromJson(JsonMap j) => StickerPack(
    packId: _int(j['pack_id']),
    name: _str(j['name']),
    createdAt: _date(j['created_at']),
    stickers: jsonMapList(j['stickers'])
        .map(Sticker.fromJson)
        .toList(growable: false),
  );

  JsonMap toJson() => <String, Object?>{
    'pack_id': packId,
    'name': name,
    'created_at': createdAt?.toUtc().toIso8601String(),
    'stickers': stickers.map((Sticker s) => s.toJson()).toList(growable: false),
  };

  final int packId;
  final String name;
  final DateTime? createdAt;
  final List<Sticker> stickers;

  bool get isBuiltin => packId == kBuiltinStickerPackId;
}

/// 带 ETag 版本信息的表情包列表响应；命中 `304 Not Modified` 时 `packs` 为 null。
class StickerPacksResult {
  const StickerPacksResult({required this.notModified, this.packs, this.etag});

  final bool notModified;
  final List<StickerPack>? packs;
  final String? etag;
}

/// 增删改接口返回的业务值与最新 ETag。
class VersionedResult<T> {
  const VersionedResult({required this.value, this.etag});

  final T value;
  final String? etag;
}
