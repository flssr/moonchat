import 'dart:isolate';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:image/image.dart' as img;

import 'api/api_client.dart';
import 'avatars.dart';

/// 本地预处理后的待上传图片：字节、最终 MIME 类型与 64 位小写 SHA-256。
class PreparedImage {
  const PreparedImage({
    required this.bytes,
    required this.contentType,
    required this.sha256,
  });

  final Uint8List bytes;
  final String contentType;
  final String sha256;
}

const Set<String> _avatarInputTypes = <String>{
  'image/jpeg',
  'image/png',
  'image/webp',
};

const Set<String> _stickerInputTypes = <String>{
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
};

/// 计算文件字节的小写十六进制 SHA-256，用于上传去重与内容寻址 key。
String sha256Hex(Uint8List bytes) => sha256.convert(bytes).toString();

/// 判断字节是否为 GIF（GIF87a / GIF89a）。
bool isGifBytes(Uint8List bytes) {
  if (bytes.length < 6) {
    return false;
  }
  return bytes[0] == 0x47 && // G
      bytes[1] == 0x49 && // I
      bytes[2] == 0x46 && // F
      bytes[3] == 0x38 && // 8
      (bytes[4] == 0x37 || bytes[4] == 0x39) && // 7 or 9
      bytes[5] == 0x61; // a
}

/// 判断字节是否为 WebP 动图（检查 RIFF/WEBP 头、VP8X ANIM 位与多帧信息）。
bool isAnimatedWebp(Uint8List bytes) {
  if (bytes.length < 21) {
    return false;
  }
  final bool isRiffWebp =
      bytes[0] == 0x52 && // R
      bytes[1] == 0x49 && // I
      bytes[2] == 0x46 && // F
      bytes[3] == 0x46 && // F
      bytes[8] == 0x57 && // W
      bytes[9] == 0x45 && // E
      bytes[10] == 0x42 && // B
      bytes[11] == 0x50; // P
  if (!isRiffWebp) {
    return false;
  }
  // 扩展 WebP（VP8X）第 20 字节 bit 1 (0x02) 表示包含动画帧。
  final bool isVp8x =
      bytes[12] == 0x56 && // V
      bytes[13] == 0x50 && // P
      bytes[14] == 0x38 && // 8
      bytes[15] == 0x58; // X
  if (isVp8x && (bytes[20] & 0x02) != 0) {
    return true;
  }
  final img.WebPInfo? info = img.WebPDecoder().startDecode(bytes);
  return info != null && (info.hasAnimation || info.numFrames > 1);
}

/// 头像本地压缩：居中裁成 512×512 并编码 WebP（质量 80）；
/// 若仍超限，降尺寸与降质重试一次（384×384，质量 55），仍超则按 `file_too_large` 拒绝。
PreparedImage prepareAvatar(
  Uint8List rawBytes, {
  required String contentType,
  int maxBytes = kAvatarMaxBytes,
}) {
  if (rawBytes.isEmpty) {
    throw ApiException(code: 'validation_failed', message: '文件不能为空');
  }
  if (!_avatarInputTypes.contains(contentType) || isGifBytes(rawBytes)) {
    throw ApiException(
      code: 'unsupported_image_type',
      message: '头像只支持 JPG、PNG、WebP',
    );
  }
  final img.Image? decoded = img.decodeImage(rawBytes);
  if (decoded == null) {
    throw ApiException(code: 'unsupported_image_type', message: '无法解析图片内容');
  }
  final img.Image oriented = img.bakeOrientation(decoded);
  final img.Image square = img.copyResizeCropSquare(
    oriented,
    size: 512,
    interpolation: img.Interpolation.linear,
  );
  Uint8List encoded = img.encodeWebP(
    square,
    lossless: false,
    quality: 80,
    singleFrame: true,
  );
  if (encoded.length > maxBytes) {
    final img.Image smaller = img.copyResizeCropSquare(
      oriented,
      size: 384,
      interpolation: img.Interpolation.linear,
    );
    encoded = img.encodeWebP(
      smaller,
      lossless: false,
      quality: 55,
      alphaQuality: 60,
      singleFrame: true,
    );
  }
  debugPrint('avatar compress: ${rawBytes.length} -> ${encoded.length} bytes');
  if (encoded.length > maxBytes) {
    throw ApiException(code: 'file_too_large', message: '头像不能超过 2MB');
  }
  return PreparedImage(
    bytes: encoded,
    contentType: 'image/webp',
    sha256: sha256Hex(encoded),
  );
}

