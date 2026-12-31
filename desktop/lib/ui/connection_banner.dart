import 'package:flutter/material.dart';

import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import '../util/timer_registry.dart';
import 'widgets.dart';

/// Restrained 1-line strip reporting offline reconnects (after a 2s grace
/// window to avoid startup/blip flicker) and active post-READY syncing.
class ConnectionBanner extends StatefulWidget {
  const ConnectionBanner({
    super.key,
    required this.state,
    this.grace = const Duration(seconds: 2),
  });

  final AppState state;
  final Duration grace;

  @override
  State<ConnectionBanner> createState() => _ConnectionBannerState();
}

class _ConnectionBannerState extends State<ConnectionBanner> {
  static const String _offlineKey = 'offline_grace';
  final TimerRegistry _timers = TimerRegistry();
  bool _showOffline = false;
  bool _waitingGrace = false;

  @override
  void initState() {
    super.initState();
    _syncOfflineTimer();
  }

  @override
  void didUpdateWidget(covariant ConnectionBanner oldWidget) {
    super.didUpdateWidget(oldWidget);
    _syncOfflineTimer();
  }

  @override
  void dispose() {
    _timers.dispose();
    super.dispose();
  }

  void _syncOfflineTimer() {
    if (!widget.state.isReady || widget.state.realtimeUp) {
      _timers.cancel(_offlineKey);
      _waitingGrace = false;
      if (_showOffline) {
        _showOffline = false;
      }
      return;
    }
    if (_showOffline || _waitingGrace) {
      return;
    }
    _waitingGrace = true;
    _timers.schedule(_offlineKey, widget.grace, () {
      _waitingGrace = false;
      if (mounted && widget.state.isReady && !widget.state.realtimeUp) {
        setState(() => _showOffline = true);
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool syncing = widget.state.realtimeUp && widget.state.isSyncing;
    if (!_showOffline && !syncing) {
      return const SizedBox.shrink();
    }
    return Container(
      height: 32,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      decoration: BoxDecoration(
        color: _showOffline ? p.accentSoft : p.surface2,
        border: Border(bottom: BorderSide(color: p.line)),
      ),
      child: Row(
        children: <Widget>[
          Icon(
            _showOffline ? Icons.cloud_off_outlined : Icons.sync,
            size: 14,
            color: _showOffline ? p.accent : p.ink2,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              context.tr(_showOffline ? '连接已断开，正在重连，请稍后再试' : '正在同步最新消息…'),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12,
                color: _showOffline ? p.accent : p.ink2,
              ),
            ),
          ),
          if (_showOffline)
            MoonButton(
              label: context.tr('立即重试'),
              kind: MoonButtonKind.text,
              small: true,
              onPressed: widget.state.reconnectNow,
            ),
        ],
      ),
    );
  }
}
