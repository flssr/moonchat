/// 平台默认头像：真人 6 张、agent 3 张，key 与 `account_info.avatar` 同名。
/// 用户上传的头像存对象 key（`avatars/{id}/{uuid}.{ext}`），由后端代理读取。
const List<String> kHumanAvatars = <String>[
  'female_01',
  'female_02',
  'female_03',
  'male_01',
  'male_02',
  'male_03',
];

const List<String> kAgentAvatars = <String>[
  'agent_blue',
  'agent_pink',
  'agent_gold',
];

/// `type` 是 `account.type`：agent 只有三张，其余都按真人算。
List<String> avatarsFor(String type) =>
    type == 'agent' ? kAgentAvatars : kHumanAvatars;

/// 本机偏好是信任边界：只认这套内置 key，别的一律当没选。
bool isKnownAvatar(String key) =>
    kHumanAvatars.contains(key) || kAgentAvatars.contains(key);

final RegExp _uploadedAvatarKey = RegExp(
  r'^avatars/\d{1,18}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$',
);

/// 本人上传的头像对象 key；形状与后端 `ImageRules` 一致，本机缓存只接受这一种。
bool isUploadedAvatar(String key) => _uploadedAvatarKey.hasMatch(key);

/// 服务端可能回内置 key 或上传 key；两者都要能进本机缓存。
bool isStoredAvatar(String key) => isKnownAvatar(key) || isUploadedAvatar(key);

String avatarAsset(String key) => 'assets/avatars/$key.png';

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
/// 图片接口要求登录，所以 `Image.network` 必须带 Authorization 头；token 用闭包读当前值。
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
