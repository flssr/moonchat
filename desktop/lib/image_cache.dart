import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider_windows/path_provider_windows.dart';

import 'api/json.dart';
import 'avatars.dart';
import 'state/timer_registry.dart';

/// 默认磁盘图片缓存上限：200 MB。
/// 依据：头像经本地压缩后通常 20–60 KB（上限 2 MB）、表情通常 30–300 KB（上限 1 MB），
/// 200 MB 可容纳数千张头像与数百张表情/聊天图，与 Discord/Slack 桌面端常见配额同级，
/// 同时避免微信式无上限膨胀。
const int kDefaultImageCacheMaxBytes = 200 * 1024 * 1024;

/// 单个缓存条目硬上限：20 MB（覆盖头像 2 MB、表情 1 MB 并为后续聊天图留余量）。
const int kDefaultImageCacheMaxEntryBytes = 20 * 1024 * 1024;

/// 缓存用途子目录：按类型隔离，便于排查、按类统计与后续分层策略。
enum ImageCacheCategory {
  avatars('avatars'),
  stickers('stickers'),
  images('images');

  const ImageCacheCategory(this.dirName);

  final String dirName;
}

/// 明确的短期签名 / 临时鉴权查询参数（小写比较）。
/// 只收 OSS/S3/CloudFront 这类有固定语义的签名参数；`token`、`policy`、`exp`、`sig`、`sign`
/// 等通用名字可能表示图片变体或业务参数，剥掉会把不同图片折叠成同一个缓存 key。
/// 规范化图片 URL 生成缓存 key 时剥离这些参数，确保预签名过期换新后仍命中同一份本地缓存，
/// 并且不把任何临时令牌带进缓存 key。
const Set<String> _transientUrlQueryParams = <String>{
  'ossaccesskeyid',
  'expires',
  'signature',
  'security-token',
  'x-oss-signature',
  'x-oss-expires',
  'x-oss-credential',
  'x-oss-date',
  'x-oss-security-token',
  'x-oss-signature-version',
  'x-oss-additional-headers',
  'x-amz-signature',
  'x-amz-expires',
  'x-amz-credential',
  'x-amz-date',
  'x-amz-security-token',
  'x-amz-algorithm',
  'x-amz-signedheaders',
  'key-pair-id',
};

/// 对任意图片 URL 做稳定归一化：去 fragment、域名小写、剥离默认端口与签名/鉴权查询参数、
/// 其余查询参数按字典序稳定排序。
String normalizeImageCacheUrl(Uri url) {
  final String scheme = url.scheme.toLowerCase();
  final String host = url.host.toLowerCase();
  final bool omitPort =
      !url.hasPort ||
      (scheme == 'http' && url.port == 80) ||
      (scheme == 'https' && url.port == 443);

  final Map<String, List<String>> stableParams = <String, List<String>>{};
  url.queryParametersAll.forEach((String k, List<String> values) {
    if (_transientUrlQueryParams.contains(k.toLowerCase())) {
      return;
    }
    final List<String> sorted = List<String>.of(values)..sort();
    stableParams[k] = sorted;
  });

  final List<String> sortedKeys = stableParams.keys.toList()..sort();
  final StringBuffer queryBuf = StringBuffer();
  for (final String k in sortedKeys) {
    for (final String v in stableParams[k]!) {
      if (queryBuf.isNotEmpty) {
        queryBuf.write('&');
      }
      queryBuf
        ..write(Uri.encodeQueryComponent(k))
        ..write('=')
        ..write(Uri.encodeQueryComponent(v));
    }
  }

  final StringBuffer out = StringBuffer();
  if (scheme.isNotEmpty) {
    out
      ..write(scheme)
      ..write('://');
  }
  if (host.isNotEmpty) {
    out.write(host);
    if (!omitPort) {
      out
        ..write(':')
        ..write(url.port);
    }
  }
  out.write(url.path.isEmpty ? '/' : url.path);
  if (queryBuf.isNotEmpty) {
    out
      ..write('?')
      ..write(queryBuf);
  }
  return out.toString();
}

/// 磁盘缓存键：只存用途子目录 + 逻辑标识的 SHA-256 哈希文件名（`.bin`），
/// 规避路径穿越、Windows 非法字符、超长路径，且不把 token 或原始 URL 暴露到文件名。
class ImageCacheKey {
  const ImageCacheKey._({required this.category, required this.fileName});

  factory ImageCacheKey._fromLogical(
    ImageCacheCategory category,
    String logicalKey,
  ) {
    final String digest = sha256.convert(utf8.encode(logicalKey)).toString();
    return ImageCacheKey._(category: category, fileName: '$digest.bin');
  }

  /// 头像：按 `accountId + avatarKey` 构造稳定 key；用户换头像后 `avatarKey` 变化自动未命中。
  factory ImageCacheKey.avatar(int accountId, String avatarKey) =>
      ImageCacheKey._fromLogical(
        ImageCacheCategory.avatars,
        'avatar:$accountId:${avatarKey.trim()}',
      );

