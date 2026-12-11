import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'models.dart';

String _formatDate(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

/// 接口失败只有两类：契约里的 `code`，与根本没拿到响应（网络）。
/// 界面一律按 `code` 分流，`message` 只给人看（`docs/truth/backend/README.md`）。
class ApiException implements Exception {
  ApiException({
    required this.code,
    this.message = '',
    this.field,
    this.statusCode,
  });

  factory ApiException.network(Object error) =>
      ApiException(code: 'network', message: error.toString());

  final String code;
  final String message;
  final String? field;
  final int? statusCode;

  bool get isUnauthenticated => code == 'unauthenticated';
  bool get isNotFound => code == 'not_found';

  /// 界面文案。不在界面上出现错误码原文（`docs/truth/frontend/design.md`）。
  String get displayText {
    switch (code) {
      case 'validation_failed':
        // `field` 是契约里的字段名，不直接给用户看。
        return '有一项输入不合法，请检查后重试';
      case 'unauthenticated':
        return '邮箱或密码不对';
      case 'invalid_password':
        return '密码不正确';
      case 'owner_cannot_delete_account':
        return '群主不能注销账号（V1 没有转让或解散）';
      case 'forbidden':
        return '这个动作当前账号没有权限';
      case 'account_frozen':
        return '当前账号或对方账号已冻结，暂时无法登录或发送消息';
      case 'not_friend':
        return '只有好友之间才能私聊';
      case 'blocked':
        return '您已拉黑对方/被对方拉黑，暂时无法发送信息或申请';
      case 'blocklist_full':
        return '黑名单最多 100 人';
      case 'room_full':
        return '群已满';
      case 'not_room_member':
        return '你已不在这个群里';
      case 'invalid_reply':
        return '被引用的消息不可见，请重新选择';
      case 'not_found':
        // 好友关系、群成员也有 `not_found`，别把用户指向错误的对象。
        return '目标不存在或状态已经变了，刷新后再试';
      case 'conflict':
        return '状态已经变了，刷新后再试';
      case 'owner_cannot_leave':
        return '群主不能退群（V1 没有转让）';
      case 'rate_limited':
        return '发得太快了，稍后再试';
      case 'file_too_large':
        return '图片太大了，请换一张';
      case 'unsupported_image_type':
        return '不支持这种图片格式';
      case 'upload_not_ready':
        return '图片还没上传完成，请重试';
      case 'upload_failed':
        return '上传失败，请重试';
      case 'limit_exceeded':
        return '表情包最多 20 个，每个包最多 100 个表情';
      case 'upstream_unavailable':
        return '服务暂时不可用，请重试';
      case 'captcha_unavailable':
        return '人机验证服务暂不可用，请稍后再试';
      case 'captcha_failed':
        return '人机验证未通过，请重试';
      case 'mail_send_failed':
        return '验证码邮件发送失败，请稍后重试';
      case 'invalid_email_code':
        return '邮箱验证码无效或已过期';
      case 'email_code_too_many_attempts':
        return '验证码错误次数过多，已失效，请重新获取';
      case 'network':
        return '连不上服务器';
      default:
        return '操作失败，请重试';
    }
  }

  @override
  String toString() => 'ApiException($code/$statusCode): $message';
}

/// `/api/*` 路由的唯一调用点；消息、历史与已读也走这里，实时下行走 Dispatch。
/// 路径与字段名以 controller、DTO 与运行时 OpenAPI 为准。
class ApiClient {
  ApiClient({String? baseUrl, http.Client? client})
    : _base = (baseUrl ?? defaultBaseUrl).replaceAll(RegExp(r'/+$'), ''),
      _client = client ?? http.Client(),
      _ownsClient = client == null;

  /// 默认同源（nginx 反代 `/api`）；开发时用 `--dart-define=MONDCHAT_API_BASE=http://localhost:8080`。
  static const String defaultBaseUrl = String.fromEnvironment(
    'MONDCHAT_API_BASE',
    defaultValue: '',
  );

  final String _base;
  final http.Client _client;

  /// 媒体地址（头像/表情）与 API 同源；`MediaSource` 用它拼可鉴权的图片 URL。
  String get baseUrl => _base;

  /// 给图片缓存复用同一个 `http.Client`（测试时能走同一个 `MockClient`）。
  http.Client get httpClient => _client;

  /// 注入进来的 client 归调用方所有，`close()` 不能替它关。
  final bool _ownsClient;
  static const Duration _timeout = Duration(seconds: 20);

  /// 401 的统一出口：由 `AppState` 挂上「清凭据回登录页」，不用每个调用点各判一次。
  void Function()? onUnauthenticated;

  /// 只有自己创建的 client 才由自己关：注入进来的（如测试的 `MockClient`）归调用方。
  void close() {
    if (_ownsClient) {
      _client.close();
    }
  }

  Uri _uri(String path, [Map<String, String>? query]) =>
      Uri.parse('$_base$path').replace(queryParameters: query);

  /// 响应不是 JSON 信封（反代 502 HTML、GBK 错误页）时按上游不可用处理，
  /// 别让 `FormatException`/`TypeError` 逃出 `ApiException` 这套分类。
  Future<Map<String, dynamic>> _json(http.Response res) async {
    if (res.body.isEmpty) {
      return const <String, dynamic>{};
    }
    try {
      final Object? decoded = jsonDecode(
        utf8.decode(res.bodyBytes, allowMalformed: true),
      );
      return decoded is Map<String, dynamic>
          ? decoded
          : const <String, dynamic>{};
    } on FormatException {
      throw ApiException(
        code: 'upstream_unavailable',
        statusCode: res.statusCode,
      );
    }
  }

  Future<(http.Response, Map<String, dynamic>)> _sendRaw(
    String method,
    String path, {
    String? token,
    Object? body,
    Map<String, String>? query,
    Map<String, String>? headers,
    bool allowNotModified = false,
  }) async {
    final http.Request req = http.Request(method, _uri(path, query));
    req.headers['Accept'] = 'application/json';
    if (token != null && token.isNotEmpty) {
      req.headers['Authorization'] = 'Bearer $token';
    }
    if (headers != null) {
      req.headers.addAll(headers);
    }
    if (body != null) {
      req.headers['Content-Type'] = 'application/json';
      req.body = jsonEncode(body);
    }

    http.Response res;
    try {
      // 两段都要设超时：只包读 body 的话，对端只接 socket 不回响应头时会永久挂住。
      final http.StreamedResponse streamed = await _client
          .send(req)
          .timeout(_timeout);
      res = await http.Response.fromStream(streamed).timeout(_timeout);
    } on TimeoutException catch (e) {
      throw ApiException.network(e);
    } catch (e) {
      throw ApiException.network(e);
    }

    if (allowNotModified && res.statusCode == 304) {
      return (res, const <String, dynamic>{});
    }

    final Map<String, dynamic> json = await _json(res);
    if (res.statusCode >= 200 && res.statusCode < 300) {
      return (res, json);
    }
    final ApiException error = ApiException(
      code: (json['code'] as String?) ?? 'internal_error',
      message: (json['message'] as String?) ?? '',
      field: json['field'] as String?,
      statusCode: res.statusCode,
    );
    // 只有「带着凭据还被拒」才是会话失效；登录接口的 401 是密码错，不能顺手把会话拆了。
    if (error.isUnauthenticated && token != null && token.isNotEmpty) {
      onUnauthenticated?.call();
    }
    throw error;
  }

  Future<Map<String, dynamic>> _send(
    String method,
    String path, {
    String? token,
    Object? body,
    Map<String, String>? query,
    Map<String, String>? headers,
  }) async {
    final (_, Map<String, dynamic> json) = await _sendRaw(
      method,
      path,
      token: token,
      body: body,
      query: query,
      headers: headers,
    );
    return json;
  }

  List<Map<String, dynamic>> _items(Map<String, dynamic> json) =>
      ((json['items'] as List<dynamic>?) ?? const <dynamic>[])
          .cast<Map<String, dynamic>>();

  // —— 认证与凭据 ——

  /// 获取阿里云验证码 2.0 客户端公开配置；后端未配置 AK/SK 时回 `503 captcha_unavailable`。
  Future<CaptchaConfig> captchaConfig() async {
    final json = await _send('GET', '/api/auth/captcha-config');
    return CaptchaConfig.fromJson(json);
  }

  /// 发送注册邮箱验证码：携带前端人机验证返回的 `captchaVerifyParam`。
  Future<EmailCodeResult> sendEmailCode({
    required String email,
    required String captchaVerifyParam,
  }) async {
    final json = await _send(
      'POST',
      '/api/auth/email-code',
      body: <String, Object?>{
        'email': email,
        'captcha_verify_param': captchaVerifyParam,
      },
    );
    return EmailCodeResult.fromJson(json);
  }

  /// #1 注册真人账号。不签发 JWT。
  Future<RegisteredAccount> register({
    required String email,
    required String password,
    required String displayName,
    required String emailCode,
  }) async {
    final json = await _send(
      'POST',
      '/api/auth/register',
      body: <String, Object?>{
        'email': email,
        'password': password,
        'display_name': displayName,
        'email_code': emailCode,
      },
    );
    return RegisteredAccount.fromJson(json);
  }

  /// #2 换登录 JWT。
  Future<LoginResult> login({
    required String email,
    required String password,
  }) async {
    final json = await _send(
      'POST',
      '/api/auth/login',
      body: {'email': email, 'password': password},
    );
    return LoginResult.fromJson(json);
  }

  /// #3 归属者切账号形态（带登录 JWT）。
  Future<AccountSession> sessionForOwner({
    required String token,
    required int accountId,
  }) async {
    final json = await _send(
      'POST',
      '/api/sessions',
      token: token,
      body: {'account_id': accountId},
    );
    return AccountSession.fromJson(json);
  }

  /// #3 agent 换凭据形态（不带认证头，只用一次性密钥）。
  Future<AccountSession> sessionForAgentKey(String accountKey) async {
    final json = await _send(
      'POST',
      '/api/sessions',
      body: {'account_key': accountKey},
    );
    return AccountSession.fromJson(json);
  }

  /// #20 登录 JWT 滑动续期。
  Future<LoginResult> refresh(String token) async {
    final json = await _send('POST', '/api/auth/refresh', token: token);
    return LoginResult.fromJson(json);
  }

  // —— 消息、历史与已读（`docs/truth/frontend/dispatch-client.md`）——

  /// READY 后先进入 SYNCING，再拉这份完整状态；只给快照，不负责补历史。
  Future<List<ConversationState>> unreadSnapshot(String token) async {
    final json = await _send(
      'GET',
      '/api/conversations/unread-snapshot',
      token: token,
    );
    return ((json['conversations'] as List<dynamic>?) ?? const <dynamic>[])
        .cast<Map<String, dynamic>>()
        .map(ConversationState.fromJson)
        .toList(growable: false);
  }

  /// 发消息仍走 REST；返回体是已提交的消息（不是对端已收到）。
  Future<MessageRecord> sendMessage({
    required String token,
    required String conversationType,
    required String conversationRef,
    required String text,
    required String clientMessageId,
    String? replyToMessageId,
  }) async {
    final Map<String, Object?> body = <String, Object?>{
      'text': text,
      'client_message_id': clientMessageId,
      if (replyToMessageId != null && replyToMessageId.isNotEmpty)
        'reply_to_message_id': replyToMessageId,
    };
    final json = await _send(
      'POST',
      '/api/conversations/$conversationType/$conversationRef/messages',
      token: token,
      body: body,
    );
    return MessageRecord.fromJson(json);
  }

  /// `before_seq` 向更早翻页（不含游标本身）；`after_seq` 修缺口、向新同步。
  Future<List<MessageRecord>> history({
    required String token,
    required String conversationType,
    required String conversationRef,
    int? beforeSeq,
    int? afterSeq,
    int limit = 50,
  }) async {
    final Map<String, String> query = <String, String>{'limit': '$limit'};
    if (beforeSeq != null) {
      query['before_seq'] = '$beforeSeq';
    } else if (afterSeq != null) {
      query['after_seq'] = '$afterSeq';
    }
    final json = await _send(
      'GET',
      '/api/conversations/$conversationType/$conversationRef/messages',
      token: token,
      query: query,
    );
    return ((json['messages'] as List<dynamic>?) ?? const <dynamic>[])
        .cast<Map<String, dynamic>>()
        .map(MessageRecord.fromJson)
        .toList(growable: false);
  }

  /// 已读只前进；返回完整状态，客户端按它整体替换本地会话状态。
  Future<ConversationState> markRead({
    required String token,
    required String conversationType,
    required String conversationRef,
    required int readSeq,
    required String readMessageId,
  }) async {
    final json = await _send(
      'POST',
      '/api/conversations/$conversationType/$conversationRef/read',
      token: token,
      body: <String, Object?>{
        'read_seq': '$readSeq',
        'read_message_id': readMessageId,
      },
    );
    return ConversationState.fromJson(json);
  }

  // —— 账号与归属 ——

  /// #4 我的账号 + 我名下的 agent。
  Future<List<Account>> mine(String token) async {
    final json = await _send('GET', '/api/accounts/mine', token: token);
    return _items(json).map(Account.fromJson).toList();
  }

  /// #5 建 agent 账号，返回一次性明文密钥。
  Future<CreatedAgent> createAgent({
    required String token,
    required String displayName,
  }) async {
    final json = await _send(
      'POST',
      '/api/agent-accounts',
      token: token,
      body: {'display_name': displayName},
    );
    return CreatedAgent.fromJson(json);
  }

  /// 归属者删除名下 agent：服务端硬删账号与关联数据，消息历史保留。
  Future<void> deleteAgent({
    required String token,
    required int accountId,
  }) async {
    await _send('DELETE', '/api/agent-accounts/$accountId', token: token);
  }

  /// #6 改本账号资料：`PUT` 是全量提交，三个字段都发；`birthday: null` 表示清空。
  Future<MyProfile> updateProfile({
    required String token,
    required String displayName,
    required String gender,
    DateTime? birthday,
  }) async {
    final json = await _send(
      'PUT',
      '/api/accounts/me',
      token: token,
      body: {
        'display_name': displayName,
        'gender': gender,
        'birthday': birthday == null ? null : _formatDate(birthday),
      },
    );
    return MyProfile.fromJson(json);
  }

  /// #24 本人完整资料。登录、切账号与 `mine` 都只有列表字段，编辑页回填用这个。
  Future<MyProfile> myProfile(String token) async {
    final json = await _send('GET', '/api/accounts/me', token: token);
    return MyProfile.fromJson(json);
  }

  /// 改本账号头像：`PUT` 是整枚替换，`null` 表示清回客户端生成的首字头像；
  /// 上传头像确认时可带 `contentSha256`/`contentType`/`sizeBytes` 让后端校验与对象一致。
  Future<String?> updateAvatar({
    required String token,
    required String? avatar,
    String? contentSha256,
    String? contentType,
    int? sizeBytes,
  }) async {
    final Map<String, Object?> body = <String, Object?>{'avatar': avatar};
    if (contentSha256 != null) {
      body['content_sha256'] = contentSha256;
    }
    if (contentType != null) {
      body['content_type'] = contentType;
    }
    if (sizeBytes != null) {
      body['size_bytes'] = sizeBytes;
    }
    final json = await _send(
      'PUT',
      '/api/accounts/me/avatar',
      token: token,
      body: body,
    );
    final Object? value = json['avatar'];
    return value is String ? value : null;
  }

  /// 头像上传凭证：上报最终内容 SHA-256、类型与大小，命中去重时跳过直传直接确认。
  Future<UploadTicket> createAvatarUploadTicket({
    required String token,
    required String contentType,
    required int sizeBytes,
    required String contentSha256,
  }) async {
    final json = await _send(
      'POST',
      '/api/accounts/me/avatar/upload-ticket',
      token: token,
      body: <String, Object?>{
        'content_type': contentType,
        'size_bytes': sizeBytes,
        'content_sha256': contentSha256,
      },
    );
    return UploadTicket.fromJson(json);
  }

  /// 直传 OSS 预签名地址：不带 Biz 的 Authorization 头，内容类型必须与签名一致。
  Future<void> uploadToUrl({
    required String url,
    required String contentType,
    required Uint8List bytes,
  }) async {
    final http.Request req = http.Request('PUT', Uri.parse(url));
    req.headers['Content-Type'] = contentType;
    req.bodyBytes = bytes;
    try {
      final http.StreamedResponse streamed = await _client
          .send(req)
          .timeout(const Duration(seconds: 60));
      final http.Response res = await http.Response.fromStream(streamed)
          .timeout(const Duration(seconds: 60));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        throw ApiException(
          code: 'upload_failed',
          message: 'HTTP ${res.statusCode}',
          statusCode: res.statusCode,
        );
      }
    } on ApiException {
      rethrow;
    } on TimeoutException catch (e) {
      throw ApiException(code: 'upload_failed', message: e.toString());
    } catch (e) {
      throw ApiException(code: 'upload_failed', message: e.toString());
    }
  }

  // —— 表情包 ——

  /// 我的表情包列表；带 `ifNoneMatch` 时若版本未变返回 `notModified: true`（HTTP 304）。
  Future<StickerPacksResult> stickerPacks(
    String token, {
    String? ifNoneMatch,
  }) async {
    final (http.Response res, Map<String, dynamic> json) = await _sendRaw(
      'GET',
      '/api/sticker-packs',
      token: token,
      headers: ifNoneMatch != null && ifNoneMatch.isNotEmpty
          ? <String, String>{'If-None-Match': ifNoneMatch}
          : null,
      allowNotModified: true,
    );
    final String? etag = res.headers['etag'] ?? ifNoneMatch;
    if (res.statusCode == 304) {
      return StickerPacksResult(notModified: true, etag: etag);
    }
    return StickerPacksResult(
      notModified: false,
      packs: _items(json).map(StickerPack.fromJson).toList(growable: false),
      etag: res.headers['etag'],
    );
  }

  Future<VersionedResult<StickerPack>> createStickerPack({
    required String token,
    required String name,
  }) async {
    final (http.Response res, Map<String, dynamic> json) = await _sendRaw(
      'POST',
      '/api/sticker-packs',
      token: token,
      body: {'name': name},
    );
    return VersionedResult<StickerPack>(
      value: StickerPack.fromJson(json),
      etag: res.headers['etag'],
    );
  }

  Future<String?> renameStickerPack({
    required String token,
    required int packId,
    required String name,
  }) async {
    final (http.Response res, _) = await _sendRaw(
      'PATCH',
      '/api/sticker-packs/$packId',
      token: token,
      body: {'name': name},
    );
    return res.headers['etag'];
  }

  Future<String?> deleteStickerPack({
    required String token,
    required int packId,
  }) async {
    final (http.Response res, _) = await _sendRaw(
      'DELETE',
      '/api/sticker-packs/$packId',
      token: token,
    );
    return res.headers['etag'];
  }

  Future<UploadTicket> createStickerUploadTicket({
    required String token,
    required int packId,
    required String contentType,
    required int sizeBytes,
    required String contentSha256,
  }) async {
    final json = await _send(
      'POST',
      '/api/sticker-packs/$packId/stickers/upload-ticket',
      token: token,
      body: <String, Object?>{
        'content_type': contentType,
        'size_bytes': sizeBytes,
        'content_sha256': contentSha256,
      },
    );
    return UploadTicket.fromJson(json);
  }

  Future<VersionedResult<Sticker>> addSticker({
    required String token,
    required int packId,
    required String stickerId,
    required String objectKey,
    required String contentSha256,
    required String contentType,
    required int sizeBytes,
  }) async {
    final (http.Response res, Map<String, dynamic> json) = await _sendRaw(
      'POST',
      '/api/sticker-packs/$packId/stickers',
      token: token,
      body: <String, Object?>{
        'sticker_id': stickerId,
        'object_key': objectKey,
        'content_sha256': contentSha256,
        'content_type': contentType,
        'size_bytes': sizeBytes,
      },
    );
    return VersionedResult<Sticker>(
      value: Sticker.fromJson(json),
      etag: res.headers['etag'],
    );
  }

  Future<String?> deleteSticker({
    required String token,
    required int packId,
    required String stickerId,
  }) async {
    final (http.Response res, _) = await _sendRaw(
      'DELETE',
      '/api/sticker-packs/$packId/stickers/$stickerId',
      token: token,
    );
    return res.headers['etag'];
  }

  /// #7 资料页。
  Future<Profile> profile({
    required String token,
    required int accountId,
  }) async {
    final json = await _send('GET', '/api/accounts/$accountId', token: token);
    return Profile.fromJson(json);
  }

  /// #81 注销真人账号：密码是唯一确认凭据，成功后返回 204，旧 JWT 随即失效。
  Future<void> deleteAccount({
    required String token,
    required String password,
  }) async {
    await _send(
      'DELETE',
      '/api/accounts/me',
      token: token,
      body: {'password': password},
    );
  }

  // —— 好友 ——

  /// #8 `status=accepted` 好友列表 / `status=pending` 发给我的申请。
  Future<List<Friendship>> friendships({
    required String token,
    required String status,
  }) async {
    final json = await _send(
      'GET',
      '/api/friendships',
      token: token,
      query: {'status': status},
    );
    return _items(json).map(Friendship.fromJson).toList();
  }

  /// #9 发好友申请。响应只有 `peer_account_id` / `status` / `incoming`，
  /// 没有 `display_name` 与 `requested_at`，所以不拿列表模型去装它（列表由调用方重新拉）。
  Future<void> requestFriend({
    required String token,
    required int peerAccountId,
  }) async {
    await _send(
      'POST',
      '/api/friendships',
      token: token,
      body: {'peer_account_id': peerAccountId},
    );
  }

  /// #10 同意 / 拒绝。`reject` 返回 204。
  Future<void> respondFriend({
    required String token,
    required int peerAccountId,
    required String action,
  }) async {
    await _send(
      'POST',
      '/api/friendships/$peerAccountId',
      token: token,
      body: {'action': action},
    );
  }

  /// #11 删好友（写 tombstone）。
  Future<void> deleteFriend({
    required String token,
    required int peerAccountId,
  }) async {
    await _send('DELETE', '/api/friendships/$peerAccountId', token: token);
  }

  // —— 群与成员 ——

  /// #12 建群。简介可选，空白就不传（issue #38）。
  Future<Room> createRoom({
    required String token,
    required String name,
    String? description,
  }) async {
    final String? intro = description == null || description.trim().isEmpty
        ? null
        : description.trim();
    final json = await _send(
      'POST',
      '/api/rooms',
      token: token,
      body: <String, Object?>{'name': name, 'description': ?intro},
    );
    return Room.fromJson(json);
  }

  /// #13 我加入的群。
  Future<List<Room>> rooms(String token) async {
    final json = await _send('GET', '/api/rooms', token: token);
    return _items(json).map(Room.fromJson).toList();
  }

  /// #14.1 群信息。
  Future<RoomDetail> room({required String token, required int roomId}) async {
    final json = await _send('GET', '/api/rooms/$roomId', token: token);
    return RoomDetail.fromJson(json);
  }

  /// #14.2 当前群人数：聊天页轻量刷新，不拉群详情或成员列表。
  Future<int> roomMemberCount({
    required String token,
    required int roomId,
  }) async {
    final Map<String, dynamic> json = await _send(
      'GET',
      '/api/rooms/$roomId/member-count',
      token: token,
    );
    return (json['member_count'] as num?)?.toInt() ?? 0;
  }

  /// #14.3 按群号搜群：群号就是 `room_id`，不要求是成员。
  Future<RoomSearchResult> searchRoom({
    required String token,
    required int groupNo,
  }) async {
    final json = await _send(
      'GET',
      '/api/rooms/search',
      token: token,
      query: {'group_no': '$groupNo'},
    );
    return RoomSearchResult.fromJson(json);
  }

  /// #14.2 自助加群：与拉人一样立即入群。
  Future<void> joinRoom({required String token, required int roomId}) async {
    await _send('POST', '/api/rooms/$roomId/members/me', token: token);
  }

  /// #15 群成员（唯一分页接口）。
  Future<Paged<RoomMember>> members({
    required String token,
    required int roomId,
    int page = 1,
    int size = 50,
  }) async {
    final json = await _send(
      'GET',
      '/api/rooms/$roomId/members',
      token: token,
      query: {'page': '$page', 'size': '$size'},
    );
    return Paged<RoomMember>(
      items: _items(json).map(RoomMember.fromJson).toList(),
      page: (json['page'] as int?) ?? page,
      size: (json['size'] as int?) ?? size,
      total: (json['total'] as int?) ?? 0,
    );
  }

  /// #16 拉人进群（邀请即入群）。
  Future<void> addMember({
    required String token,
    required int roomId,
    required int accountId,
  }) async {
    await _send(
      'POST',
      '/api/rooms/$roomId/members',
      token: token,
      body: {'account_id': accountId},
    );
  }

  /// #21 黑名单列表（任意来源可读）。
  Future<BlocklistPage> blocklist({
    required String token,
    int page = 1,
    int size = 50,
  }) async {
    final Map<String, dynamic> json = await _send(
      'GET',
      '/api/blocklist',
      token: token,
      query: <String, String>{'page': '$page', 'size': '$size'},
    );
    return BlocklistPage.fromJson(json);
  }

  /// #22 拉黑（只给真人）。
  Future<void> blockAccount({
    required String token,
    required int accountId,
  }) async {
    await _send(
      'POST',
      '/api/blocklist',
      token: token,
      body: <String, Object?>{'account_id': accountId},
    );
  }

  /// #23 取消拉黑。
  Future<void> unblockAccount({
    required String token,
    required int accountId,
  }) async {
    await _send('DELETE', '/api/blocklist/$accountId', token: token);
  }

  /// #17 退群。
  Future<void> leaveRoom({required String token, required int roomId}) async {
    await _send('DELETE', '/api/rooms/$roomId/members/me', token: token);
  }

  /// #18 移除成员（仅群主）。
  Future<void> removeMember({
    required String token,
    required int roomId,
    required int accountId,
  }) async {
    await _send(
      'DELETE',
      '/api/rooms/$roomId/members/$accountId',
      token: token,
    );
  }
}
