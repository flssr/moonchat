import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'sticker_manager_dialog.dart';
import 'sticker_pack_cover.dart';
import 'widgets.dart';

export 'sticker_manager_dialog.dart'
    show StickerManagerDialog, kStickerPackLimit, kStickerPerPackLimit;

/// 会话输入框旁的表情面板：贴着触发按钮弹出，打开先渲染本地副本，再按 ETag 静默确认版本；
/// 选一个表情后关闭面板并把 `[sticker:uuid]` 发给当前会话。
/// [context] must belong to the trigger button: the panel is anchored to it.
Future<void> showStickerPanel(
  BuildContext context,
  AppState state, {
  required Future<void> Function(String stickerId) onSend,
}) {
  final RenderBox button = context.findRenderObject()! as RenderBox;
  final RenderBox overlay =
      Navigator.of(
            context,
            rootNavigator: true,
          ).overlay!.context.findRenderObject()!
          as RenderBox;
  final Rect anchor =
      button.localToGlobal(Offset.zero, ancestor: overlay) & button.size;
  return showDialog<void>(
    context: context,
    barrierColor: Colors.transparent,
    useSafeArea: false,
    builder: (BuildContext context) => CustomSingleChildLayout(
      delegate: _AnchorLayout(
        left: anchor.left,
        // Measured from the bottom so the panel follows the composer when the window resizes.
        topFromBottom: overlay.size.height - anchor.top,
        anchorHeight: anchor.height,
      ),
      child: StickerPanel(state: state, onSend: onSend),
    ),
  );
}

class _AnchorLayout extends SingleChildLayoutDelegate {
  const _AnchorLayout({
    required this.left,
    required this.topFromBottom,
    required this.anchorHeight,
  });

  static const Size _panel = Size(436, 380);
  static const double _gap = 8;

  /// Clears the composer bar above the trigger instead of covering its top border.
  static const double _anchorGap = 20;

  final double left;
  final double topFromBottom;
  final double anchorHeight;

  double _above(Size size) => size.height - topFromBottom - _anchorGap - _gap;
  double _below(Size size) => topFromBottom - anchorHeight - _anchorGap - _gap;
  bool _opensUp(Size size) =>
      _above(size) >= _panel.height || _above(size) >= _below(size);

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) {
    final Size size = constraints.biggest;
    final double room = _opensUp(size) ? _above(size) : _below(size);
    return BoxConstraints.tight(
      Size(
        math.max(0, math.min(_panel.width, size.width - _gap * 2)),
        math.max(0, math.min(_panel.height, room)),
      ),
    );
  }

  @override
  Offset getPositionForChild(Size size, Size childSize) {
    final double anchorTop = size.height - topFromBottom;
    final double maxLeft = math.max(_gap, size.width - childSize.width - _gap);
    return Offset(
      left.clamp(_gap, maxLeft),
      _opensUp(size)
          ? anchorTop - _anchorGap - childSize.height
          : anchorTop + anchorHeight + _anchorGap,
    );
  }

  @override
  bool shouldRelayout(_AnchorLayout oldDelegate) =>
      left != oldDelegate.left ||
      topFromBottom != oldDelegate.topFromBottom ||
      anchorHeight != oldDelegate.anchorHeight;
}

enum _View { recent, pack, search }

class StickerPanel extends StatefulWidget {
  const StickerPanel({super.key, required this.state, required this.onSend});

  final AppState state;
  final Future<void> Function(String stickerId) onSend;

  @override
  State<StickerPanel> createState() => _StickerPanelState();
}

class _StickerPanelState extends State<StickerPanel> {
  final TextEditingController _search = TextEditingController();

  /// Null until the user picks a tab: recents when there are any, else the first filled pack.
  _View? _picked;
  int? _selectedPackId;
  bool _loading = false;
  String? _error;
  late List<StickerPack> _observedPacks;

  @override
  void initState() {
    super.initState();
    final bool hasLocal = widget.state.primeStickerCache();
    _observedPacks = widget.state.stickerPacks;
    _loading = !hasLocal;
    widget.state.addListener(_onStateChanged);
    unawaited(_sync(silent: hasLocal));
    _search.addListener(_onSearchChanged);
  }

  @override
  void dispose() {
    widget.state.removeListener(_onStateChanged);
    _search.dispose();
    super.dispose();
  }

  void _onSearchChanged() => setState(() {});

  void _onStateChanged() {
    if (!mounted) {
      return;
    }
    // 只有表情包数据本身变化时才重绘，避免消息/输入态等无关事件引发面板重画。
    if (!identical(_observedPacks, widget.state.stickerPacks)) {
      _observedPacks = widget.state.stickerPacks;
      setState(() {});
    }
  }

