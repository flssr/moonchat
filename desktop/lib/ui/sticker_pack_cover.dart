import 'package:flutter/material.dart';

import '../api/models.dart';
import '../theme.dart';
import 'widgets.dart';

/// Square pack icon: its first sticker, or the first letter of the name while empty.
class StickerPackCover extends StatelessWidget {
  const StickerPackCover({super.key, required this.pack, required this.size});

  final StickerPack pack;
  final double size;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Widget letter = Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        border: Border.all(color: p.line),
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(
        pack.name.characters.first,
        style: TextStyle(fontSize: size * 0.42, color: p.ink2),
      ),
    );
    if (pack.stickers.isEmpty) {
      return letter;
    }
    return StickerImage(
      stickerId: pack.stickers.first.stickerId,
      size: size,
      errorBuilder: (_) => letter,
    );
  }
}
