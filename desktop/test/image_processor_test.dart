import 'dart:math';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/image_processor.dart';

Uint8List _makePng(int width, int height, {bool noisy = false}) {
  final img.Image image = img.Image(
    width: width,
    height: height,
    numChannels: 4,
  );
  final Random rng = Random(42);
  for (int y = 0; y < height; y++) {
    for (int x = 0; x < width; x++) {
      if (noisy) {
        image.setPixelRgba(
          x,
          y,
          rng.nextInt(256),
          rng.nextInt(256),
          rng.nextInt(256),
          255,
        );
      } else {
        image.setPixelRgba(x, y, x % 256, y % 256, (x + y) % 256, 255);
      }
    }
  }
  return img.encodePng(image);
}

Uint8List _makeAnimatedGif() {
  final img.Image frame1 = img.Image(width: 32, height: 32);
  img.fill(frame1, color: img.ColorRgb8(255, 0, 0));
  final img.Image frame2 = img.Image(width: 32, height: 32);
  img.fill(frame2, color: img.ColorRgb8(0, 0, 255));
  frame1.addFrame(frame2);
  return img.encodeGif(frame1);
}

/// 构造带 VP8X ANIM 标志位的最小 WebP 动图容器头（用于验证动图原样保留）。
Uint8List _makeAnimatedWebpHeaderStub(int extraBytes) {
  final Uint8List out = Uint8List(30 + extraBytes);
  // RIFF .... WEBP VP8X .... flags=0x02 (ANIM)
  out.setRange(0, 4, 'RIFF'.codeUnits);
  out.setRange(8, 12, 'WEBP'.codeUnits);
  out.setRange(12, 16, 'VP8X'.codeUnits);
  out[16] = 10; // chunk size = 10
  out[20] = 0x02; // ANIM flag
  return out;
}

void main() {
  test('头像居中裁切为 512×512 WebP 且计算准确 SHA-256', () {
    final Uint8List raw = _makePng(900, 600);
    final PreparedImage prepared = prepareAvatar(raw, contentType: 'image/png');

    expect(prepared.contentType, 'image/webp');
    expect(prepared.sha256, sha256Hex(prepared.bytes));
    expect(prepared.sha256, matches(RegExp(r'^[0-9a-f]{64}$')));

    final img.Image? decoded = img.decodeWebP(prepared.bytes);
    expect(decoded, isNotNull);
    expect(decoded!.width, 512);
    expect(decoded.height, 512);
  });

  test('头像拒绝 GIF 与非法图片字节', () {
    final Uint8List gif = _makeAnimatedGif();
    expect(
      () => prepareAvatar(gif, contentType: 'image/gif'),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'unsupported_image_type',
        ),
      ),
    );
    expect(
      () => prepareAvatar(
        Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/png',
      ),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'unsupported_image_type',
        ),
      ),
    );
  });

  test('静态表情长边缩到 ≤512 WebP 并保持宽高比，小图不放大', () {
    final Uint8List wide = _makePng(1024, 512);
    final PreparedImage resized = prepareSticker(
      wide,
      contentType: 'image/png',
    );
    expect(resized.contentType, 'image/webp');
    final img.Image? decodedWide = img.decodeWebP(resized.bytes);
    expect(decodedWide, isNotNull);
    expect(decodedWide!.width, 512);
    expect(decodedWide.height, 256);

    final Uint8List small = _makePng(200, 120);
    final PreparedImage kept = prepareSticker(small, contentType: 'image/png');
    expect(kept.contentType, 'image/webp');
    final img.Image? decodedSmall = img.decodeWebP(kept.bytes);
    expect(decodedSmall, isNotNull);
    expect(decodedSmall!.width, 200);
    expect(decodedSmall.height, 120);
  });

  test('GIF 与 WebP 动图不重编码，原样保留并按上限校验', () {
    final Uint8List gif = _makeAnimatedGif();
    final PreparedImage gifPrepared = prepareSticker(
      gif,
      contentType: 'image/gif',
    );
    expect(gifPrepared.contentType, 'image/gif');
    expect(gifPrepared.bytes, orderedEquals(gif));

    expect(
      () => prepareSticker(gif, contentType: 'image/gif', maxBytes: 10),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'file_too_large',
        ),
      ),
    );

    final Uint8List animWebp = _makeAnimatedWebpHeaderStub(64);
    expect(isAnimatedWebp(animWebp), isTrue);
    final PreparedImage webpPrepared = prepareSticker(
      animWebp,
      contentType: 'image/webp',
    );
    expect(webpPrepared.contentType, 'image/webp');
    expect(webpPrepared.bytes, orderedEquals(animWebp));

    expect(
      () => prepareSticker(animWebp, contentType: 'image/webp', maxBytes: 20),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'file_too_large',
        ),
      ),
    );
  });

  test('压缩后仍超限时降尺寸降质重试一次，仍超则回 file_too_large', () {
    final Uint8List noisy = _makePng(600, 600, noisy: true);
    // 先测首轮 512 q80 的体积，再设一个介于首轮与次轮之间的阈值验证单次重试成功。
    final PreparedImage firstPass = prepareAvatar(
      noisy,
      contentType: 'image/png',
    );
    final int tightLimit = firstPass.bytes.length - 1;
    final PreparedImage retried = prepareAvatar(
      noisy,
      contentType: 'image/png',
      maxBytes: tightLimit,
    );
    expect(retried.bytes.length, lessThanOrEqualTo(tightLimit));
    final img.Image? decoded = img.decodeWebP(retried.bytes);
    expect(decoded, isNotNull);
    expect(decoded!.width, 384);
    expect(decoded.height, 384);

    // 二次压缩后依然超限：按 file_too_large 拒绝。
    expect(
      () => prepareAvatar(noisy, contentType: 'image/png', maxBytes: 100),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'file_too_large',
        ),
      ),
    );
    expect(
      () => prepareSticker(noisy, contentType: 'image/png', maxBytes: 100),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'file_too_large',
        ),
      ),
    );
  });

  test('异步压缩在独立 isolate 里得到与同步一致的结果', () async {
    final Uint8List raw = _makePng(320, 200);
    final PreparedImage sync = prepareSticker(raw, contentType: 'image/png');
    final PreparedImage async = await prepareStickerAsync(
      raw,
      contentType: 'image/png',
    );
    expect(async.contentType, sync.contentType);
    expect(async.bytes, orderedEquals(sync.bytes));
    expect(async.sha256, sync.sha256);
  });

  test('isolate 里的失败仍保持 ApiException 的错误码', () async {
    // 调用方按 code 分流文案：错误穿过 isolate 边界后不能退化成通用异常。
    await expectLater(
      prepareAvatarAsync(
        Uint8List.fromList(<int>[1, 2, 3, 4]),
        contentType: 'image/png',
      ),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'unsupported_image_type',
        ),
      ),
    );
    await expectLater(
      prepareStickerAsync(
        _makeAnimatedGif(),
        contentType: 'image/gif',
        maxBytes: 10,
      ),
      throwsA(
        isA<ApiException>().having(
          (ApiException e) => e.code,
          'code',
          'file_too_large',
        ),
      ),
    );
  });
}