  /// 表情：优先支持不可变的 `objectKey + contentSha256`（当调用方同时持有二者时），
  /// 默认使用服务端不可变 UUID `stickerId`（确保表情面板与 `[sticker:uuid]` 气泡命中同一份缓存）。
  factory ImageCacheKey.sticker(
    String stickerId, {
    String? objectKey,
    String? contentSha256,
  }) {
    final String obj = objectKey?.trim() ?? '';
    final String sha = contentSha256?.trim().toLowerCase() ?? '';
    if (obj.isNotEmpty && sha.isNotEmpty) {
      return ImageCacheKey._fromLogical(
        ImageCacheCategory.stickers,
        'sticker-obj:$obj:$sha',
      );
    }
    return ImageCacheKey._fromLogical(
      ImageCacheCategory.stickers,
      'sticker:${stickerId.trim().toLowerCase()}',
    );
  }

  /// 通用/聊天图片：优先内容 SHA-256，其次稳定业务 ID，最后用去签名归一化后的 URL。
  factory ImageCacheKey.image({
    String? contentSha256,
    String? stableId,
    Uri? url,
  }) {
    final String sha = contentSha256?.trim().toLowerCase() ?? '';
    if (sha.isNotEmpty) {
      return ImageCacheKey._fromLogical(
        ImageCacheCategory.images,
        'img-sha:$sha',
      );
    }
    final String id = stableId?.trim() ?? '';
    if (id.isNotEmpty) {
      return ImageCacheKey._fromLogical(
        ImageCacheCategory.images,
        'img-id:$id',
      );
    }
    if (url != null) {
      return ImageCacheKey._fromLogical(
        ImageCacheCategory.images,
        'img-url:${normalizeImageCacheUrl(url)}',
      );
    }
    throw ArgumentError(
      'ImageCacheKey.image 需要 contentSha256、stableId 或 url 之一',
    );
  }

  final ImageCacheCategory category;
  final String fileName;

  /// 索引与并发去重使用的规范相对键，例如 `avatars/<sha256>.bin`。
  String get storageId => '${category.dirName}/$fileName';

  @override
  bool operator ==(Object other) =>
      other is ImageCacheKey &&
      other.category == category &&
      other.fileName == fileName;

  @override
  int get hashCode => Object.hash(category, fileName);

  @override
  String toString() => 'ImageCacheKey($storageId)';
}

/// 快速魔数校验：识别常见静态与动图格式（JPEG/PNG/GIF/WebP/BMP/ICO），
/// 防止网关 HTML 错误页、空文件或截断头污染磁盘缓存；动图原字节校验后直接透传不重编码。
bool isValidImageHeader(Uint8List bytes) {
  if (bytes.length < 2) {
    return false;
  }
  // JPEG: FF D8 FF
  if (bytes.length >= 3 &&
      bytes[0] == 0xFF &&
      bytes[1] == 0xD8 &&
      bytes[2] == 0xFF) {
    return true;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes.length >= 8 &&
      bytes[0] == 0x89 &&
      bytes[1] == 0x50 &&
      bytes[2] == 0x4E &&
      bytes[3] == 0x47 &&
      bytes[4] == 0x0D &&
      bytes[5] == 0x0A &&
      bytes[6] == 0x1A &&
      bytes[7] == 0x0A) {
    return true;
  }
  // GIF87a / GIF89a
  if (bytes.length >= 6 &&
      bytes[0] == 0x47 &&
      bytes[1] == 0x49 &&
      bytes[2] == 0x46 &&
      bytes[3] == 0x38 &&
      (bytes[4] == 0x37 || bytes[4] == 0x39) &&
      bytes[5] == 0x61) {
    return true;
  }
  // WebP（含静态与动图）: RIFF....WEBP
  if (bytes.length >= 12 &&
      bytes[0] == 0x52 &&
      bytes[1] == 0x49 &&
      bytes[2] == 0x46 &&
      bytes[3] == 0x46 &&
      bytes[8] == 0x57 &&
      bytes[9] == 0x45 &&
      bytes[10] == 0x42 &&
      bytes[11] == 0x50) {
    return true;
  }
  // BMP: BM
  if (bytes[0] == 0x42 && bytes[1] == 0x4D) {
    return true;
  }
  // ICO: 00 00 01 00
  if (bytes.length >= 4 &&
      bytes[0] == 0x00 &&
      bytes[1] == 0x00 &&
      bytes[2] == 0x01 &&
      bytes[3] == 0x00) {
    return true;
  }
  return false;
}

/// 缓存命中的渲染来源：优先使用磁盘 [file]（配合 `FileImage` 复用 Flutter L1 内存缓存且避免 UI 线程读盘）；
/// 仅当磁盘不可用或测试使用无盘缓存时回退到 [bytes]。
class CachedImage {
  const CachedImage.file(this.file) : bytes = null;
  const CachedImage.memory(this.bytes) : file = null;

  final File? file;
  final Uint8List? bytes;
}

/// 持久化本地图片缓存接口：所有 I/O 异步执行，不阻塞 UI 线程。
abstract interface class LocalImageCache {
  Future<void> initialize();
  Future<File?> getFile(ImageCacheKey key);
  Future<File?> put(ImageCacheKey key, Uint8List bytes, {int? maxEntryBytes});
  Future<void> evict(ImageCacheKey key);
  Future<void> clearAll();
  Future<int> totalBytes();
  Future<void> flush();
}

/// 测试或无盘环境使用的空实现。
class NoopImageCache implements LocalImageCache {
  const NoopImageCache();