  Future<void> _sync({required bool silent}) async {
    if (!silent) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      await widget.state.loadStickerPacks();
      if (!mounted || silent) {
        return;
      }
      _observedPacks = widget.state.stickerPacks;
      setState(() => _loading = false);
    } on ApiException catch (e) {
      // 静默版本检查离线/失败时保留本地副本，不打断用户选表情。
      if (!mounted || silent) {
        return;
      }
      setState(() {
        _loading = false;
        _error = e.displayText;
      });
    }
  }

  _View get _view => _picked ?? (_recent.isEmpty ? _View.pack : _View.recent);

  StickerPack? get _selected {
    final List<StickerPack> packs = widget.state.stickerPacks;
    for (final StickerPack pack in packs) {
      if (pack.packId == _selectedPackId) {
        return pack;
      }
    }
    for (final StickerPack pack in packs) {
      if (pack.stickers.isNotEmpty) {
        return pack;
      }
    }
    return packs.isEmpty ? null : packs.first;
  }

  List<_StickerEntry> get _allStickers => <_StickerEntry>[
    for (final StickerPack pack in widget.state.stickerPacks)
      for (final Sticker sticker in pack.stickers) _StickerEntry(pack, sticker),
  ];

  /// 最近使用：按本机偏好顺序取还在列表里的表情；删除或换号的旧 id 自动跳过。
  List<_StickerEntry> get _recent {
    final Map<String, _StickerEntry> all = <String, _StickerEntry>{
      for (final _StickerEntry e in _allStickers) e.sticker.stickerId: e,
    };
    return <_StickerEntry>[
      for (final String id in widget.state.recentStickerIds) ?all[id],
    ];
  }

  List<_StickerEntry> get _matches {
    final String query = _search.text.trim().toLowerCase();
    return _allStickers
        .where(
          (_StickerEntry e) =>
              e.pack.name.toLowerCase().contains(query) ||
              e.sticker.stickerId.toLowerCase().contains(query),
        )
        .toList(growable: false);
  }

  Future<void> _openManager() async {
    await showDialog<void>(
      context: context,
      builder: (BuildContext context) =>
          StickerManagerDialog(state: widget.state),
    );
  }

  Future<void> _send(Sticker sticker) async {
    widget.state.noteStickerUsed(sticker.stickerId);
    Navigator.of(context).pop();
    await widget.onSend(sticker.stickerId);
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Material(
      color: p.surface,
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: p.lineStrong),
      ),
      child: Column(
        children: <Widget>[
          Expanded(child: _content(context, p)),
          Divider(height: 1, color: p.line),
          _bottomBar(context, p),
        ],
      ),
    );
  }

  Widget _content(BuildContext context, MoonPalette p) {
    if (_loading) {
      return Center(
        child: CircularProgressIndicator(strokeWidth: 1.5, color: p.ink3),
      );
    }
    if (_error != null && !widget.state.hasLocalStickerPacks) {
      return _notice(
        context,
        _error!,
        color: p.accent,
        action: '重试',
        onAction: () => _sync(silent: false),
      );
    }
    switch (_view) {
      case _View.recent:
        final List<_StickerEntry> recent = _recent;
        return recent.isEmpty
            ? _notice(context, '还没有最近使用的表情')
            : _grid(context, recent, label: context.tr('最近使用'));
      case _View.search:
        final List<_StickerEntry> matches = _matches;
        return Column(
          children: <Widget>[
            _searchField(context, p),
            Expanded(
              child: matches.isEmpty
                  ? _notice(context, '没有匹配的表情')
                  : _grid(context, matches),
            ),
          ],
        );
      case _View.pack:
        final StickerPack? pack = _selected;
        if (pack == null || pack.stickers.isEmpty) {
          return _notice(
            context,
            pack == null ? '还没有表情包' : '这个表情包还是空的',
            action: '去管理',
            onAction: _openManager,
          );
        }
        return _grid(context, <_StickerEntry>[
          for (final Sticker sticker in pack.stickers)
            _StickerEntry(pack, sticker),
        ], label: pack.isBuiltin ? null : pack.name);
    }
  }

  Widget _searchField(BuildContext context, MoonPalette p) {
    final OutlineInputBorder border = OutlineInputBorder(
      borderRadius: BorderRadius.circular(8),
      borderSide: BorderSide(color: p.line),
    );
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 12, 0),
      child: TextField(
        key: const ValueKey<String>('sticker-search'),
        controller: _search,
        autofocus: true,
        style: TextStyle(fontSize: 12.5, color: p.ink),
        decoration: InputDecoration(
          isDense: true,
          hintText: context.tr('搜索'),
          hintStyle: TextStyle(fontSize: 12.5, color: p.ink3),
          suffixIcon: _search.text.isEmpty
              ? null
              : IconButton(
                  tooltip: context.tr('清除'),
                  visualDensity: VisualDensity.compact,
                  onPressed: _search.clear,
                  icon: Icon(Icons.close, size: 14, color: p.ink3),
                ),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 10,
          ),
          border: border,
          enabledBorder: border,
        ),
      ),
    );
  }

  Widget _bottomBar(BuildContext context, MoonPalette p) {
    final _View view = _view;
    final int? selectedId = _selected?.packId;
    return Container(
      height: 52,
      color: p.surface2,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      child: Row(
        children: <Widget>[
          _BarButton(
            key: const ValueKey<String>('sticker-tab-search'),
            label: context.tr('搜索'),
            selected: view == _View.search,
            onTap: () => setState(() => _picked = _View.search),
            child: Icon(Icons.search, size: 20, color: p.ink2),
          ),
          _BarButton(
            key: const ValueKey<String>('sticker-tab-recent'),
            label: context.tr('最近使用'),
            selected: view == _View.recent,
            onTap: () => setState(() => _picked = _View.recent),
            child: Icon(Icons.schedule, size: 20, color: p.ink2),
          ),
          Expanded(
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: <Widget>[
                for (final StickerPack pack in widget.state.stickerPacks)
                  _BarButton(
                    key: ValueKey<String>('sticker-tab-${pack.packId}'),
                    label: pack.name,
                    showTooltip: !pack.isBuiltin,
                    selected: view == _View.pack && pack.packId == selectedId,
                    onTap: () => setState(() {
                      _picked = _View.pack;
                      _selectedPackId = pack.packId;
                    }),
                    child: StickerPackCover(pack: pack, size: 30),
                  ),
              ],
            ),
          ),
          _BarButton(
            key: const ValueKey<String>('sticker-manage'),
            label: context.tr('管理'),
            selected: false,
            onTap: _openManager,
            child: Icon(Icons.settings_outlined, size: 20, color: p.ink2),
          ),
        ],
      ),
    );
  }

  Widget _notice(
    BuildContext context,
    String text, {
    Color? color,
    String? action,
    VoidCallback? onAction,
  }) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Text(
            context.tr(text),
            style: TextStyle(fontSize: 12.5, color: color ?? context.moon.ink3),
          ),
          if (action != null) ...<Widget>[
            const SizedBox(height: 12),
            MoonButton(
              label: context.tr(action),
              kind: MoonButtonKind.secondary,
              small: true,
              onPressed: onAction,
            ),
          ],
        ],
      ),
    );
  }

  Widget _grid(
    BuildContext context,
    List<_StickerEntry> entries, {
    String? label,
  }) {
    return CustomScrollView(
      // Each tab starts at its own top instead of inheriting the previous offset.
      key: ValueKey<String>('sticker-grid-$_view-${_selected?.packId}'),
      slivers: <Widget>[
        if (label != null)
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            sliver: SliverToBoxAdapter(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11.5, color: context.moon.ink3),
              ),
            ),
          ),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
          sliver: SliverGrid(
            gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: 5,
              mainAxisSpacing: 4,
              crossAxisSpacing: 4,
            ),
            delegate: SliverChildBuilderDelegate((
              BuildContext context,
              int index,
            ) {
              final _StickerEntry entry = entries[index];
              return _StickerTile(
                pack: entry.pack,
                sticker: entry.sticker,
                index: index,
                onTap: () => _send(entry.sticker),
              );
            }, childCount: entries.length),
          ),
        ),
      ],
    );
  }
}