/// 头像压缩放进独立 isolate：解码/缩放/编码 WebP 都不在 UI 线程上跑，选大图时窗口不冻。
Future<PreparedImage> prepareAvatarAsync(
  Uint8List rawBytes, {
  required String contentType,
  int maxBytes = kAvatarMaxBytes,
}) => Isolate.run(
  () => prepareAvatar(rawBytes, contentType: contentType, maxBytes: maxBytes),
);

/// 表情压缩放进独立 isolate。GIF/动图只是原样校验，也会在 isolate 里返回，保持调用方一处等待。
Future<PreparedImage> prepareStickerAsync(
  Uint8List rawBytes, {
  required String contentType,
  int maxBytes = kStickerMaxBytes,
}) => Isolate.run(
  () => prepareSticker(rawBytes, contentType: contentType, maxBytes: maxBytes),
);

/// 表情本地压缩：静态图长边缩到 ≤512 并编码 WebP（质量 80）；
/// GIF 与 WebP 动图保留原文件不重编码（只做类型与 1MB 上限校验）；
/// 静态图压缩后仍超限时降尺寸/降质重试一次，仍超按 `file_too_large` 拒绝。
PreparedImage prepareSticker(
  Uint8List rawBytes, {
  required String contentType,
  int maxBytes = kStickerMaxBytes,
}) {
  if (rawBytes.isEmpty) {
    throw ApiException(code: 'validation_failed', message: '文件不能为空');
  }
  if (!_stickerInputTypes.contains(contentType)) {
    throw ApiException(
      code: 'unsupported_image_type',
      message: '表情只支持 JPG、PNG、WebP、GIF',
    );
  }
  if (contentType == 'image/gif' || isGifBytes(rawBytes)) {
    debugPrint(
      'sticker passthrough (gif): ${rawBytes.length} -> ${rawBytes.length} bytes',
    );
    if (rawBytes.length > maxBytes) {
      throw ApiException(code: 'file_too_large', message: '表情不能超过 1MB');
    }
    return PreparedImage(
      bytes: rawBytes,
      contentType: 'image/gif',
      sha256: sha256Hex(rawBytes),
    );
  }
  if (contentType == 'image/webp' && isAnimatedWebp(rawBytes)) {
    debugPrint(
      'sticker passthrough (animated webp): ${rawBytes.length} -> ${rawBytes.length} bytes',
    );
    if (rawBytes.length > maxBytes) {
      throw ApiException(code: 'file_too_large', message: '表情不能超过 1MB');
    }
    return PreparedImage(
      bytes: rawBytes,
      contentType: 'image/webp',
      sha256: sha256Hex(rawBytes),
    );
  }

  final img.Image? decoded = img.decodeImage(rawBytes);
  if (decoded == null) {
    throw ApiException(code: 'unsupported_image_type', message: '无法解析图片内容');
  }
  final img.Image oriented = img.bakeOrientation(decoded);
  final img.Image resized = _resizeLongestSide(oriented, 512);
  Uint8List encoded = img.encodeWebP(
    resized,
    lossless: false,
    quality: 80,
    singleFrame: true,
  );
  if (encoded.length > maxBytes) {
    final img.Image smaller = _resizeLongestSide(oriented, 384);
    encoded = img.encodeWebP(
      smaller,
      lossless: false,
      quality: 55,
      alphaQuality: 60,
      singleFrame: true,
    );
  }
  debugPrint('sticker compress: ${rawBytes.length} -> ${encoded.length} bytes');
  if (encoded.length > maxBytes) {
    throw ApiException(code: 'file_too_large', message: '表情不能超过 1MB');
  }
  return PreparedImage(
    bytes: encoded,
    contentType: 'image/webp',
    sha256: sha256Hex(encoded),
  );
}

img.Image _resizeLongestSide(img.Image source, int maxSide) {
  final int longest = source.width >= source.height
      ? source.width
      : source.height;
  if (longest <= maxSide) {
    return source;
  }
  final double scale = maxSide / longest;
  final int width = (source.width * scale).round().clamp(1, maxSide);
  final int height = (source.height * scale).round().clamp(1, maxSide);
  return img.copyResize(
    source,
    width: width,
    height: height,
    interpolation: img.Interpolation.linear,
  );
}