  @override
  Future<void> initialize() async {}

  @override
  Future<File?> getFile(ImageCacheKey key) async => null;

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

class _CacheEntry {
  _CacheEntry({
    required this.storageId,
    required this.sizeBytes,
    required this.lastAccessedMs,
    required this.accessSeq,
  });

  final String storageId;
  int sizeBytes;
  int lastAccessedMs;
  int accessSeq;

  Map<String, Object> toJson() => <String, Object>{
    'size': sizeBytes,
    'atime': lastAccessedMs,
  };
}

/// 基于平台缓存目录（`path_provider`）的持久化磁盘图片缓存：
/// - 目录划分：`<cacheRoot>/avatars/`、`<cacheRoot>/stickers/`、`<cacheRoot>/images/` 与 `index.json`
/// - 写入使用临时文件原子替换，原字节落盘（动图 GIF/WebP 不重编码）
/// - 容量上限 + LRU 淘汰 + 启动扫描清理孤儿/损坏文件
/// - 损坏或读盘异常自动淘汰并按未命中降级，不抛异常到 UI
class DiskImageCache implements LocalImageCache {
  DiskImageCache({
    Directory? rootDir,
    this.resolveRootDir,
    this.fallbackRootDir,
    this.legacyCleanupDirs = const <Directory>[],
    this.maxBytes = kDefaultImageCacheMaxBytes,
    this.maxEntryBytes = kDefaultImageCacheMaxEntryBytes,
    DateTime Function()? now,
    this.indexPersistDelay = const Duration(milliseconds: 400),
    this.onEvictFile,
  }) : _explicitRootDir = rootDir,
       _now = now ?? DateTime.now;

  final Directory? _explicitRootDir;
  final Future<Directory?> Function()? resolveRootDir;

  /// 标准缓存目录都不可写时的兜底（受限令牌、便携启动等），最后才试；
  /// 传应用自己的数据目录即可，避免缓存静默失效后退化成每次重新下载。
  final Future<Directory?> Function()? fallbackRootDir;
  final List<Directory> legacyCleanupDirs;
  final int maxBytes;
  final int maxEntryBytes;
  final DateTime Function() _now;
  final Duration indexPersistDelay;

  /// 文件被淘汰或覆盖时通知上层从 Flutter `ImageCache` 移除旧解码结果。
  void Function(File file)? onEvictFile;

  Directory? _rootDir;
  Future<void>? _initFuture;
  final Map<String, _CacheEntry> _entries = <String, _CacheEntry>{};
  int _totalBytes = 0;
  int _accessSeq = 0;
  int _tmpSeq = 0;
  final TimerRegistry _persistTimers = TimerRegistry();
  bool _indexDirty = false;
  Future<void> _writeChain = Future<void>.value();

  static const String _indexPersistTimerKey = 'index_persist';
  static const String _indexFileName = 'index.json';
  static final RegExp _validFileName = RegExp(r'^[0-9a-f]{64}\.bin$');

  @override
  Future<void> initialize() => _initFuture ??= _doInitialize();

  Future<void> _doInitialize() async {
    try {
      final Directory? root = await _pickWritableRoot();
      if (root == null) {
        return;
      }
      _rootDir = root;
      for (final ImageCacheCategory cat in ImageCacheCategory.values) {
        await _categoryDir(root, cat).create(recursive: true);
      }
      await _cleanupRootTempFiles(root);
      await _reconcileOnStartup(root);
      await _cleanupLegacyDirs();
    } catch (_) {
      // 缓存目录初始化失败时不阻断应用，退化为无缓存直拉。
      _rootDir = null;
      _entries.clear();
      _totalBytes = 0;
    }
  }

  Future<Directory?> _pickWritableRoot() async {
    final Directory? explicit = _explicitRootDir;
    if (explicit != null) {
      return await _probeDir(explicit) ? explicit : null;
    }
    if (resolveRootDir != null) {
      final Directory? custom = await resolveRootDir!();
      if (custom != null && await _probeDir(custom)) {
        return custom;
      }
    }
    try {
      // 只取 Windows 实现：聚合包 path_provider 会同时解析 Android 实现，
      // 后者把 jni FFI 插件带进 Windows 原生构建并要求 JDK。
      final String? platformCache = await PathProviderWindows()
          .getApplicationCachePath();
      if (platformCache != null) {
        final Directory candidate = Directory(
          '$platformCache${Platform.pathSeparator}image_cache',
        );
        if (await _probeDir(candidate)) {
          return candidate;
        }
      }
    } catch (_) {
      // 无平台通道（如纯 Dart 单元测试）时走环境变量兜底。
    }

    for (final Directory fallback in _envFallbackRoots()) {
      if (await _probeDir(fallback)) {
        return fallback;
      }
    }

    if (fallbackRootDir != null) {
      try {
        final Directory? fallback = await fallbackRootDir!();
        if (fallback != null && await _probeDir(fallback)) {
          return fallback;
        }
      } catch (_) {
        // 兜底路径本身不可用时维持无缓存，不阻断启动。
      }
    }
    return null;
  }

