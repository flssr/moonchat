import 'package:flutter/material.dart';

import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../theme.dart';
import '../widgets.dart';

/// Pending invites the current account may approve or decline.
class RoomJoinRequests extends StatelessWidget {
  const RoomJoinRequests({
    super.key,
    required this.requests,
    required this.full,
    required this.onReview,
  });

  final List<RoomJoinRequest> requests;
  final bool full;

  /// Null while another action is running.
  final void Function(RoomJoinRequest request, bool approve)? onReview;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(
          trArgs(context, '待审批（{n}）', <String, String>{
            'n': '${requests.length}',
          }),
          style: TextStyle(fontSize: 11, letterSpacing: 1, color: p.ink3),
        ),
        const SizedBox(height: 6),
        for (final RoomJoinRequest r in requests)
          Padding(
            key: ValueKey<int>(r.requestId),
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Row(
                  children: <Widget>[
                    MoonAvatar(
                      name: r.displayName,
                      seed: r.accountId,
                      avatar: r.avatar,
                      size: 24,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: <Widget>[
                          Text(
                            r.displayName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12.5, color: p.ink),
                          ),
                          Text(
                            trArgs(context, '{name} 邀请', <String, String>{
                              'name': r.inviterDisplayName,
                            }),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 11, color: p.ink3),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: <Widget>[
                    MoonButton(
                      label: context.tr('允许入群'),
                      small: true,
                      onPressed: full || onReview == null
                          ? null
                          : () => onReview!(r, true),
                    ),
                    MoonButton(
                      label: context.tr('不允许'),
                      kind: MoonButtonKind.secondary,
                      small: true,
                      onPressed: onReview == null
                          ? null
                          : () => onReview!(r, false),
                    ),
                  ],
                ),
              ],
            ),
          ),
        const SizedBox(height: 16),
      ],
    );
  }
}
