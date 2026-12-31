import 'package:flutter/material.dart';

import '../i18n/context_tr.dart';
import '../theme.dart';
import 'widgets.dart';

/// Shows a compact confirmation dialog for destructive or high-impact actions.
Future<bool> confirmMoonAction(
  BuildContext context, {
  required String title,
  required String body,
  required String confirmLabel,
  bool danger = true,
}) async {
  final bool? confirmed = await showDialog<bool>(
    context: context,
    builder: (BuildContext context) {
      final MoonPalette p = context.moon;
      return AlertDialog(
        backgroundColor: p.surface,
        title: Text(title, style: TextStyle(fontSize: 16, color: p.ink)),
        content: Text(
          body,
          style: TextStyle(fontSize: 13, height: 1.6, color: p.ink2),
        ),
        actions: <Widget>[
          MoonButton(
            label: context.tr('取消'),
            kind: MoonButtonKind.text,
            small: true,
            onPressed: () => Navigator.of(context).pop(false),
          ),
          MoonButton(
            label: confirmLabel,
            kind: danger ? MoonButtonKind.danger : MoonButtonKind.primary,
            small: true,
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      );
    },
  );
  return confirmed == true;
}