  static List<Directory> _envFallbackRoots() {
    final String sep = Platform.pathSeparator;
    final List<Directory> list = <Directory>[];
    if (Platform.isWindows) {
      final String localAppData = Platform.environment['LOCALAPPDATA'] ?? '';
      if (localAppData.isNotEmpty) {
        list.add(Directory('$localAppData${sep}MondChat${sep}image_cache'));
      }
      final String appData = Platform.environment['APPDATA'] ?? '';
      if (appData.isNotEmpty) {
        list.add(Directory('$appData${sep}MondChat${sep}image_cache'));
      }
    } else if (Platform.isMacOS) {
      final String home = Platform.environment['HOME'] ?? '';
      if (home.isNotEmpty) {
        list.add(Directory('$home/Library/Caches/MondChat/image_cache'));
      }
    } else {
      final String xdg = Platform.environment['XDG_CACHE_HOME'] ?? '';
      final String home = Platform.environment['HOME'] ?? '';
      if (xdg.isNotEmpty) {
        list.add(Directory('$xdg/mondchat/image_cache'));
      } else if (home.isNotEmpty) {
        list.add(Directory('$home/.cache/mondchat/image_cache'));
      }
    }
    return list;
  }

  static Future<bool> _probeDir(Directory dir) async {
    try {
      await dir.create(recursive: true);
      final File probe = File(
        '${dir.path}${Platform.pathSeparator}.cache-probe',
      );
      await probe.writeAsBytes(const <int>[], flush: false);
      await probe.delete();
      return true;
    } catch (_) {
      return false;
    }
  }

  Directory _categoryDir(Directory root, ImageCacheCategory category) =>
      Directory('${root.path}${Platform.pathSeparator}${category.dirName}');

  File _fileFor(Directory root, ImageCacheKey key) => File(
    '${root.path}${Platform.pathSeparator}${key.category.dirName}'
    '${Platform.pathSeparator}${key.fileName}',
  );

  File? _fileForStorageId(Directory root, String storageId) {
    final int slash = storageId.indexOf('/');
    if (slash <= 0 || slash >= storageId.length - 1) {
      return null;
    }
    final String dirName = storageId.substring(0, slash);
    final String fileName = storageId.substring(slash + 1);
    if (!_validFileName.hasMatch(fileName)) {
      return null;
    }
    final bool knownCategory = ImageCacheCategory.values.any(
      (ImageCacheCategory c) => c.dirName == dirName,
    );
    if (!knownCategory) {
      return null;
    }
    return File(
      '${root.path}${Platform.pathSeparator}$dirName'
      '${Platform.pathSeparator}$fileName',
    );
  }

  /// 清理上次写索引中途退出留下的根目录临时文件（分类目录里的 `.tmp.*` 由对账扫描处理）。
  Future<void> _cleanupRootTempFiles(Directory root) async {
    try {
      await for (final FileSystemEntity entity in root.list(
        followLinks: false,
      )) {
        if (entity is File &&
            _baseName(entity.path).startsWith('$_indexFileName.tmp.')) {
          await _safeDelete(entity);
        }
      }
    } catch (_) {
      // 根目录无法枚举时不影响分类目录对账。
    }
  }

  /// 启动对账：加载索引（损坏则忽略并按磁盘重建）、清临时文件与坏文件、按上限做 LRU 淘汰。
  Future<void> _reconcileOnStartup(Directory root) async {
    final Map<String, int> savedAtimes = await _readSavedAtimes(root);
    _entries.clear();
    _totalBytes = 0;

    bool changed = false;
    for (final ImageCacheCategory cat in ImageCacheCategory.values) {
      final Directory dir = _categoryDir(root, cat);
      if (!await dir.exists()) {
        continue;
      }
      await for (final FileSystemEntity entity in dir.list(
        followLinks: false,
      )) {
        if (entity is! File) {
          continue;
        }
        final String name = _baseName(entity.path);
        if (name.contains('.tmp.') || !_validFileName.hasMatch(name)) {
          await _safeDelete(entity);
          changed = true;
          continue;
        }
        final int? validSize = await _validateDiskFile(entity);
        if (validSize == null) {
          await _safeDelete(entity);
          changed = true;
          continue;
        }
        final String storageId = '${cat.dirName}/$name';
        int atime;
        if (savedAtimes.containsKey(storageId)) {
          atime = savedAtimes[storageId]!;
        } else {
          final FileStat stat = await entity.stat();
          atime = stat.modified.toUtc().millisecondsSinceEpoch;
          changed = true;
        }
        _entries[storageId] = _CacheEntry(
          storageId: storageId,
          sizeBytes: validSize,
          lastAccessedMs: atime,
          // 启动对账没有真实访问顺序；相同时间戳的条目在淘汰时按文件名稳定排序。
          accessSeq: 0,
        );
        _totalBytes += validSize;
      }
    }

    if (savedAtimes.length != _entries.length) {
      changed = true;
    }

    final bool evicted = await _evictIfNeeded(root);
    if (changed || evicted) {
      await _persistIndexNow(root);
    }
  }

