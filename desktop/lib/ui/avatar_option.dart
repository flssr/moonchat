import 'package:flutter/material.dart';

import '../theme.dart';
import 'widgets.dart';

/// Selectable built-in avatar tile for the profile editor grid.
class AvatarOptionTile extends StatelessWidget {
  const AvatarOptionTile({
    super.key,
    required this.label,
    required this.name,
    required this.seed,
    required this.selected,
    required this.onTap,
    this.avatar,
  });

  final String label;
  final String name;
  final int seed;
  final String? avatar;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool enabled = onTap != null;
    return Semantics(
      button: true,
      enabled: enabled,
      selected: selected,
      label: label,
      onTap: onTap,
      excludeSemantics: true,
      child: Tooltip(
        message: label,
        child: InkWell(
          onTap: onTap,
          focusColor: p.ink.withValues(alpha: 0.08),
          hoverColor: p.ink.withValues(alpha: 0.05),
          borderRadius: BorderRadius.circular(10),
          child: Container(
            width: 52,
            height: 52,
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                width: selected ? 2 : 1,
                color: selected
                    ? p.ink
                    : (enabled ? p.line : p.line.withValues(alpha: 0.5)),
              ),
            ),
            child: Stack(
              clipBehavior: Clip.none,
              children: <Widget>[
                Center(
                  child: MoonAvatar(
                    name: name,
                    seed: seed,
                    avatar: avatar,
                    size: 42,
                  ),
                ),
                if (selected)
                  Positioned(
                    right: -5,
                    bottom: -5,
                    child: Container(
                      width: 16,
                      height: 16,
                      decoration: BoxDecoration(
                        color: p.ink,
                        shape: BoxShape.circle,
                        border: Border.all(color: p.surface, width: 1.5),
                      ),
                      child: Icon(Icons.check, size: 10, color: p.surface),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
