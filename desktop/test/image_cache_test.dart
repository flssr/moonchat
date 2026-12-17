import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/api/models.dart';
import 'package:mondchat/avatars.dart';
import 'package:mondchat/image_cache.dart';
import 'package:mondchat/state/app_state.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/widgets.dart';

Uint8List _pngBytes({int r = 40, int g = 120, int b = 200, int size = 8}) {
  final img.Image canvas = img.Image(width: size, height: size);
  img.fill(canvas, color: img.ColorRgb8(r, g, b));
  return img.encodePng(canvas);
}

/// 最小合法 GIF89a 动图样本（带多帧原始字节，验证缓存逐字节透传不重编码）。
Uint8List _animatedGifSample() => Uint8List.fromList(<int>[
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // GIF89a
  0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF,
  0x21, 0xFF, 0x0B, 0x4E, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32,
  0x2E, 0x30, 0x03, 0x01, 0x00, 0x00, 0x00, // NETSCAPE2.0 loop
  0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0x02, 0x02, 0x44, 0x01, 0x00,
  0x3B, // trailer
]);

/// 合法 RIFF/WEBP 头 + 动图 VP8X 标志位字节样本。
Uint8List _animatedWebpSample() => Uint8List.fromList(<int>[
  0x52, 0x49, 0x46, 0x46, // RIFF
  0x1A, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, // WEBP
  0x56, 0x50, 0x38, 0x58, // VP8X
  0x0A, 0x00, 0x00, 0x00,
  0x02, // ANIM flag
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

/// 构造指定字节数的合法 PNG 头填充样本（仅用于容量/LRU 测试，不经解码器）。
Uint8List _sizedPngPayload(int totalBytes, int seed) {
  assert(totalBytes >= 16);
  final Uint8List out = Uint8List(totalBytes);
  const List<int> header = <int>[
    0x89,
    0x50,
    0x4E,
    0x47,
    0x0D,
    0x0A,
    0x1A,
    0x0A,
  ];
  out.setRange(0, header.length, header);
  for (int i = header.length; i < totalBytes; i++) {
    out[i] = (seed + i) & 0xFF;
  }
  return out;
}

/// 读缓存直接抛异常的测试替身：验证加载异常会落到错误占位。
class _ThrowingImageCache implements LocalImageCache {
  @override
  Future<void> initialize() async {}

  @override
  Future<File?> getFile(ImageCacheKey key) async =>
      throw FileSystemException('disk unavailable');

  @override
  Future<File?> put(
    ImageCacheKey key,
    Uint8List bytes, {
    int? maxEntryBytes,
  }) async => null;

  @override
  Future<void> evict(ImageCacheKey key) async {}

  @override
  Future<void> clearAll() async {}

  @override
  Future<int> totalBytes() async => 0;

  @override
  Future<void> flush() async {}
}

/// 返回坏文件、淘汰时抛异常的测试替身：验证解码重试路径异常也有兜底。
class _RetryThrowingImageCache implements LocalImageCache {
  _RetryThrowingImageCache(this.file);

  final File file;
  int evictCalls = 0;

  @override
  Future<void> initialize() async {}

  @override
  Future<File?> getFile(ImageCacheKey key) async => file;

  @override
  Future<File?> put(
    ImageCacheKey key,
    Uint8List bytes, {
    int? maxEntryBytes,
  }) async => file;

  @override
  Future<void> evict(ImageCacheKey key) async {
    evictCalls++;
    throw FileSystemException('evict failed');
  }

  @override
  Future<void> clearAll() async {}

  @override
  Future<int> totalBytes() async => 0;

  @override
  Future<void> flush() async {}
}

void main() {
  late Directory tempDir;
  final List<DiskImageCache> openedCaches = <DiskImageCache>[];

  DiskImageCache openCache({
    Directory? rootDir,
    List<Directory> legacyCleanupDirs = const <Directory>[],
    int maxBytes = kDefaultImageCacheMaxBytes,
    DateTime Function()? now,
  }) {
    final DiskImageCache cache = DiskImageCache(
      rootDir: rootDir ?? tempDir,
      legacyCleanupDirs: legacyCleanupDirs,
      maxBytes: maxBytes,
      now: now,
      indexPersistDelay: Duration.zero,
    );
    openedCaches.add(cache);
    return cache;
  }

  setUp(() {
    tempDir = Directory.systemTemp.createTempSync('mondchat-image-cache-test-');
  });

  tearDown(() async {
    MediaImageStore.bind(const NoopImageCache());
    for (final DiskImageCache cache in openedCaches) {
      await cache.close();
    }
    openedCaches.clear();
    if (tempDir.existsSync()) {
      // Windows 上解码器或索引写偶尔仍持有句柄，短暂重试后留给系统清理。
      for (int i = 0; i < 5; i++) {
        try {
          tempDir.deleteSync(recursive: true);
          break;
        } on FileSystemException {
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
      }
    }
  });

  group('ImageCacheKey 生成规则', () {
    test('头像按 accountId + avatarKey 生成稳定哈希键，换头像后 key 变化', () {
      final String sha1 = 'a' * 64;
      final String sha2 = 'b' * 64;
      final ImageCacheKey k1 = ImageCacheKey.avatar(
        101,
        'avatars/101/$sha1.webp',
      );
      final ImageCacheKey k1Same = ImageCacheKey.avatar(
        101,
        'avatars/101/$sha1.webp',
      );
      final ImageCacheKey k2 = ImageCacheKey.avatar(
        101,
        'avatars/101/$sha2.webp',
      );
      final ImageCacheKey kOtherAccount = ImageCacheKey.avatar(
        102,
        'avatars/101/$sha1.webp',
      );

      expect(k1, k1Same);
      expect(k1, isNot(k2));
      expect(k1, isNot(kOtherAccount));
      expect(k1.category, ImageCacheCategory.avatars);
      expect(k1.fileName, matches(RegExp(r'^[0-9a-f]{64}\.bin$')));
      expect(k1.fileName.contains('/'), isFalse);
      expect(k1.fileName.contains('..'), isFalse);
    });

    test('表情支持 stickerId 与 objectKey+sha256，大小写归一化', () {
      const String uuid = '11111111-2222-3333-4444-555555555555';
      final ImageCacheKey k1 = ImageCacheKey.sticker(uuid);
      final ImageCacheKey k1Upper = ImageCacheKey.sticker(uuid.toUpperCase());
      expect(k1, k1Upper);
      expect(k1.category, ImageCacheCategory.stickers);

      final ImageCacheKey byObj1 = ImageCacheKey.sticker(
        uuid,
        objectKey: 'stickers/7/${'c' * 64}.webp',
        contentSha256: 'c' * 64,
      );
      final ImageCacheKey byObj2 = ImageCacheKey.sticker(
        '22222222-2222-3333-4444-555555555555',
        objectKey: 'stickers/7/${'c' * 64}.webp',
        contentSha256: 'C' * 64,
      );
      expect(byObj1, byObj2);
    });

    test('聊天图片只剥离明确的签名参数，通用参数保留为缓存键差异', () {
      final Uri signed1 = Uri.parse(
        'https://OSS.Example.com:443/chat/pic-1.webp?v=2&Expires=1700000000'
        '&OSSAccessKeyId=LTAI5tSecret&Signature=abc123'
        '&x-oss-security-token=jwt-secret#frag',
      );
      final Uri signed2 = Uri.parse(
        'https://oss.example.com/chat/pic-1.webp?Signature=xyz999'
        '&Expires=1800000000&OSSAccessKeyId=LTAI5tOther&v=2',
      );
      final Uri differentVersion = Uri.parse(
        'https://oss.example.com/chat/pic-1.webp?v=3&Signature=xyz999',
      );

      final String norm1 = normalizeImageCacheUrl(signed1);
      expect(norm1, 'https://oss.example.com/chat/pic-1.webp?v=2');
      expect(norm1, isNot(contains('Signature')));
      expect(norm1, isNot(contains('jwt-secret')));

      final ImageCacheKey k1 = ImageCacheKey.image(url: signed1);
      final ImageCacheKey k2 = ImageCacheKey.image(url: signed2);
      final ImageCacheKey k3 = ImageCacheKey.image(url: differentVersion);

      expect(k1, k2);
      expect(k1, isNot(k3));
      expect(k1.category, ImageCacheCategory.images);

      // 通用参数的语义不一定是鉴权，不能把不同变体折叠成同一个 key。
      for (final String param in <String>[
        'token',
        'policy',
        'exp',
        'sig',
        'sign',
      ]) {
        final ImageCacheKey first = ImageCacheKey.image(
          url: Uri.parse(
            'https://cdn.example.com/pic.webp?$param=variant-a&v=1',
          ),
        );
        final ImageCacheKey second = ImageCacheKey.image(
          url: Uri.parse(
            'https://cdn.example.com/pic.webp?$param=variant-b&v=1',
          ),
        );
        expect(first, isNot(second), reason: '$param 不应被当作鉴权参数剥离');
        expect(
          normalizeImageCacheUrl(
            Uri.parse('https://cdn.example.com/pic.webp?$param=variant-a&v=1'),
          ),
          contains('$param=variant-a'),
        );
      }

      // 优先使用内容 SHA-256，与 URL 变化解耦。
      final ImageCacheKey shaKey1 = ImageCacheKey.image(
        contentSha256: 'd' * 64,
        url: signed1,
      );
      final ImageCacheKey shaKey2 = ImageCacheKey.image(
        contentSha256: 'D' * 64,
        url: differentVersion,
      );
      expect(shaKey1, shaKey2);
    });
  });

  group('DiskImageCache 命中/未命中、原字节动图、LRU 与启动清理', () {
    test('按用途分目录持久化，重开实例命中，GIF/WebP 动图逐字节透传不重编码', () async {
      final DiskImageCache cache = openCache();
      final ImageCacheKey avatarKey = ImageCacheKey.avatar(
        1,
        'avatars/1/${'a' * 64}.webp',
      );
      final ImageCacheKey gifKey = ImageCacheKey.sticker(
        '11111111-2222-3333-4444-555555555555',
      );
      final ImageCacheKey webpKey = ImageCacheKey.image(
        contentSha256: 'e' * 64,
      );

      final Uint8List avatarBytes = _pngBytes();
      final Uint8List gifBytes = _animatedGifSample();
      final Uint8List webpBytes = _animatedWebpSample();

      expect(await cache.getFile(avatarKey), isNull);

      final File? fAvatar = await cache.put(avatarKey, avatarBytes);
      final File? fGif = await cache.put(gifKey, gifBytes);
      final File? fWebp = await cache.put(webpKey, webpBytes);
      await cache.flush();

      expect(fAvatar, isNotNull);
      expect(
        fAvatar!.path,
        contains('${Platform.pathSeparator}avatars${Platform.pathSeparator}'),
      );
      expect(
        fGif!.path,
        contains('${Platform.pathSeparator}stickers${Platform.pathSeparator}'),
      );
      expect(
        fWebp!.path,
        contains('${Platform.pathSeparator}images${Platform.pathSeparator}'),
      );

      // 重开新实例模拟应用重启：磁盘直接命中且动图字节完全一致。
      final DiskImageCache reopened = openCache();
      expect(
        await (await reopened.getFile(avatarKey))!.readAsBytes(),
        orderedEquals(avatarBytes),
      );
      expect(
        await (await reopened.getFile(gifKey))!.readAsBytes(),
        orderedEquals(gifBytes),
      );
      expect(
        await (await reopened.getFile(webpKey))!.readAsBytes(),
        orderedEquals(webpBytes),
      );
      expect(
        await reopened.totalBytes(),
        avatarBytes.length + gifBytes.length + webpBytes.length,
      );
    });

    test('容量超限时按 LRU 淘汰最久未访问条目，访问命中会刷新活跃度', () async {
      int clockMs = 1000;
      final DiskImageCache cache = openCache(
        maxBytes: 250,
        now: () => DateTime.fromMillisecondsSinceEpoch(clockMs, isUtc: true),
      );
      final ImageCacheKey k1 = ImageCacheKey.image(stableId: 'item-1');
      final ImageCacheKey k2 = ImageCacheKey.image(stableId: 'item-2');
      final ImageCacheKey k3 = ImageCacheKey.image(stableId: 'item-3');

      await cache.put(k1, _sizedPngPayload(100, 1));
      clockMs = 2000;
      await cache.put(k2, _sizedPngPayload(100, 2));
      expect(await cache.totalBytes(), 200);

      // 访问 k1，使 k2 变成最久未访问。
      clockMs = 3000;
      expect(await cache.getFile(k1), isNotNull);

      // 写入 k3（100 字节 -> 总计 300 > 250），应淘汰 k2 而保留 k1 与 k3。
      clockMs = 4000;
      await cache.put(k3, _sizedPngPayload(100, 3));

      expect(await cache.getFile(k2), isNull);
      expect(await cache.getFile(k1), isNotNull);
      expect(await cache.getFile(k3), isNotNull);
      expect(await cache.totalBytes(), 200);
    });

    test('启动时清理损坏文件、临时文件、旧目录，并在索引损坏或超限时自动修复裁剪', () async {
      final Directory legacyDir = Directory(
        '${tempDir.path}${Platform.pathSeparator}legacy_stickers',
      )..createSync(recursive: true);
      File('${legacyDir.path}${Platform.pathSeparator}old')
          .writeAsBytesSync(<int>[1, 2]);

      final Directory cacheRoot = Directory(
        '${tempDir.path}${Platform.pathSeparator}cache',
      );
      int clockMs = 1000;
      final DiskImageCache first = openCache(
        rootDir: cacheRoot,
        maxBytes: 1000,
        now: () => DateTime.fromMillisecondsSinceEpoch(clockMs, isUtc: true),
      );
      final ImageCacheKey oldKey = ImageCacheKey.image(stableId: 'old');
      final ImageCacheKey freshKey = ImageCacheKey.image(stableId: 'fresh');
      await first.put(oldKey, _sizedPngPayload(120, 1));
      clockMs = 5000;
      await first.put(freshKey, _sizedPngPayload(120, 2));
      await first.flush();

      // 模拟异常残留：临时文件、0 字节坏文件、非图片垃圾文件、损坏 index.json。
      final File orphanTmp = File(
        '${cacheRoot.path}${Platform.pathSeparator}images${Platform.pathSeparator}abc.bin.tmp.9',
      )..writeAsBytesSync(<int>[1, 2, 3]);
      final File emptyFile = File(
        '${cacheRoot.path}${Platform.pathSeparator}images${Platform.pathSeparator}${'0' * 64}.bin',
      )..writeAsBytesSync(const <int>[]);
      final File garbageFile = File(
        '${cacheRoot.path}${Platform.pathSeparator}avatars${Platform.pathSeparator}${'1' * 64}.bin',
      )..writeAsStringSync('<html>502 bad gateway</html>');
      final File rootIndexTmp = File(
        '${cacheRoot.path}${Platform.pathSeparator}index.json.tmp.9',
      )..writeAsStringSync('{}');
      File('${cacheRoot.path}${Platform.pathSeparator}index.json')
          .writeAsStringSync('{corrupted-json');

      // 修改 mtime 以便索引损坏重建后能区分新旧。
      final File oldDisk = File(
        '${cacheRoot.path}${Platform.pathSeparator}images${Platform.pathSeparator}${oldKey.fileName}',
      );
      final File freshDisk = File(
        '${cacheRoot.path}${Platform.pathSeparator}images${Platform.pathSeparator}${freshKey.fileName}',
      );
      oldDisk.setLastModifiedSync(DateTime.utc(2026, 1, 1));
      freshDisk.setLastModifiedSync(DateTime.utc(2026, 12, 1));

      // 用更小的 maxBytes 重启：应清理坏文件、旧目录，并淘汰 oldKey 保留 freshKey。
      final DiskImageCache restarted = openCache(
        rootDir: cacheRoot,
        legacyCleanupDirs: <Directory>[legacyDir],
        maxBytes: 150,
      );
      await restarted.initialize();

      expect(orphanTmp.existsSync(), isFalse);
      expect(emptyFile.existsSync(), isFalse);
      expect(garbageFile.existsSync(), isFalse);
      expect(rootIndexTmp.existsSync(), isFalse);
      expect(legacyDir.existsSync(), isFalse);
      expect(await restarted.getFile(oldKey), isNull);
      expect(await restarted.getFile(freshKey), isNotNull);
      expect(await restarted.totalBytes(), 120);
    });

    test('读取时发现磁盘文件损坏则自动淘汰并按未命中降级', () async {
      final DiskImageCache cache = openCache();
      final ImageCacheKey key = ImageCacheKey.sticker(
        '11111111-2222-3333-4444-555555555555',
      );
      final File? file = await cache.put(key, _pngBytes());
      expect(file, isNotNull);

      // 模拟外部破坏缓存文件内容。
      await file!.writeAsString('not-an-image');

      expect(await cache.getFile(key), isNull);
      expect(file.existsSync(), isFalse);
      expect(await cache.totalBytes(), 0);
    });

    test('启动对账后相同访问时间的 LRU 淘汰按文件名稳定排序', () async {
      final DiskImageCache first = openCache();
      final List<ImageCacheKey> keys = <ImageCacheKey>[
        ImageCacheKey.image(stableId: 'tie-1'),
        ImageCacheKey.image(stableId: 'tie-2'),
        ImageCacheKey.image(stableId: 'tie-3'),
      ];
      for (int i = 0; i < keys.length; i++) {
        await first.put(keys[i], _sizedPngPayload(100, i + 1));
      }
      await first.flush();

      // 三个文件同一 mtime 且索引丢失：对账只能从磁盘时间恢复访问序，必须再按文件名兜底。
      final DateTime sameTime = DateTime.utc(2026, 6, 1);
      final Directory imagesDir = Directory(
        '${tempDir.path}${Platform.pathSeparator}images',
      );
      for (final FileSystemEntity entity in imagesDir.listSync()) {
        if (entity is File) {
          entity.setLastModifiedSync(sameTime);
        }
      }
      final File indexFile = File(
        '${tempDir.path}${Platform.pathSeparator}index.json',
      );
      if (indexFile.existsSync()) {
        indexFile.deleteSync();
      }

      String storageId(ImageCacheKey key) =>
          '${key.category.dirName}/${key.fileName}';
      final List<ImageCacheKey> sorted = List<ImageCacheKey>.of(keys)
        ..sort(
          (ImageCacheKey a, ImageCacheKey b) =>
              storageId(a).compareTo(storageId(b)),
        );
      final ImageCacheKey kept = sorted.last;

      final DiskImageCache restarted = openCache(maxBytes: 150);
      await restarted.initialize();

      for (final ImageCacheKey key in keys) {
        expect(await restarted.getFile(key), key == kept ? isNotNull : isNull);
      }
      expect(await restarted.totalBytes(), 100);
    });

    test('单次 maxEntryBytes 只能收紧不能放宽缓存硬上限', () async {
      final DiskImageCache cache = DiskImageCache(
        rootDir: tempDir,
        maxEntryBytes: 100,
        indexPersistDelay: Duration.zero,
      );
      openedCaches.add(cache);

      final ImageCacheKey tooBig = ImageCacheKey.image(stableId: 'too-big');
      expect(
        await cache.put(tooBig, _sizedPngPayload(200, 1), maxEntryBytes: 4096),
        isNull,
      );
      expect(await cache.getFile(tooBig), isNull);

      final ImageCacheKey fits = ImageCacheKey.image(stableId: 'fits');
      expect(
        await cache.put(fits, _sizedPngPayload(80, 2), maxEntryBytes: 4096),
        isNotNull,
      );
      expect(await cache.getFile(fits), isNotNull);
    });
  });

  group('MediaImageStore 鉴权下载、并发去重、损坏自愈与 UI 集成', () {
    test('命中缓存不再发网络请求；并发同 key 只发一次；token 不落文件名和索引', () async {
      const String secretToken = 'super-secret-jwt-token-xyz';
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final Uint8List png = _pngBytes();
      int networkCalls = 0;
      String? seenAuth;

      final DiskImageCache disk = openCache();
      MediaSource.bind('http://mock.local', () => secretToken);
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          networkCalls++;
          seenAuth = req.headers['Authorization'];
          await Future<void>.delayed(const Duration(milliseconds: 20));
          return http.Response.bytes(png, 200);
        }),
      );

      // 并发 5 个读取同一表情：应合并为 1 次 HTTP 请求。
      final List<CachedImage?> results = await Future.wait(
        List<Future<CachedImage?>>.generate(
          5,
          (_) => MediaImageStore.fetchSticker(stickerId),
        ),
      );
      expect(networkCalls, 1);
      expect(seenAuth, 'Bearer $secretToken');
      for (final CachedImage? item in results) {
        expect(item?.file, isNotNull);
      }

      // 再次读取：直接命中磁盘，不发网络请求。
      final CachedImage? second = await MediaImageStore.fetchSticker(stickerId);
      expect(second?.file, isNotNull);
      expect(networkCalls, 1);

      // 确认 token 不出现在任何缓存文件路径或 index.json 中。
      await disk.flush();
      for (final FileSystemEntity e in tempDir.listSync(recursive: true)) {
        expect(e.path, isNot(contains(secretToken)));
        if (e is File && e.path.endsWith('index.json')) {
          expect(e.readAsStringSync(), isNot(contains(secretToken)));
        }
      }
    });

    test('缓存损坏时自动降级为未命中并重新拉取修复；非图片响应不写盘', () async {
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final Uint8List goodPng = _pngBytes(r: 10, g: 200, b: 80);
      int calls = 0;

      final DiskImageCache disk = openCache();
      MediaSource.bind('http://mock.local', () => 'jwt');
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          calls++;
          if (calls == 1) {
            // 网关返回 HTML 错误页，不能落盘。
            return http.Response('<html>error</html>', 200);
          }
          return http.Response.bytes(goodPng, 200);
        }),
      );

      expect(await MediaImageStore.fetchSticker(stickerId), isNull);
      expect(await disk.totalBytes(), 0);

      final CachedImage? fetched = await MediaImageStore.fetchSticker(
        stickerId,
      );
      expect(fetched?.file, isNotNull);
      expect(calls, 2);

      // 破坏已缓存文件，再次拉取应自动淘汰坏文件并重拉修复。
      await fetched!.file!.writeAsString('corrupted');
      final CachedImage? healed = await MediaImageStore.fetchSticker(stickerId);
      expect(healed?.file, isNotNull);
      expect(calls, 3);
      expect(await healed!.file!.readAsBytes(), orderedEquals(goodPng));
    });

    test('清空缓存后旧任务不得再把下载图片写回磁盘', () async {
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final DiskImageCache disk = openCache();
      final Completer<void> started = Completer<void>();
      final Completer<void> gate = Completer<void>();

      MediaSource.bind('http://mock.local', () => 'jwt');
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          started.complete();
          await gate.future;
          return http.Response.bytes(_pngBytes(), 200);
        }),
      );

      final Future<CachedImage?> pending = MediaImageStore.fetchSticker(
        stickerId,
      );
      await started.future;

      // 注销/清理缓存发生在下载完成之前：清空后旧任务不得落盘。
      await MediaImageStore.clearAll();
      gate.complete();

      expect(await pending, isNull);
      expect(await disk.totalBytes(), 0);
      expect(await disk.getFile(ImageCacheKey.sticker(stickerId)), isNull);
    });

    test('bind 换缓存后旧任务不得写入新缓存', () async {
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final DiskImageCache oldDisk = openCache();
      final Directory newDir = Directory.systemTemp.createTempSync(
        'mondchat-image-cache-bind-',
      );
      final DiskImageCache newDisk = DiskImageCache(
        rootDir: newDir,
        indexPersistDelay: Duration.zero,
      );
      openedCaches.add(newDisk);
      addTearDown(() {
        if (newDir.existsSync()) {
          newDir.deleteSync(recursive: true);
        }
      });

      final Completer<void> started = Completer<void>();
      final Completer<void> gate = Completer<void>();
      MediaSource.bind('http://mock.local', () => 'jwt');
      MediaImageStore.bind(
        oldDisk,
        client: MockClient((http.Request req) async {
          started.complete();
          await gate.future;
          return http.Response.bytes(_pngBytes(), 200);
        }),
      );

      final Future<CachedImage?> pending = MediaImageStore.fetchSticker(
        stickerId,
      );
      await started.future;
      MediaImageStore.bind(newDisk);
      gate.complete();

      expect(await pending, isNull);
      expect(await newDisk.totalBytes(), 0);
      expect(await oldDisk.totalBytes(), 0);
    });

    test('清空后旧任务完成不会移除同 key 的新任务，并发去重仍有效', () async {
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final DiskImageCache disk = openCache();
      final List<Completer<void>> gates = <Completer<void>>[
        Completer<void>(),
        Completer<void>(),
      ];
      final List<Completer<void>> started = <Completer<void>>[
        Completer<void>(),
        Completer<void>(),
      ];
      int calls = 0;

      MediaSource.bind('http://mock.local', () => 'jwt');
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          final int index = calls++;
          started[index].complete();
          await gates[index].future;
          return http.Response.bytes(_pngBytes(r: 20 + index * 20), 200);
        }),
      );

      final Future<CachedImage?> first = MediaImageStore.fetchSticker(
        stickerId,
      );
      await started[0].future;
      await MediaImageStore.clearAll();

      final Future<CachedImage?> second = MediaImageStore.fetchSticker(
        stickerId,
      );
      await started[1].future;
      expect(calls, 2);

      gates[0].complete();
      expect(await first, isNull);

      // 旧任务完成时不能按 key 误删新任务的在途记录：第三次读取必须复用第二次。
      final Future<CachedImage?> third = MediaImageStore.fetchSticker(
        stickerId,
      );
      expect(identical(second, third), isTrue);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(calls, 2);

      gates[1].complete();
      expect((await second)?.file, isNotNull);
      expect((await third)?.file, isNotNull);
      expect(await disk.totalBytes(), greaterThan(0));
    });

    testWidgets('内置头像零网络请求；上传头像落盘后二次渲染零网络；坏图降级不崩 UI', (
      WidgetTester tester,
    ) async {
      final DiskImageCache disk = DiskImageCache(
        rootDir: tempDir,
        indexPersistDelay: Duration.zero,
      );
      await tester.runAsync(() => disk.initialize());
      final String uploadedKey = 'avatars/42/${'f' * 64}.webp';
      final Uint8List avatarPng = _pngBytes();
      int avatarRequests = 0;

      // 交替推进真实 IO 与 FakeAsync 微任务队列，直到条件满足或达到轮次上限。
      Future<void> settleIo({
        Future<bool> Function()? until,
        int maxRounds = 40,
      }) async {
        for (int i = 0; i < maxRounds; i++) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 10)),
          );
          await tester.pump();
          if (until != null) {
            final bool done = await tester.runAsync(until) ?? false;
            if (done) {
              return;
            }
          }
        }
      }

      MediaSource.bind('http://mock.local', () => 'jwt');
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          if (req.url.path == '/api/accounts/42/avatar') {
            avatarRequests++;
            return http.Response.bytes(avatarPng, 200);
          }
          return http.Response('', 404);
        }),
      );

      // 1) 内置头像：直接用随包资源，0 次网络请求。
      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: const Scaffold(
            body: MoonAvatar(
              name: '阿月',
              seed: 1,
              avatar: 'avatars/builtin/human-1.webp',
            ),
          ),
        ),
      );
      await tester.pump();
      expect(avatarRequests, 0);

      // 2) 上传头像首次渲染：发 1 次网络请求并落盘。
      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: Scaffold(
            body: MoonAvatar(name: '阿月', seed: 42, avatar: uploadedKey),
          ),
        ),
      );
      await settleIo(until: () async => (await disk.totalBytes()) > 0);
      expect(avatarRequests, 1);
      final int cachedBytes =
          await tester.runAsync(() => disk.totalBytes()) ?? 0;
      expect(cachedBytes, avatarPng.length);

      // 3) 卸载后重新渲染同一头像：命中本地磁盘缓存，不发第二次网络请求。
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: Scaffold(
            body: MoonAvatar(name: '阿月', seed: 42, avatar: uploadedKey),
          ),
        ),
      );
      await settleIo(maxRounds: 10);
      expect(avatarRequests, 1);
      expect(tester.takeException(), isNull);
    });

    testWidgets('解码失败重试会重新下载并真正重新解码', (WidgetTester tester) async {
      const String stickerId = '11111111-2222-3333-4444-555555555555';
      final ImageCacheKey key = ImageCacheKey.sticker(stickerId);
      // 合法 PNG 头 + 垃圾字节：能通过磁盘文件校验，但解码必然失败。
      final Uint8List corrupt = Uint8List.fromList(<int>[
        0x89,
        0x50,
        0x4E,
        0x47,
        0x0D,
        0x0A,
        0x1A,
        0x0A,
        1,
        2,
        3,
        4,
        5,
        6,
        7,
        8,
      ]);
      final Directory stickersDir = Directory(
        '${tempDir.path}${Platform.pathSeparator}stickers',
      )..createSync(recursive: true);
      final File cachedFile = File(
        '${stickersDir.path}${Platform.pathSeparator}${key.fileName}',
      )..writeAsBytesSync(corrupt);
      final DiskImageCache disk = DiskImageCache(
        rootDir: tempDir,
        indexPersistDelay: Duration.zero,
      );
      await tester.runAsync(() => disk.initialize());

      final Uint8List good = _pngBytes(r: 30, g: 160, b: 90);
      int requests = 0;
      MediaSource.bind('http://mock.local', () => 'jwt');
      // 与 app.dart 相同：淘汰磁盘文件时同步清掉 Flutter 解码缓存，重试才能重新解码。
      MediaImageStore.bindImageCacheCallbacks(
        onEvictFile: (File file) =>
            PaintingBinding.instance.imageCache.evict(FileImage(file)),
        onClearMemoryCache: () => PaintingBinding.instance.imageCache.clear(),
      );
      addTearDown(() => PaintingBinding.instance.imageCache.clear());
      MediaImageStore.bind(
        disk,
        client: MockClient((http.Request req) async {
          requests++;
          return http.Response.bytes(good, 200);
        }),
      );

      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: Scaffold(
            body: StickerImage(
              stickerId: stickerId,
              size: 64,
              errorBuilder: (_) => const Text('failed'),
            ),
          ),
        ),
      );
      // 交替推进真实 IO 与帧，直到重试下载完成且错误占位已消失。
      bool retriedAndDecoded = false;
      for (int i = 0; i < 300; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 10)),
        );
        await tester.pump();
        if (requests == 1 && find.text('failed').evaluate().isEmpty) {
          retriedAndDecoded = true;
          break;
        }
      }

      // 第一次磁盘命中解码失败 -> 淘汰并下载一次；新文件必须真正重新解码。
      expect(retriedAndDecoded, isTrue);
      expect(requests, 1);
      expect(find.text('failed'), findsNothing);
      expect(tester.takeException(), isNull);
      expect(cachedFile.existsSync(), isTrue);
      expect(cachedFile.readAsBytesSync(), orderedEquals(good));
    });

    testWidgets('图片加载抛异常时落到错误占位且不产生未处理异常', (WidgetTester tester) async {
      MediaImageStore.bind(_ThrowingImageCache());

      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: Scaffold(
            body: StickerImage(
              stickerId: '11111111-2222-3333-4444-555555555555',
              size: 64,
              errorBuilder: (_) => const Text('failed'),
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();

      expect(find.text('failed'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('解码失败重试路径抛异常时保持错误占位而不是未处理异常', (WidgetTester tester) async {
      final Directory dir = Directory.systemTemp.createTempSync(
        'mondchat-retry-throw-test-',
      );
      addTearDown(() {
        if (dir.existsSync()) {
          dir.deleteSync(recursive: true);
        }
      });
      final File bad = File('${dir.path}${Platform.pathSeparator}bad.bin')
        ..writeAsBytesSync(<int>[
          0x89,
          0x50,
          0x4E,
          0x47,
          0x0D,
          0x0A,
          0x1A,
          0x0A,
          1,
          2,
          3,
          4,
          5,
          6,
          7,
          8,
        ]);
      final _RetryThrowingImageCache cache = _RetryThrowingImageCache(bad);
      MediaImageStore.bind(cache);

      await tester.pumpWidget(
        MaterialApp(
          theme: buildMoonTheme(Brightness.light),
          home: Scaffold(
            body: StickerImage(
              stickerId: '11111111-2222-3333-4444-555555555555',
              size: 64,
              errorBuilder: (_) => const Text('failed'),
            ),
          ),
        ),
      );
      for (int i = 0; i < 300 && cache.evictCalls == 0; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 10)),
        );
        await tester.pump();
      }
      await tester.pump();

      expect(cache.evictCalls, greaterThan(0));
      expect(find.text('failed'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    test('注销账号会清空图片缓存，退出登录保留图片缓存', () async {
      final DiskImageCache disk = openCache();
      final AppState state =
          AppState(
              api: ApiClient(
                baseUrl: 'http://mock.local',
                client: MockClient((http.Request req) async {
                  if (req.method == 'DELETE' &&
                      req.url.path == '/api/accounts/me') {
                    return http.Response('', 204);
                  }
                  return http.Response('{}', 404);
                }),
              ),
              imageCache: disk,
            )
            ..loginToken = 'jwt'
            ..identityToken = 'jwt'
            ..phase = AuthPhase.ready
            ..account = const Account(
              accountId: 1,
              type: 'human',
              displayName: '阿月',
            );
      addTearDown(state.dispose);

      const String stickerId = '11111111-2222-3333-4444-555555555555';
      await MediaImageStore.putSticker(stickerId, _pngBytes());
      expect(await state.imageCacheBytes(), greaterThan(0));

      // 退登保留本地图片缓存。
      state.logout();
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(await state.imageCacheBytes(), greaterThan(0));

      // 注销账号清空本地图片缓存。
      state
        ..loginToken = 'jwt'
        ..identityToken = 'jwt'
        ..phase = AuthPhase.ready
        ..account = const Account(
          accountId: 1,
          type: 'human',
          displayName: '阿月',
        );
      await state.deleteAccount(password: 'secret123');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(await state.imageCacheBytes(), 0);
    });
  });
}