  Future<Map<String, int>> _readSavedAtimes(Directory root) async {
    final File indexFile = File(
      '${root.path}${Platform.pathSeparator}$_indexFileName',
    );
    try {
      if (!await indexFile.exists()) {
        return <String, int>{};
      }
      final JsonMap? raw = asJsonMap(
        jsonDecode(await indexFile.readAsString()),
      );
      final JsonMap? items = raw == null ? null : asJsonMap(raw['entries']);
      if (items == null) {
        return <String, int>{};
      }
      final Map<String, int> out = <String, int>{};
      items.forEach((String id, Object? value) {
        final JsonMap? entry = asJsonMap(value);
        final Object? atime = entry?['atime'];
        if (atime is int) {
          out[id] = atime;
        }
      });
      return out;
    } catch (_) {
      // 索引损坏时自动忽略，由磁盘实际文件重建。
      return <String, int>{};
    }
  }

  Future<void> _cleanupLegacyDirs() async {
    for (final Directory legacy in legacyCleanupDirs) {
      try {
        if (await legacy.exists()) {
          await legacy.delete(recursive: true);
        }
      } catch (_) {
        // 旧目录清理失败不影响主流程。
      }
    }
  }

  /// 校验磁盘文件存在、大小合法且前 12 字节符合图片魔数；不合法返回 null。
  Future<int?> _validateDiskFile(File file, {int? limitBytes}) async {
    final int cap = limitBytes ?? maxEntryBytes;
    RandomAccessFile? raf;
    try {
      final FileStat stat = await file.stat();
      if (stat.type != FileSystemEntityType.file ||
          stat.size <= 0 ||
          stat.size > cap) {
        return null;
      }
      raf = await file.open(mode: FileMode.read);
      final Uint8List header = await raf.read(12);
      if (!isValidImageHeader(header)) {
        return null;
      }
      return stat.size;
    } catch (_) {
      return null;
    } finally {
      try {
        await raf?.close();
      } catch (_) {}
    }
  }

  @override
  Future<File?> getFile(ImageCacheKey key) async {
    await initialize();
    final Directory? root = _rootDir;
    if (root == null) {
      return null;
    }
    // 与 put/evict/clearAll 共用同一条写队列：读校验不会撞上半写文件，也不会与淘汰互相误删。
    return _enqueue<File?>(() async {
      final File file = _fileFor(root, key);
      final int? size = await _validateDiskFile(file);
      if (size == null) {
        // 文件不存在或已损坏：清理残留与索引，按未命中处理。
        await _removeCorrupted(root, key, file);
        return null;
      }

      final int nowMs = _now().toUtc().millisecondsSinceEpoch;
      final _CacheEntry? existing = _entries[key.storageId];
      if (existing != null) {
        _totalBytes += size - existing.sizeBytes;
        existing.sizeBytes = size;
        existing.lastAccessedMs = nowMs;
        existing.accessSeq = ++_accessSeq;
      } else {
        _entries[key.storageId] = _CacheEntry(
          storageId: key.storageId,
          sizeBytes: size,
          lastAccessedMs: nowMs,
          accessSeq: ++_accessSeq,
        );
        _totalBytes += size;
      }
      _scheduleIndexPersist(root);
      return file;
    });
  }

  Future<void> _removeCorrupted(
    Directory root,
    ImageCacheKey key,
    File file,
  ) async {
    final _CacheEntry? removed = _entries.remove(key.storageId);
    if (removed != null) {
      _totalBytes = (_totalBytes - removed.sizeBytes).clamp(0, 1 << 62);
      _scheduleIndexPersist(root);
    }
    onEvictFile?.call(file);
    await _safeDelete(file);
  }

  @override
  Future<File?> put(
    ImageCacheKey key,
    Uint8List bytes, {
    int? maxEntryBytes,
  }) async {
    await initialize();
    final Directory? root = _rootDir;
    if (root == null) {
      return null;
    }
    final int limit =
        maxEntryBytes == null || maxEntryBytes > this.maxEntryBytes
        ? this.maxEntryBytes
        : maxEntryBytes;
    if (bytes.isEmpty || bytes.length > limit || !isValidImageHeader(bytes)) {
      return null;
    }

    return _enqueue<File?>(() async {
      final File target = _fileFor(root, key);
      final File tmp = File('${target.path}.tmp.${++_tmpSeq}');
      try {
        await target.parent.create(recursive: true);
        await tmp.writeAsBytes(bytes, flush: true);
        onEvictFile?.call(target);
        try {
          await tmp.rename(target.path);
        } on FileSystemException {
          // Windows 偶发目标文件短锁时回退到直接写并删临时文件。
          await target.writeAsBytes(bytes, flush: true);
          await _safeDelete(tmp);
        }
      } catch (_) {
        await _safeDelete(tmp);
        return null;
      }

      final int nowMs = _now().toUtc().millisecondsSinceEpoch;
      final _CacheEntry? prev = _entries[key.storageId];
      if (prev != null) {
        _totalBytes -= prev.sizeBytes;
      }
      _entries[key.storageId] = _CacheEntry(
        storageId: key.storageId,
        sizeBytes: bytes.length,
        lastAccessedMs: nowMs,
        accessSeq: ++_accessSeq,
      );
      _totalBytes += bytes.length;

      await _evictIfNeeded(root, protectId: key.storageId);
      _scheduleIndexPersist(root);
      return target;
    });
  }

  @override
  Future<void> evict(ImageCacheKey key) async {
    await initialize();
    final Directory? root = _rootDir;
    if (root == null) {
      return;
    }
    await _enqueue<void>(() async {
      final File file = _fileFor(root, key);
      final _CacheEntry? removed = _entries.remove(key.storageId);
      if (removed != null) {
        _totalBytes = (_totalBytes - removed.sizeBytes).clamp(0, 1 << 62);
      }
      onEvictFile?.call(file);
      await _safeDelete(file);
      _scheduleIndexPersist(root);
    });
  }

