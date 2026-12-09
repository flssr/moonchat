import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'api/models.dart';
import 'avatars.dart';

/// 表情包本地副本快照：包含 packs + stickers 元数据与上次服务端 ETag。
class StickerCacheSnapshot {
  const StickerCacheSnapshot({required this.packs, this.etag});

  factory StickerCacheSnapshot.fromJson(Map<String, dynamic> j) {
    final List<dynamic> raw =
        (j['packs'] as List<dynamic>?) ?? const <dynamic>[];
    return StickerCacheSnapshot(
      etag: j['etag'] as String?,
      packs: raw
          .whereType<Map<String, dynamic>>()
          .map(StickerPack.fromJson)
          .toList(growable: false),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'etag': etag,
        'packs': packs.map((StickerPack p) => p.toJson()).toList(growable: false),
      };

  final List<StickerPack> packs;
  final String? etag;
}

/// 表情包本地元数据存储：桌面端落盘为 `%APPDATA%\MondChat\stickers.json`，
/// 退出登录时整份清空（与 `AppState.logout` 一致）。
abstract interface class StickerCacheStore {
  StickerCacheSnapshot? load(int accountId);
  void save(int accountId, StickerCacheSnapshot snapshot);
  void clear(int accountId);
  void clearAll();
}

class NoopStickerCacheStore implements StickerCacheStore {
  const NoopStickerCacheStore();

  @override
  StickerCacheSnapshot? load(int accountId) => null;

  @override
  void save(int accountId, StickerCacheSnapshot snapshot) {}

  @override
  void clear(int accountId) {}

  @override
  void clearAll() {}
}

/// 表情图片磁盘缓存：按不可变的 `sticker_id` 存原始字节（支持静态 WebP 与 GIF/WebP 动图），
/// 退出登录时同步清空。
abstract interface class StickerImageCache {
  Uint8List? readSync(String stickerId);
  void writeSync(String stickerId, Uint8List bytes);
  void clearAll();
}

class NoopStickerImageCache implements StickerImageCache {
  const NoopStickerImageCache();

  @override
  Uint8List? readSync(String stickerId) => null;

  @override
  void writeSync(String stickerId, Uint8List bytes) {}

  @override
  void clearAll() {}
}

/// 面板与消息气泡共用的唯一表情图片读取器：优先读本地磁盘缓存，未命中再走鉴权代理并落盘。
class StickerImageStore {
  StickerImageStore._();

  static StickerImageCache _cache = const NoopStickerImageCache();
  static http.Client? _client;
  static final Map<String, Future<Uint8List?>> _inFlight =
      <String, Future<Uint8List?>>{};

  static void bind(StickerImageCache cache, {http.Client? client}) {
    _cache = cache;
    _client = client;
    _inFlight.clear();
  }

  static Uint8List? readCached(String stickerId) => _cache.readSync(stickerId);

  static void putCached(String stickerId, Uint8List bytes) {
    if (bytes.isEmpty || bytes.length > kStickerMaxBytes) {
      return;
    }
    _cache.writeSync(stickerId, bytes);
  }

  static void clearAll() {
    _inFlight.clear();
    _cache.clearAll();
  }

  /// 先查磁盘缓存；未命中则携带当前登录 token 从 Biz 代理拉取并写入缓存。
  static Future<Uint8List?> fetch(String stickerId) {
    final Uint8List? cached = _cache.readSync(stickerId);
    if (cached != null) {
      return Future<Uint8List?>.value(cached);
    }
    if (!MediaSource.configured) {
      return Future<Uint8List?>.value(null);
    }
    final Future<Uint8List?>? running = _inFlight[stickerId];
    if (running != null) {
      return running;
    }
    final Future<Uint8List?> task = _download(stickerId).whenComplete(() {
      _inFlight.remove(stickerId);
    });
    _inFlight[stickerId] = task;
    return task;
  }

  static Future<Uint8List?> _download(String stickerId) async {
    final http.Client client = _client ?? http.Client();
    final bool owns = _client == null;
    try {
      final http.Response res = await client
          .get(MediaSource.stickerUrl(stickerId), headers: MediaSource.headers)
          .timeout(const Duration(seconds: 20));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return null;
      }
      final Uint8List bytes = res.bodyBytes;
      if (bytes.isEmpty || bytes.length > kStickerMaxBytes) {
        return null;
      }
      _cache.writeSync(stickerId, bytes);
      return bytes;
    } catch (_) {
      return null;
    } finally {
      if (owns) {
        client.close();
      }
    }
  }
}
