import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../i18n/context_tr.dart';
import '../theme.dart';
import 'widgets.dart';

const double _viewport = 300;
const double _maxZoom = 5;
const int _outputSize = 512;

/// Caps decoded pixels so panoramas stay within GPU texture limits.
const int _maxDecodedSide = 4096;

/// Lets the user pick the square that becomes their avatar. Returns the crop as
/// PNG, or null when cancelled. Exporting the very image shown on screen keeps
/// the result identical to the preview, EXIF orientation included.
Future<Uint8List?> showAvatarCropper(
  BuildContext context,
  Uint8List bytes,
) async {
  final ui.Image image = await _decode(bytes);
  if (!context.mounted) {
    image.dispose();
    return null;
  }
  return showDialog<Uint8List>(
    context: context,
    barrierDismissible: false,
    builder: (BuildContext context) => _AvatarCropper(image: image),
  );
}

Future<ui.Image> _decode(Uint8List bytes) async {
  try {
    final ui.Codec codec = await ui.instantiateImageCodecWithSize(
      await ui.ImmutableBuffer.fromUint8List(bytes),
      getTargetSize: (int width, int height) {
        if (math.max(width, height) <= _maxDecodedSide) {
          return const ui.TargetImageSize();
        }
        return width >= height
            ? const ui.TargetImageSize(width: _maxDecodedSide)
            : const ui.TargetImageSize(height: _maxDecodedSide);
      },
    );
    final ui.FrameInfo frame = await codec.getNextFrame();
    codec.dispose();
    return frame.image;
  } on Exception {
    throw ApiException(
      code: 'unsupported_image_type',
      message: 'undecodable image',
    );
  }
}

class _AvatarCropper extends StatefulWidget {
  const _AvatarCropper({required this.image});

  final ui.Image image;

  @override
  State<_AvatarCropper> createState() => _AvatarCropperState();
}

class _AvatarCropperState extends State<_AvatarCropper> {
  late final double _width = widget.image.width.toDouble();
  late final double _height = widget.image.height.toDouble();
  late final double _shortest = math.min(_width, _height);

  /// Selected square in image pixels.
  late Rect _crop = Rect.fromCenter(
    center: Offset(_width / 2, _height / 2),
    width: _shortest,
    height: _shortest,
  );
  double _gestureStartZoom = 1;
  bool _busy = false;

  double get _zoom => _shortest / _crop.width;

  @override
  void dispose() {
    widget.image.dispose();
    super.dispose();
  }

  void _setCrop(Offset topLeft, double side) {
    setState(() {
      _crop = Rect.fromLTWH(
        topLeft.dx.clamp(0, math.max(0, _width - side)),
        topLeft.dy.clamp(0, math.max(0, _height - side)),
        side,
        side,
      );
    });
  }

  /// Keeps the image point under [focal] (viewport coordinates) in place.
  void _zoomTo(double zoom, [Offset? focal]) {
    final Offset anchor =
        (focal ?? const Offset(_viewport / 2, _viewport / 2)) / _viewport;
    final double side = _shortest / zoom.clamp(1, _maxZoom);
    _setCrop(_crop.topLeft + anchor * (_crop.width - side), side);
  }

  void _onScaleUpdate(ScaleUpdateDetails details) {
    if (_busy) {
      return;
    }
    _setCrop(
      _crop.topLeft - details.focalPointDelta * (_crop.width / _viewport),
      _crop.width,
    );
    if (details.scale != 1) {
      _zoomTo(_gestureStartZoom * details.scale, details.localFocalPoint);
    }
  }