  @override
  Future<void> clearAll() async {
    await initialize();
    final Directory? root = _rootDir;
    if (root == null) {
      return;
    }
    await _enqueue<void>(() async {
      _persistTimers.cancel(_indexPersistTimerKey);
      _indexDirty = false;
      for (final String storageId in _entries.keys) {
        final File? file = _fileForStorageId(root, storageId);
        if (file != null) {
          onEvictFile?.call(file);
        }
      }
      _entries.clear();
      _totalBytes = 0;
      for (final ImageCacheCategory cat in ImageCacheCategory.values) {
        final Directory dir = _categoryDir(root, cat);
        try {
          if (await dir.exists()) {
            await dir.delete(recursive: true);
          }
          await dir.create(recursive: true);
        } catch (_) {}
      }
      await _safeDelete(
        File('${root.path}${Platform.pathSeparator}$_indexFileName'),
      );
    });
  }

  @override
  Future<int> totalBytes() async {
    await initialize();
    return _totalBytes;
  }

  @override
  Future<void> flush() async {
    await initialize();
    final Directory? root = _rootDir;
    if (root == null) {
      return;
    }
    await _enqueue<void>(() async {
      _persistTimers.cancel(_indexPersistTimerKey);
      if (_indexDirty) {
        await _persistIndexNow(root);
      }
    });
  }

  /// 结束当前正在排队的磁盘写操作并刷盘，便于测试或退出时安全释放文件句柄。
  Future<void> close() async {
    _persistTimers.cancel(_indexPersistTimerKey);
    if (_rootDir != null) {
      await flush();
    } else {
      await _writeChain;
    }
  }

  /// LRU 淘汰：按 `(lastAccessedMs, accessSeq, storageId)` 从旧到新删除，直到总容量 ≤ `maxBytes`。
  /// 时间戳与访问序号都相同时用文件名兜底，避免按文件系统枚举顺序淘汰导致跨重启结果不稳定。
  Future<bool> _evictIfNeeded(Directory root, {String? protectId}) async {
    if (_totalBytes <= maxBytes) {
      return false;
    }
    final List<_CacheEntry> candidates =
        _entries.values
            .where((_CacheEntry e) => e.storageId != protectId)
            .toList()
          ..sort((_CacheEntry a, _CacheEntry b) {
            final int byTime = a.lastAccessedMs.compareTo(b.lastAccessedMs);
            if (byTime != 0) {
              return byTime;
            }
            final int bySeq = a.accessSeq.compareTo(b.accessSeq);
            return bySeq != 0 ? bySeq : a.storageId.compareTo(b.storageId);
          });

    bool evicted = false;
    for (final _CacheEntry entry in candidates) {
      if (_totalBytes <= maxBytes) {
        break;
      }
      _entries.remove(entry.storageId);
      _totalBytes = (_totalBytes - entry.sizeBytes).clamp(0, 1 << 62);
      final File? file = _fileForStorageId(root, entry.storageId);
      if (file != null) {
        onEvictFile?.call(file);
        await _safeDelete(file);
      }
      evicted = true;
    }
    return evicted;
  }

  void _scheduleIndexPersist(Directory root) {
    _indexDirty = true;
    if (indexPersistDelay <= Duration.zero) {
      unawaited(_enqueue<void>(() => _persistIndexNow(root)));
      return;
    }
    _persistTimers.schedule(_indexPersistTimerKey, indexPersistDelay, () {
      unawaited(_enqueue<void>(() => _persistIndexNow(root)));
    });
  }

  Future<void> _persistIndexNow(Directory root) async {
    _indexDirty = false;
    final File indexFile = File(
      '${root.path}${Platform.pathSeparator}$_indexFileName',
    );
    final File tmp = File('${indexFile.path}.tmp.${++_tmpSeq}');
    final Map<String, Object> payload = <String, Object>{
      'version': 1,
      'entries': _entries.map(
        (String k, _CacheEntry v) => MapEntry<String, Object>(k, v.toJson()),
      ),
    };
    try {
      await root.create(recursive: true);
      await tmp.writeAsString(jsonEncode(payload), flush: true);
      try {
        await tmp.rename(indexFile.path);
      } on FileSystemException {
        await indexFile.writeAsString(jsonEncode(payload), flush: true);
        await _safeDelete(tmp);
      }
    } catch (_) {
      await _safeDelete(tmp);
    }
  }

  Future<T> _enqueue<T>(Future<T> Function() action) {
    final Completer<T> completer = Completer<T>();
    _writeChain = _writeChain.then((_) async {
      try {
        completer.complete(await action());
      } catch (e, st) {
        completer.completeError(e, st);
      }
    });
    return completer.future;
  }

  static Future<void> _safeDelete(File file) async {
    try {
      if (await file.exists()) {
        await file.delete();
      }
    } catch (_) {}
  }

