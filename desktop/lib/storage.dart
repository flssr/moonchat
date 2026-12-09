import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:mondchat/avatars.dart';
import 'package:mondchat/message_cache.dart';
import 'package:mondchat/session/session_store.dart';
import 'package:mondchat/settings/settings.dart';
import 'package:mondchat/sticker_cache.dart';

/// Web 用 localStorage，Windows 换成本机文件，语义保持一致（见 `docs/truth/frontend/`）。
///
/// 目录是 `%APPDATA%\MondChat`。文件都只有几百字节，读写同步做：启动读一次、改动写一次。
/// 读写失败只影响下一次启动（设置回默认、要求重新登录），不阻断当前会话，
/// 所以这里吞掉异常 —— 与 Web 的隐私模式 / 配额满同一种处理。
Directory? _appDataDir() {
  // 有些启动方式下 APPDATA 为空/不可写，找不到可写目录就整机不落盘，
  // 会话、缓存、设置全变成内存态（用户表现为每次都要重登、离线消息没有基线）。
  // 依次试 APPDATA、LOCALAPPDATA、用户 Roaming、exe 同目录，第一个能写的就用。
  final List<String> candidates = <String>[
    Platform.environment['APPDATA'] ?? '',
    Platform.environment['LOCALAPPDATA'] ?? '',
    if ((Platform.environment['USERPROFILE'] ?? '').isNotEmpty)
      '${Platform.environment['USERPROFILE']}\\AppData\\Roaming',
    File(Platform.resolvedExecutable).parent.path,
  ];
  for (final String root in candidates) {
    if (root.isEmpty) {
      continue;
    }
    final Directory dir = Directory('$root\\MondChat');
    try {
      dir.createSync(recursive: true);
      final File probe = File('${dir.path}\\.write-probe');
      probe.writeAsStringSync('');
      probe.deleteSync();
      return dir;
    } catch (_) {
      // 换下一个根目录。
    }
  }
  return null;
}

class _JsonFile {
  _JsonFile(this._file);

  final File _file;

  Object? read() {
    try {
      if (!_file.existsSync()) {
        return null;
      }
      return jsonDecode(_file.readAsStringSync());
    } catch (_) {
      return null;
    }
  }

  void write(Object? value) {
    try {
      _file.parent.createSync(recursive: true);
      _file.writeAsStringSync(jsonEncode(value));
    } catch (_) {
      // 存不下就在本次进程里生效。
    }
  }

  void delete() {
    try {
      if (_file.existsSync()) {
        _file.deleteSync();
      }
    } catch (_) {
      // 同上。
    }
  }
}

class DesktopSettingsStore implements SettingsStore {
  DesktopSettingsStore({Directory? dir}) {
    final Directory? root = dir ?? _appDataDir();
    if (root != null) {
      _settings = _JsonFile(File('${root.path}\\settings.json'));
      _avatars = _JsonFile(File('${root.path}\\avatars.json'));
      _lastEmail = _JsonFile(File('${root.path}\\last_email.json'));
    }
  }

  _JsonFile? _settings;
  _JsonFile? _avatars;
  _JsonFile? _lastEmail;
  MoonSettings _settingsValue = MoonSettings.defaults;
  bool _settingsLoaded = false;
  final Map<int, String> _avatarValues = <int, String>{};
  bool _avatarsLoaded = false;

  @override
  MoonSettings load() {
    if (_settingsLoaded) {
      return _settingsValue;
    }
    _settingsLoaded = true;
    final Object? raw = _settings?.read();
    if (raw is Map<String, dynamic>) {
      _settingsValue = MoonSettings.fromJson(raw);
    }
    return _settingsValue;
  }

  @override
  void save(MoonSettings settings) {
    _settingsValue = settings;
    _settingsLoaded = true;
    _settings?.write(settings.toJson());
  }

  @override
  Map<int, String> loadAvatars() {
    if (_avatarsLoaded) {
      return _avatarValues;
    }
    _avatarsLoaded = true;
    final Object? raw = _avatars?.read();
    if (raw is Map<String, dynamic>) {
      raw.forEach((String id, Object? key) {
        final int? accountId = int.tryParse(id);
        // 本地数据是信任边界：不认识的 key 当没选过；旧内置短名升级为标准对象 key。
        final String? normalized =
            key is String ? normalizeAvatarKey(key) : null;
        if (accountId != null && normalized != null) {
          _avatarValues[accountId] = normalized;
        }
      });
    }
    return _avatarValues;
  }

  @override
  void saveAvatars(Map<int, String> avatars) {
    _avatarValues
      ..clear()
      ..addAll(avatars);
    _avatarsLoaded = true;
    _avatars?.write(
      avatars.map((int id, String key) => MapEntry<String, String>('$id', key)),
    );
  }

  @override
  String? loadLastEmail() {
    final Object? raw = _lastEmail?.read();
    return raw is String && raw.isNotEmpty ? raw : null;
  }

  @override
  void saveLastEmail(String email) {
    _lastEmail?.write(email.trim());
  }
}

class DesktopMessageCacheStore implements MessageCacheStore {
  DesktopMessageCacheStore({Directory? dir}) {
    final Directory? root = dir ?? _appDataDir();
    if (root != null) {
      _file = _JsonFile(File('${root.path}\\cache.json'));
    }
  }