  void _onPointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent || _busy) {
      return;
    }
    // Claims the wheel so the dialog does not scroll while zooming.
    GestureBinding.instance.pointerSignalResolver.register(event, (_) {
      _zoomTo(
        _zoom * math.exp(-event.scrollDelta.dy / 600),
        event.localPosition,
      );
    });
  }

  Future<void> _confirm() async {
    setState(() => _busy = true);
    final ui.PictureRecorder recorder = ui.PictureRecorder();
    Canvas(recorder).drawImageRect(
      widget.image,
      _crop,
      Rect.fromLTWH(0, 0, _outputSize.toDouble(), _outputSize.toDouble()),
      Paint()..filterQuality = FilterQuality.medium,
    );
    final ui.Picture picture = recorder.endRecording();
    final ui.Image output = await picture.toImage(_outputSize, _outputSize);
    final ByteData? png = await output.toByteData(
      format: ui.ImageByteFormat.png,
    );
    picture.dispose();
    output.dispose();
    if (mounted) {
      Navigator.of(context).pop(png!.buffer.asUint8List());
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return PopScope(
      canPop: !_busy,
      child: Dialog(
        backgroundColor: p.surface,
        insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: p.line),
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: SizedBox(
            width: _viewport,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Text(
                  context.tr('裁剪头像'),
                  style: TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w600,
                    color: p.ink,
                  ),
                ),
                const SizedBox(height: 16),
                _cropArea(p),
                const SizedBox(height: 10),
                Text(
                  context.tr('拖动图片调整位置，滚轮或滑块缩放'),
                  style: TextStyle(fontSize: 11, color: p.ink3),
                ),
                const SizedBox(height: 6),
                _zoomSlider(context, p),
                const SizedBox(height: 14),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: <Widget>[
                    MoonButton(
                      label: context.tr('完成裁剪'),
                      busy: _busy,
                      onPressed: _busy ? null : _confirm,
                    ),
                    MoonButton(
                      label: context.tr('取消'),
                      kind: MoonButtonKind.text,
                      onPressed: _busy
                          ? null
                          : () => Navigator.of(context).pop(),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _cropArea(MoonPalette p) {
    return MouseRegion(
      cursor: SystemMouseCursors.move,
      child: Listener(
        onPointerSignal: _onPointerSignal,
        child: GestureDetector(
          // Counts the drag from pointer-down so the image tracks the cursor.
          dragStartBehavior: DragStartBehavior.down,
          onScaleStart: (_) => _gestureStartZoom = _zoom,
          onScaleUpdate: _onScaleUpdate,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: CustomPaint(
              key: const ValueKey<String>('avatar-crop-area'),
              size: const Size.square(_viewport),
              painter: _CropPainter(
                image: widget.image,
                crop: _crop,
                background: p.surface2,
                shade: p.surface.withValues(alpha: 0.65),
                ring: p.ink,
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _zoomSlider(BuildContext context, MoonPalette p) {
    return Row(
      children: <Widget>[
        Icon(Icons.photo_size_select_small, size: 16, color: p.ink3),
        Expanded(
          child: Semantics(
            label: context.tr('缩放'),
            child: Slider(
              min: 1,
              max: _maxZoom,
              value: _zoom.clamp(1, _maxZoom),
              activeColor: p.ink,
              inactiveColor: p.line,
              onChanged: _busy ? null : _zoomTo,
            ),
          ),
        ),
        Icon(Icons.photo_size_select_large, size: 16, color: p.ink3),
      ],
    );
  }
}

class _CropPainter extends CustomPainter {
  const _CropPainter({
    required this.image,
    required this.crop,
    required this.background,
    required this.shade,
    required this.ring,
  });

  final ui.Image image;
  final Rect crop;
  final Color background;
  final Color shade;
  final Color ring;

  @override
  void paint(Canvas canvas, Size size) {
    final Rect area = Offset.zero & size;
    canvas
      ..drawRect(area, Paint()..color = background)
      ..drawImageRect(
        image,
        crop,
        area,
        Paint()..filterQuality = FilterQuality.medium,
      )
      ..drawPath(
        Path()
          ..fillType = PathFillType.evenOdd
          ..addRect(area)
          ..addOval(area),
        Paint()..color = shade,
      )
      ..drawOval(
        area.deflate(0.75),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.5
          ..color = ring,
      );
  }

  @override
  bool shouldRepaint(_CropPainter old) =>
      old.crop != crop ||
      old.image != image ||
      old.shade != shade ||
      old.ring != ring;
}