  static String _baseName(String path) {
    final int idx = path.lastIndexOf(Platform.pathSeparator);
    final int alt = path.lastIndexOf('/');
    final int split = idx > alt ? idx : alt;
    return split < 0 ? path : path.substring(split + 1);
  }
}

/// 统一的图片读取与持久化入口（头像、表情、聊天图共用）：
/// 1. 异步查本地磁盘缓存，命中直接返回 `File`（不发网络请求）
/// 2. 同 key 并发请求去重（多处气泡/头像同时渲染只发一次 HTTP）
/// 3. 鉴权下载经 `MediaSource.headers` 携带登录态，先原子落盘再交给 UI，token 不落文件名与日志
/// 4. 磁盘不可用或测试无盘时提供有界内存兜底（保持 `Uint8List` 引用稳定以复用 Flutter `ImageCache`）
class MediaImageStore {
  MediaImageStore._();

  static LocalImageCache _cache = const NoopImageCache();
  static http.Client? _client;
  static void Function(File file)? _onEvictFile;
  static void Function()? _onClearMemoryCache;

  static final Map<String, Future<CachedImage?>> _inFlight =
      <String, Future<CachedImage?>>{};

  /// 缓存代：`bind` 与 `clearAll` 都会推进。旧代任务即使下载完成，也不得再写盘或写内存兜底。
  static int _generation = 0;

  /// 串行化缓存写入与清空：`clearAll` 与旧任务写盘按同一顺序执行，
  /// 旧任务要么先写完被清掉，要么排到清空之后因代已过期而跳过。
  static Future<void> _writeBarrier = Future<void>.value();

  /// 仅当磁盘缓存返回 null（例如 `NoopImageCache` 或只读环境）时使用的有界内存兜底。
  static const int _memoryFallbackMaxEntries = 64;
  static final Map<String, Uint8List> _memoryFallback = <String, Uint8List>{};

  static void bind(LocalImageCache cache, {http.Client? client}) {
    _cache = cache;
    _client = client;
    _generation++;
    _inFlight.clear();
    _memoryFallback.clear();
    // 换缓存后旧队列不再有意义；旧代任务的写动作会因代过期直接跳过。
    _writeBarrier = Future<void>.value();
    if (cache is DiskImageCache && _onEvictFile != null) {
      cache.onEvictFile = _onEvictFile;
    }
  }

  /// 由 UI 层注册 Flutter `ImageCache` 的淘汰回调，避免纯 Dart 单测依赖 `PaintingBinding`。
  static void bindImageCacheCallbacks({
    required void Function(File file) onEvictFile,
    required void Function() onClearMemoryCache,
  }) {
    _onEvictFile = onEvictFile;
    _onClearMemoryCache = onClearMemoryCache;
    final LocalImageCache current = _cache;
    if (current is DiskImageCache) {
      current.onEvictFile = onEvictFile;
    }
  }

  /// 读取用户上传头像：按 `accountId + avatarKey` 查缓存，未命中走鉴权代理拉取并落盘。
  static Future<CachedImage?> fetchAvatar(int accountId, String avatarKey) {
    final ImageCacheKey key = ImageCacheKey.avatar(accountId, avatarKey);
    return _fetch(
      key: key,
      urlBuilder: () => MediaSource.avatarUrl(accountId, avatarKey),
      authenticated: true,
      maxBytes: kAvatarMaxBytes,
    );
  }

  /// 读取表情图片：按 `stickerId` 查缓存，未命中走鉴权代理拉取并落盘（动图原字节保存）。
  static Future<CachedImage?> fetchSticker(String stickerId) {
    final ImageCacheKey key = ImageCacheKey.sticker(stickerId);
    return _fetch(
      key: key,
      urlBuilder: () => MediaSource.stickerUrl(stickerId),
      authenticated: true,
      maxBytes: kStickerMaxBytes,
    );
  }

  /// 通用/聊天图片读取入口：支持外部传入内容 hash/稳定 key，或自动对签名 URL 归一化建 key。
  static Future<CachedImage?> fetchImage(
    Uri url, {
    ImageCacheKey? key,
    bool authenticated = true,
    int maxBytes = kDefaultImageCacheMaxEntryBytes,
  }) {
    final ImageCacheKey resolvedKey = key ?? ImageCacheKey.image(url: url);
    return _fetch(
      key: resolvedKey,
      urlBuilder: () => url,
      authenticated: authenticated,
      maxBytes: maxBytes,
      requireMediaSource: false,
    );
  }

  /// 头像上传成功后写穿本地缓存，避免刚传完又立刻回源拉一次。
  static Future<void> putAvatar(
    int accountId,
    String avatarKey,
    Uint8List bytes,
  ) => _put(
    ImageCacheKey.avatar(accountId, avatarKey),
    bytes,
    maxBytes: kAvatarMaxBytes,
  );

  /// 表情上传成功后写穿本地缓存。
  static Future<void> putSticker(String stickerId, Uint8List bytes) =>
      _put(ImageCacheKey.sticker(stickerId), bytes, maxBytes: kStickerMaxBytes);

  /// 淘汰指定 key（例如磁盘图片解码失败时主动清除坏文件再重试）。
  static Future<void> evict(ImageCacheKey key) async {
    _memoryFallback.remove(key.storageId);
    await _cache.evict(key);
  }

  static Future<int> totalBytes() => _cache.totalBytes();