class _StickerEntry {
  const _StickerEntry(this.pack, this.sticker);

  final StickerPack pack;
  final Sticker sticker;
}

class _BarButton extends StatelessWidget {
  const _BarButton({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
    required this.child,
    this.showTooltip = true,
  });

  final String label;
  final bool selected;
  final bool showTooltip;
  final VoidCallback onTap;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Tooltip(
      message: showTooltip ? label : '',
      excludeFromSemantics: true,
      child: Semantics(
        button: true,
        selected: selected,
        label: label,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
          child: Material(
            color: selected ? p.surface : Colors.transparent,
            borderRadius: BorderRadius.circular(8),
            child: InkWell(
              onTap: onTap,
              borderRadius: BorderRadius.circular(8),
              child: SizedBox(
                width: 40,
                height: 40,
                child: Center(child: ExcludeSemantics(child: child)),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 无边框格子：hover 与键盘焦点只加浅底；个人包的 tooltip 显示包名，InkWell 自带键盘激活。
class _StickerTile extends StatelessWidget {
  const _StickerTile({
    required this.pack,
    required this.sticker,
    required this.index,
    required this.onTap,
  });

  final StickerPack pack;
  final Sticker sticker;
  final int index;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Tooltip(
      message: pack.isBuiltin ? '' : pack.name,
      waitDuration: const Duration(milliseconds: 350),
      child: Semantics(
        button: true,
        label: '${pack.name} ${index + 1}',
        child: InkWell(
          key: ValueKey<String>('sticker-${sticker.stickerId}'),
          onTap: onTap,
          borderRadius: BorderRadius.circular(8),
          hoverColor: p.surface2,
          focusColor: p.ink.withValues(alpha: 0.08),
          child: Center(
            child: StickerImage(
              stickerId: sticker.stickerId,
              size: 68,
              errorBuilder: (BuildContext ctx) => Icon(
                Icons.broken_image_outlined,
                size: 28,
                color: ctx.moon.ink3,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
