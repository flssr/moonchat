import '../api/json.dart';

/// 本机记住的登录态：归属方 JWT 与最后使用的账号 id。
///
/// 桌面端由 `DesktopSessionStore` 覆盖；测试与未注入场景只在本次进程内记住。
class StoredSession {
  const StoredSession({
    required this.token,
    required this.accountId,
    this.displayName,
  });

  final String token;
  final int accountId;
  final String? displayName;

  Map<String, Object?> toJson() => <String, Object?>{
    'token': token,
    'account_id': accountId,
    if (displayName != null) 'display_name': displayName,
  };

  /// 本地数据是信任边界：字段缺失或类型不对就当没存过。
  static StoredSession? fromJson(JsonMap json) {
    final Object? token = json['token'];
    final Object? accountId = json['account_id'];
    if (token is! String || token.isEmpty || accountId is! num) {
      return null;
    }
    final Object? name = json['display_name'];
    return StoredSession(
      token: token,
      accountId: accountId.toInt(),
      displayName: name is String && name.isNotEmpty ? name : null,
    );
  }
}

abstract interface class SessionStore {
  StoredSession? load();
  void save(StoredSession session);
  void clear();
}

class _MemorySessionStore implements SessionStore {
  StoredSession? _session;

  @override
  StoredSession? load() => _session;

  @override
  void save(StoredSession session) => _session = session;

  @override
  void clear() => _session = null;
}

SessionStore createSessionStore() => _MemorySessionStore();
