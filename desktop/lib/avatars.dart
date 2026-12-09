/// 平台默认头像：真人 6 张、agent 3 张，作为固定对象存放在私有 OSS 桶 `avatars/builtin/{type}-{n}.webp`。
/// 用户上传的头像存内容寻址 key（`avatars/{id}/{sha256}.{ext}`），两者共用 `GET /api/accounts/{id}/avatar` 代理读取；
/// 平台内置头像在桌面端直接渲染随包资源（同时供选择器缩略图），用户上传头像走本地磁盘缓存。
const List<String> kHumanAvatars = <String>[
  'avatars/builtin/human-1.webp',
  'avatars/builtin/human-2.webp',
  'avatars/builtin/human-3.webp',
  'avatars/builtin/human-4.webp',
  'avatars/builtin/human-5.webp',
  'avatars/builtin/human-6.webp',
];

const List<String> kAgentAvatars = <String>[
  'avatars/builtin/agent-1.webp',
  'avatars/builtin/agent-2.webp',
  'avatars/builtin/agent-3.webp',
];

const Map<String, String> _legacyBuiltinAliases = <String, String>{
  'female_01': 'avatars/builtin/human-1.webp',
  'female_02': 'avatars/builtin/human-2.webp',
  'female_03': 'avatars/builtin/human-3.webp',
  'male_01': 'avatars/builtin/human-4.webp',
  'male_02': 'avatars/builtin/human-5.webp',
  'male_03': 'avatars/builtin/human-6.webp',
  'agent_blue': 'avatars/builtin/agent-1.webp',
  'agent_pink': 'avatars/builtin/agent-2.webp',
  'agent_gold': 'avatars/builtin/agent-3.webp',
};

const Map<String, String> _builtinAssets = <String, String>{
  'avatars/builtin/human-1.webp': 'assets/avatars/female_01.png',
  'avatars/builtin/human-2.webp': 'assets/avatars/female_02.png',
  'avatars/builtin/human-3.webp': 'assets/avatars/female_03.png',
  'avatars/builtin/human-4.webp': 'assets/avatars/male_01.png',
  'avatars/builtin/human-5.webp': 'assets/avatars/male_02.png',
  'avatars/builtin/human-6.webp': 'assets/avatars/male_03.png',
  'avatars/builtin/agent-1.webp': 'assets/avatars/agent_blue.png',
  'avatars/builtin/agent-2.webp': 'assets/avatars/agent_pink.png',
  'avatars/builtin/agent-3.webp': 'assets/avatars/agent_gold.png',
};

/// `type` 是 `account.type`：agent 只有三张，其余都按真人算。
List<String> avatarsFor(String type) =>
    type == 'agent' ? kAgentAvatars : kHumanAvatars;

/// 旧短名归一化为标准内置 key；合法上传 key 原样返回；不认识的返回 null。
String? normalizeAvatarKey(String? key) {
  if (key == null) {
    return null;
  }
  final String mapped = _legacyBuiltinAliases[key] ?? key;
  if (isKnownAvatar(mapped) || isUploadedAvatar(mapped)) {
    return mapped;
  }
  return null;
}

/// 本机偏好是信任边界：只认这套内置 key（含灰度兼容旧短名），别的一律当没选。
bool isKnownAvatar(String key) {
  final String mapped = _legacyBuiltinAliases[key] ?? key;
  return kHumanAvatars.contains(mapped) || kAgentAvatars.contains(mapped);
}

final RegExp _uploadedAvatarKey = RegExp(
  r'^avatars/\d{1,18}/[0-9a-f]{64}\.(jpg|png|webp)$',
);

/// 本人上传的头像内容寻址对象 key；形状与后端 `ImageRules` 一致，不包含 `avatars/builtin/...`。
bool isUploadedAvatar(String key) => _uploadedAvatarKey.hasMatch(key);

/// 服务端可能回内置 key 或上传 key；两者都要能进本机缓存。
bool isStoredAvatar(String key) => normalizeAvatarKey(key) != null;

/// 内置头像的本地兜底与选择器缩略图路径。
String avatarAsset(String key) {
  final String mapped = _legacyBuiltinAliases[key] ?? key;
  return _builtinAssets[mapped] ?? 'assets/avatars/$key.png';
}

const int kAvatarMaxBytes = 2 * 1024 * 1024;
const int kStickerMaxBytes = 1024 * 1024;

/// 桌面选文件只按扩展名判类型；Windows 的 `XFile.mimeType` 经常为空。
/// 返回值与后端 `ImageRules` 的内容类型完全一致；不支持的扩展名返回 null。
String? imageContentTypeForName(String name) {
  final int dot = name.lastIndexOf('.');
  if (dot < 0 || dot == name.length - 1) {
    return null;
  }
  switch (name.substring(dot + 1).toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return null;
  }
}

/// 头像与表情图片的可鉴权地址：同一份 Biz 基地址 + 当前登录 token。
/// 图片接口要求登录，所以下载请求必须带 Authorization 头；token 用闭包读当前值。
class MediaSource {
  MediaSource._();

  static String baseUrl = '';
  static String? Function()? _token;

  static void bind(String base, String? Function() token) {
    baseUrl = base;
    _token = token;
  }

  static bool get configured => baseUrl.isNotEmpty;

  static Map<String, String> get headers {
    final String? token = _token?.call();
    return token == null || token.isEmpty
        ? const <String, String>{}
        : <String, String>{'Authorization': 'Bearer $token'};
  }

  /// `v` 用对象 key 本身：换头像后 URL 必变，图片缓存不会拿旧图。
  static Uri avatarUrl(int accountId, String key) =>
      Uri.parse('$baseUrl/api/accounts/$accountId/avatar')
          .replace(queryParameters: <String, String>{'v': key});

  static Uri stickerUrl(String stickerId) =>
      Uri.parse('$baseUrl/api/stickers/$stickerId');
}
