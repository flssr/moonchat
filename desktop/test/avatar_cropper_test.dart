import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:mondchat/api/api_client.dart';
import 'package:mondchat/theme.dart';
import 'package:mondchat/ui/avatar_cropper.dart';

/// Red, green and blue vertical bands, 300 px each.
Uint8List _bands() {
  final img.Image image = img.Image(width: 900, height: 300);
  for (final img.Pixel pixel in image) {
    pixel.setRgb(
      pixel.x < 300 ? 255 : 0,
      pixel.x >= 300 && pixel.x < 600 ? 255 : 0,
      pixel.x >= 600 ? 255 : 0,
    );
  }
  return img.encodePng(image);
}

final Finder _area = find.byKey(const ValueKey<String>('avatar-crop-area'));

class _Harness {
  Uint8List? result;
  Object? error;
  bool done = false;
}

/// Decoding and PNG export run on real engine threads, outside fake async.
Future<void> _settle(WidgetTester tester, bool Function() ready) async {
  for (int i = 0; i < 100 && !ready(); i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump();
  }
  expect(ready(), isTrue);
  await tester.pumpAndSettle();
}

Future<_Harness> _open(WidgetTester tester, Uint8List bytes) async {
  final _Harness harness = _Harness();
  late BuildContext context;
  await tester.pumpWidget(
    MaterialApp(
      theme: buildMoonTheme(Brightness.light),
      home: Builder(
        builder: (BuildContext c) {
          context = c;
          return const SizedBox();
        },
      ),
    ),
  );
  await tester.runAsync(() async {
    unawaited(
      showAvatarCropper(context, bytes)
          .then<void>(
            (Uint8List? value) => harness.result = value,
            onError: (Object e) => harness.error = e,
          )
          .whenComplete(() => harness.done = true),
    );
  });
  await _settle(tester, () => harness.done || _area.evaluate().isNotEmpty);
  return harness;
}

Future<img.Image> _confirm(WidgetTester tester, _Harness harness) async {
  await tester.tap(find.text('Use this crop'));
  await tester.pump();
  await _settle(tester, () => harness.done);
  return img.decodePng(harness.result!)!;
}

void _expectColor(img.Pixel pixel, int r, int g, int b) {
  expect(pixel.r, closeTo(r, 3));
  expect(pixel.g, closeTo(g, 3));
  expect(pixel.b, closeTo(b, 3));
}

void main() {
  testWidgets('不调整时取居中方块，输出 512×512', (WidgetTester tester) async {
    final _Harness harness = await _open(tester, _bands());
    final img.Image out = await _confirm(tester, harness);
    expect((out.width, out.height), (512, 512));
    _expectColor(out.getPixel(10, 256), 0, 255, 0);
    _expectColor(out.getPixel(500, 256), 0, 255, 0);
  });

  testWidgets('拖动改变选区，且不会拖出图片边缘', (WidgetTester tester) async {
    final _Harness harness = await _open(tester, _bands());
    await tester.drag(_area, const Offset(150, 0));
    await tester.pumpAndSettle();
    await tester.drag(_area, const Offset(2000, 500));
    await tester.pumpAndSettle();
    await tester.drag(_area, const Offset(-150, 0));
    await tester.pumpAndSettle();
    final img.Image out = await _confirm(tester, harness);
    _expectColor(out.getPixel(100, 256), 255, 0, 0);
    _expectColor(out.getPixel(400, 256), 0, 255, 0);
  });

  testWidgets('滚轮以指针位置为中心放大，滑块同步', (WidgetTester tester) async {
    final _Harness harness = await _open(tester, _bands());
    // Half red, half green, with the boundary in the middle.
    await tester.drag(_area, const Offset(150, 0));
    await tester.pumpAndSettle();
    final TestPointer mouse = TestPointer(1, PointerDeviceKind.mouse);
    mouse.hover(tester.getTopLeft(_area) + const Offset(20, 150));
    await tester.sendEventToBinding(mouse.scroll(const Offset(0, -900)));
    await tester.pumpAndSettle();
    expect(tester.widget<Slider>(find.byType(Slider)).value, greaterThan(4));
    final img.Image out = await _confirm(tester, harness);
    _expectColor(out.getPixel(10, 256), 255, 0, 0);
    _expectColor(out.getPixel(500, 256), 255, 0, 0);
  });

  testWidgets('取消返回 null', (WidgetTester tester) async {
    final _Harness harness = await _open(tester, _bands());
    await tester.tap(find.text('Cancel'));
    await _settle(tester, () => harness.done);
    expect(_area, findsNothing);
    expect(harness.result, isNull);
    expect(harness.error, isNull);
  });

  testWidgets('无法解析的字节报 unsupported_image_type', (WidgetTester tester) async {
    final _Harness harness = await _open(
      tester,
      Uint8List.fromList(<int>[1, 2, 3, 4]),
    );
    expect(
      harness.error,
      isA<ApiException>().having(
        (ApiException e) => e.code,
        'code',
        'unsupported_image_type',
      ),
    );
    expect(_area, findsNothing);
  });
}
