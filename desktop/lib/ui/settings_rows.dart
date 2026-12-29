import 'package:flutter/material.dart';

import '../theme.dart';

/// Settings that belong together: a heading over outlined rows.
class SettingsGroup extends StatelessWidget {
  const SettingsGroup({super.key, required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: <Widget>[
          Padding(
            padding: const EdgeInsets.only(left: 2, bottom: 8),
            child: Semantics(
              header: true,
              child: Text(
                title,
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.4,
                  fontWeight: FontWeight.w600,
                  color: p.ink2,
                ),
              ),
            ),
          ),
          Material(
            color: Colors.transparent,
            clipBehavior: Clip.antiAlias,
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
              side: BorderSide(color: p.line),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: <Widget>[
                for (final (int i, Widget child) in children.indexed) ...[
                  if (i > 0) Divider(color: p.line, height: 1),
                  child,
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// One setting: its name on the left and its control on the right. A control that is not [small]
/// goes below when there is no room beside the name.
class SettingsRow extends StatelessWidget {
  const SettingsRow({
    super.key,
    required this.label,
    required this.control,
    this.about,
    this.onTap,
    this.danger = false,
    this.small = false,
  });

  final String label;
  final Widget control;
  final String? about;
  final VoidCallback? onTap;
  final bool danger;
  final bool small;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Widget name = Text(
      label,
      style: TextStyle(
        fontSize: 13.5,
        height: 1.5,
        color: danger ? p.accent : p.ink,
      ),
    );
    return InkWell(
      onTap: onTap,
      focusColor: p.surface2,
      child: Container(
        constraints: const BoxConstraints(minHeight: 52),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        alignment: Alignment.centerLeft,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: <Widget>[
            if (small)
              Row(
                children: <Widget>[
                  Expanded(child: name),
                  const SizedBox(width: 12),
                  control,
                ],
              )
            else
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                spacing: 12,
                runSpacing: 6,
                children: <Widget>[name, control],
              ),
            if (about != null)
              Padding(
                padding: const EdgeInsets.only(top: 2, bottom: 2),
                child: Text(
                  about!,
                  style: TextStyle(fontSize: 12, height: 1.5, color: p.ink3),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// A choice between a few values, side by side.
class SettingsChoice<T> extends StatelessWidget {
  const SettingsChoice({
    super.key,
    required this.options,
    required this.selected,
    required this.onChanged,
    this.name,
  });

  final List<(T, String)> options;
  final bool Function(T value) selected;

  /// Null while there is nothing to choose.
  final ValueChanged<T>? onChanged;

  /// Read out before each value where the values alone don't say what they are for.
  final String? name;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Opacity(
      opacity: onChanged == null ? 0.4 : 1,
      child: Container(
        padding: const EdgeInsets.all(2),
        decoration: BoxDecoration(
          color: p.surface2,
          borderRadius: BorderRadius.circular(8),
        ),
        // A second line rather than cut-off text.
        child: Wrap(
          children: <Widget>[
            for (final (T value, String label) in options)
              _Segment(
                key: ValueKey<T>(value),
                label: label,
                name: name,
                selected: selected(value),
                onTap: onChanged == null ? null : () => onChanged!(value),
              ),
          ],
        ),
      ),
    );
  }
}

class _Segment extends StatefulWidget {
  const _Segment({
    super.key,
    required this.label,
    required this.name,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final String? name;
  final bool selected;
  final VoidCallback? onTap;

  @override
  State<_Segment> createState() => _SegmentState();
}

class _SegmentState extends State<_Segment> {
  bool _focused = false;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Color side = _focused
        ? p.accent
        : widget.selected
        ? p.lineStrong
        : Colors.transparent;
    return Semantics(
      button: true,
      enabled: widget.onTap != null,
      selected: widget.selected,
      label: widget.name == null
          ? widget.label
          : '${widget.name}: ${widget.label}',
      onTap: widget.onTap,
      excludeSemantics: true,
      child: Material(
        color: widget.selected ? p.surface : Colors.transparent,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(6),
          side: BorderSide(color: side),
        ),
        child: InkWell(
          onTap: widget.onTap,
          onFocusChange: (bool focused) => setState(() => _focused = focused),
          borderRadius: BorderRadius.circular(6),
          child: Container(
            constraints: const BoxConstraints(minWidth: 44, minHeight: 32),
            padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 4),
            child: Center(
              widthFactor: 1,
              heightFactor: 1,
              child: Text(
                widget.label,
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.4,
                  color: widget.selected ? p.ink : p.ink2,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The one action of a row, such as clearing the cache.
class SettingsAction extends StatelessWidget {
  const SettingsAction({
    super.key,
    required this.label,
    required this.onPressed,
    this.quiet = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final bool quiet;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        foregroundColor: quiet ? p.ink3 : p.accent,
        minimumSize: const Size(0, 36),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        padding: const EdgeInsets.symmetric(horizontal: 8),
      ),
      child: Text(label, style: const TextStyle(fontSize: 13)),
    );
  }
}