  static Future<void> clearAll() async {
    _generation++;
    _inFlight.clear();
    _memoryFallback.clear();
    final LocalImageCache cache = _cache;
    await _serializedWrite<void>(() => cache.clearAll());
    _onClearMemoryCache?.call();
  }

  static Future<void> _put(
    ImageCacheKey key,
    Uint8List bytes, {
    required int maxBytes,
  }) async {
    if (bytes.isEmpty ||
        bytes.length > maxBytes ||
        !isValidImageHeader(bytes)) {
      return;
    }
    final int gen = _generation;
    final File? written = await _serializedWrite<File?>(() {
      if (gen != _generation) {
        return Future<File?>.value(null);
      }
      return _cache.put(key, bytes, maxEntryBytes: maxBytes);
    });
    if (gen != _generation) {
      return;
    }
    if (written == null) {
      _putMemoryFallback(key.storageId, bytes);
    } else {
      _memoryFallback.remove(key.storageId);
    }
  }

  static Future<CachedImage?> _fetch({
    required ImageCacheKey key,
    required Uri Function() urlBuilder,
    required bool authenticated,
    required int maxBytes,
    bool requireMediaSource = true,
  }) {
    final Future<CachedImage?>? running = _inFlight[key.storageId];
    if (running != null) {
      return running;
    }
    late final Future<CachedImage?> task;
    task =
        _resolveOrDownload(
          key: key,
          urlBuilder: urlBuilder,
          authenticated: authenticated,
          maxBytes: maxBytes,
          requireMediaSource: requireMediaSource,
        ).whenComplete(() {
          // 按任务身份移除：bind/clearAll 清空后同 key 可能已有新任务，不能被旧完成误删。
          if (identical(_inFlight[key.storageId], task)) {
            _inFlight.remove(key.storageId);
          }
        });
    _inFlight[key.storageId] = task;
    return task;
  }

  static Future<CachedImage?> _resolveOrDownload({
    required ImageCacheKey key,
    required Uri Function() urlBuilder,
    required bool authenticated,
    required int maxBytes,
    required bool requireMediaSource,
  }) async {
    final int gen = _generation;
    // 1. 先查磁盘缓存（离线也可用）。
    final File? cachedFile = await _cache.getFile(key);
    if (gen != _generation) {
      return null;
    }
    if (cachedFile != null) {
      return CachedImage.file(cachedFile);
    }
    // 2. 无盘环境查内存兜底。
    final Uint8List? mem = _memoryFallback[key.storageId];
    if (mem != null) {
      return CachedImage.memory(mem);
    }
    if (requireMediaSource && !MediaSource.configured) {
      return null;
    }

    // 3. 缓存未命中：鉴权下载，原字节落盘。
    final http.Client client = _client ?? http.Client();
    final bool owns = _client == null;
    try {
      final Uri uri = urlBuilder();
      final Map<String, String> headers = authenticated
          ? MediaSource.headers
          : const <String, String>{};
      final http.Response res = await client
          .get(uri, headers: headers)
          .timeout(const Duration(seconds: 20));
      if (res.statusCode < 200 || res.statusCode >= 300) {
        return null;
      }
      final Uint8List bytes = res.bodyBytes;
      if (bytes.isEmpty ||
          bytes.length > maxBytes ||
          !isValidImageHeader(bytes)) {
        return null;
      }
      final File? file = await _serializedWrite<File?>(() {
        if (gen != _generation) {
          return Future<File?>.value(null);
        }
        return _cache.put(key, bytes, maxEntryBytes: maxBytes);
      });
      // 下载期间发生过 bind/clearAll：旧图片不得再落盘或进入内存兜底。
      if (gen != _generation) {
        return null;
      }
      if (file != null) {
        return CachedImage.file(file);
      }
      _putMemoryFallback(key.storageId, bytes);
      return CachedImage.memory(bytes);
    } catch (_) {
      return null;
    } finally {
      if (owns) {
        client.close();
      }
    }
  }

  /// 让所有磁盘写入与清空排队执行；队列自身吞掉错误，异常由各自的 `Completer` 交给调用方。
  static Future<T> _serializedWrite<T>(Future<T> Function() action) {
    final Completer<T> completer = Completer<T>();
    _writeBarrier = _writeBarrier.then((_) async {
      try {
        completer.complete(await action());
      } catch (e, st) {
        completer.completeError(e, st);
      }
    });
    return completer.future;
  }

  static void _putMemoryFallback(String storageId, Uint8List bytes) {
    _memoryFallback.remove(storageId);
    _memoryFallback[storageId] = bytes;
    while (_memoryFallback.length > _memoryFallbackMaxEntries) {
      _memoryFallback.remove(_memoryFallback.keys.first);
    }
  }
}

/// 将字节数格式化为紧凑可读文案（例如 `0 B`、`128 KB`、`12.4 MB`）。
String formatByteSize(int bytes) {
  if (bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return '$bytes B';
  }
  final double kb = bytes / 1024;
  if (kb < 1024) {
    return '${kb.toStringAsFixed(kb >= 100 ? 0 : 1)} KB';
  }
  final double mb = kb / 1024;
  if (mb < 1024) {
    return '${mb.toStringAsFixed(mb >= 100 ? 0 : 1)} MB';
  }
  final double gb = mb / 1024;
  return '${gb.toStringAsFixed(2)} GB';
}