  _JsonFile? _file;
  Map<String, dynamic> _all = <String, dynamic>{};
  bool _loaded = false;

  void _ensureLoaded() {
    if (_loaded) {
      return;
    }
    _loaded = true;
    final Object? raw = _file?.read();
    if (raw is Map<String, dynamic>) {
      _all = raw;
    }
  }

  @override
  Map<String, dynamic>? load(int accountId) {
    _ensureLoaded();
    final Object? value = _all['$accountId'];
    return value is Map<String, dynamic> ? value : null;
  }

  @override
  void save(int accountId, Map<String, dynamic> data) {
    _ensureLoaded();
    _all['$accountId'] = data;
    _file?.write(_all);
  }

  @override
  void clear(int accountId) {
    _ensureLoaded();
    _all.remove('$accountId');
    _file?.write(_all);
  }
}

class DesktopSessionStore implements SessionStore {
  DesktopSessionStore({Directory? dir}) {
    final Directory? root = dir ?? _appDataDir();
    if (root != null) {
      // 登录 JWT 明文落在当前用户目录：Windows 用户配置目录默认只有本人可读。
      _file = _JsonFile(File('${root.path}\\session.json'));
    }
  }

  _JsonFile? _file;
  StoredSession? _session;
  bool _loaded = false;

  @override
  StoredSession? load() {
    if (_loaded) {
      return _session;
    }
    _loaded = true;
    final Object? raw = _file?.read();
    if (raw is Map<String, dynamic>) {
      _session = StoredSession.fromJson(raw);
    }
    return _session;
  }

  @override
  void save(StoredSession session) {
    _session = session;
    _loaded = true;
    _file?.write(session.toJson());
  }

  @override
  void clear() {
    _session = null;
    _loaded = true;
    _file?.delete();
  }
}

/// 表情包本地副本（`%APPDATA%\MondChat\stickers.json`）：按账号分槽，退出登录时整份清空。
class DesktopStickerCacheStore implements StickerCacheStore {
  DesktopStickerCacheStore({Directory? dir}) {
    final Directory? root = dir ?? _appDataDir();
    if (root != null) {
      _file = _JsonFile(
        File('${root.path}${Platform.pathSeparator}stickers.json'),
      );
    }
  }

  _JsonFile? _file;
  Map<String, dynamic> _all = <String, dynamic>{};
  bool _loaded = false;

  void _ensureLoaded() {
    if (_loaded) {
      return;
    }
    _loaded = true;
    final Object? raw = _file?.read();
    if (raw is Map<String, dynamic>) {
      _all = raw;
    }
  }

  @override
  StickerCacheSnapshot? load(int accountId) {
    _ensureLoaded();
    final Object? value = _all['$accountId'];
    if (value is! Map<String, dynamic>) {
      return null;
    }
    try {
      return StickerCacheSnapshot.fromJson(value);
    } catch (_) {
      return null;
    }
  }

  @override
  void save(int accountId, StickerCacheSnapshot snapshot) {
    _ensureLoaded();
    _all['$accountId'] = snapshot.toJson();
    _file?.write(_all);
  }

  @override
  void clear(int accountId) {
    _ensureLoaded();
    _all.remove('$accountId');
    if (_all.isEmpty) {
      _file?.delete();
    } else {
      _file?.write(_all);
    }
  }

  @override
  void clearAll() {
    _all = <String, dynamic>{};
    _loaded = true;
    _file?.delete();
  }
}

final RegExp _stickerUuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);

/// 表情图片磁盘缓存（`%APPDATA%\MondChat\sticker_images\{stickerId}`）：
/// 复用不可变 UUID 作为文件名，退出登录时清空目录。
class DesktopStickerImageCache implements StickerImageCache {
  DesktopStickerImageCache({Directory? dir}) {
    final Directory? root = dir ?? _appDataDir();
    if (root != null) {
      _dir = Directory('${root.path}${Platform.pathSeparator}sticker_images');
    }
  }

  Directory? _dir;

  File? _fileFor(String stickerId) {
    final Directory? dir = _dir;
    if (dir == null || !_stickerUuidPattern.hasMatch(stickerId)) {
      return null;
    }
    return File('${dir.path}${Platform.pathSeparator}$stickerId');
  }

  @override
  Uint8List? readSync(String stickerId) {
    final File? file = _fileFor(stickerId);
    if (file == null) {
      return null;
    }
    try {
      if (!file.existsSync()) {
        return null;
      }
      final Uint8List bytes = file.readAsBytesSync();
      return bytes.isEmpty || bytes.length > kStickerMaxBytes ? null : bytes;
    } catch (_) {
      return null;
    }
  }

  @override
  void writeSync(String stickerId, Uint8List bytes) {
    final File? file = _fileFor(stickerId);
    if (file == null || bytes.isEmpty || bytes.length > kStickerMaxBytes) {
      return;
    }
    try {
      file.parent.createSync(recursive: true);
      file.writeAsBytesSync(bytes, flush: true);
    } catch (_) {
      // 磁盘不可写时不阻断渲染。
    }
  }

  @override
  void clearAll() {
    final Directory? dir = _dir;
    if (dir == null) {
      return;
    }
    try {
      if (dir.existsSync()) {
        dir.deleteSync(recursive: true);
      }
    } catch (_) {
      // 同上。
    }
  }
}
