import 'api/models.dart';

/// 表情包本地副本快照：包含 packs + stickers 元数据、最近使用与上次服务端 ETag。
class StickerCacheSnapshot {
  const StickerCacheSnapshot({
    required this.packs,
    this.etag,
    this.recentIds = const <String>[],
  });

  factory StickerCacheSnapshot.fromJson(Map<String, dynamic> j) {
    final List<dynamic> raw =
        (j['packs'] as List<dynamic>?) ?? const <dynamic>[];
    return StickerCacheSnapshot(
      etag: j['etag'] as String?,
      packs: raw
          .whereType<Map<String, dynamic>>()
          .map(StickerPack.fromJson)
          .toList(growable: false),
      recentIds: ((j['recent_ids'] as List<dynamic>?) ?? const <dynamic>[])
          .whereType<String>()
          .toList(growable: false),
    );
  }

  Map<String, dynamic> toJson() => <String, dynamic>{
        'etag': etag,
        'packs': packs.map((StickerPack p) => p.toJson()).toList(growable: false),
        'recent_ids': recentIds,
      };

  final List<StickerPack> packs;
  final String? etag;

  /// 最近发送过的表情 id，最近的在前；只用于面板排序，表情本身仍以服务端列表为准。
  final List<String> recentIds;
}

/// 表情包本地元数据存储：桌面端落盘为 `%APPDATA%\MondChat\stickers.json`，
/// 退出登录时整份清空（与 `AppState.logout` 一致）；图片二进制由 `image_cache.dart` 统一管理。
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
