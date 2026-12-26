import 'dart:async';

import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'sticker_manager_dialog.dart';
import 'widgets.dart';

export 'sticker_manager_dialog.dart'
    show StickerManagerDialog, kStickerPackLimit, kStickerPerPackLimit;

/// 会话输入框旁的表情面板：打开先渲染本地副本，再按 ETag 静默确认版本（未变化不重绘）；
/// 选一个表情后关闭面板并把 `[sticker:uuid]` 发给当前会话。
Future<void> showStickerPanel(
  BuildContext context,
  AppState state, {
  required Future<void> Function(String stickerId) onSend,
}) {
  return showDialog<void>(
    context: context,
    builder: (BuildContext context) =>
        StickerPanel(state: state, onSend: onSend),
  );
}

class StickerPanel extends StatefulWidget {
  const StickerPanel({super.key, required this.state, required this.onSend});

  final AppState state;
  final Future<void> Function(String stickerId) onSend;

  @override
  State<StickerPanel> createState() => _StickerPanelState();
}

class _StickerPanelState extends State<StickerPanel> {
  final TextEditingController _search = TextEditingController();

  int _tab = 0;
  int? _selectedPackId;
  bool _loading = false;
  bool _refreshing = false;
  String? _error;
  late List<StickerPack> _observedPacks;

  @override
  void initState() {
    super.initState();
    final bool hasLocal = widget.state.primeStickerCache();
    _observedPacks = widget.state.stickerPacks;
    _loading = !hasLocal;
    widget.state.addListener(_onStateChanged);
    unawaited(_sync(silent: hasLocal, force: false));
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

  Future<void> _sync({required bool silent, required bool force}) async {
    if (force) {
      setState(() {
        _refreshing = true;
        _error = null;
      });
    } else if (!silent) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      await widget.state.loadStickerPacks(force: force);
      if (!mounted) {
        return;
      }
      if (!silent || force) {
        _observedPacks = widget.state.stickerPacks;
        setState(() {
          _loading = false;
          _refreshing = false;
          _error = null;
        });
      }
    } on ApiException catch (e) {
      if (!mounted) {
        return;
      }
      if (silent && !force) {
        // 静默版本检查离线/失败时保留本地副本，不打断用户选表情。
        return;
      }
      setState(() {
        _loading = false;
        _refreshing = false;
        _error = e.displayText;
      });
    }
  }

  StickerPack? get _selected {
    final List<StickerPack> packs = widget.state.stickerPacks;
    if (packs.isEmpty) {
      return null;
    }
    for (final StickerPack pack in packs) {
      if (pack.packId == _selectedPackId) {
        return pack;
      }
    }
    return packs.first;
  }

  String get _query => _search.text.trim().toLowerCase();

  /// 最近使用：按本机偏好顺序取还在列表里的表情；删除或换号的旧 id 自动跳过。
  List<_StickerEntry> get _recent {
    final Map<String, _StickerEntry> all = <String, _StickerEntry>{
      for (final StickerPack pack in widget.state.stickerPacks)
        for (final Sticker sticker in pack.stickers)
          sticker.stickerId: _StickerEntry(pack, sticker),
    };
    return <_StickerEntry>[
      for (final String id in widget.state.recentStickerIds)
        if (all[id] != null) all[id]!,
    ];
  }

  List<_StickerEntry> get _allStickers => <_StickerEntry>[
    for (final StickerPack pack in widget.state.stickerPacks)
      for (final Sticker sticker in pack.stickers) _StickerEntry(pack, sticker),
  ];

  List<_StickerEntry> _filtered(List<_StickerEntry> entries) {
    if (_query.isEmpty) {
      return entries;
    }
    return entries
        .where(
          (_StickerEntry e) =>
              e.pack.name.toLowerCase().contains(_query) ||
              e.sticker.stickerId.toLowerCase().contains(_query),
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
    return Dialog(
      backgroundColor: p.surface,
      insetPadding: const EdgeInsets.all(24),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: p.line),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 600, maxHeight: 500),
        child: Column(
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 12, 8),
              child: Row(
                children: <Widget>[
                  Text(
                    context.tr('表情'),
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: p.ink,
                    ),
                  ),
                  const Spacer(),
                  IconButton(
                    key: const ValueKey<String>('sticker-refresh'),
                    tooltip: context.tr('刷新'),
                    visualDensity: VisualDensity.compact,
                    onPressed: _refreshing || _loading
                        ? null
                        : () => _sync(silent: false, force: true),
                    icon: _refreshing
                        ? SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(
                              strokeWidth: 1.5,
                              color: p.ink3,
                            ),
                          )
                        : Icon(Icons.refresh, size: 16, color: p.ink3),
                  ),
                  MoonButton(
                    label: context.tr('管理'),
                    kind: MoonButtonKind.text,
                    small: true,
                    onPressed: _openManager,
                  ),
                  IconButton(
                    tooltip: context.tr('关闭'),
                    visualDensity: VisualDensity.compact,
                    onPressed: () => Navigator.of(context).pop(),
                    icon: Icon(Icons.close, size: 16, color: p.ink3),
                  ),
                ],
              ),
            ),
            Divider(height: 1, color: p.line),
            if (_error != null && widget.state.hasLocalStickerPacks)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    context.tr(_error!),
                    style: TextStyle(fontSize: 11.5, color: p.accent),
                  ),
                ),
              ),
            _tabs(context, p),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
              child: TextField(
                key: const ValueKey<String>('sticker-search'),
                controller: _search,
                style: TextStyle(fontSize: 12.5, color: p.ink),
                decoration: InputDecoration(
                  isDense: true,
                  hintText: context.tr('搜索'),
                  hintStyle: TextStyle(fontSize: 12.5, color: p.ink3),
                  prefixIcon: Icon(Icons.search, size: 16, color: p.ink3),
                  prefixIconConstraints: const BoxConstraints(
                    minWidth: 34,
                    minHeight: 34,
                  ),
                  suffixIcon: _search.text.isEmpty
                      ? null
                      : IconButton(
                          tooltip: context.tr('清除'),
                          visualDensity: VisualDensity.compact,
                          onPressed: _search.clear,
                          icon: Icon(Icons.close, size: 14, color: p.ink3),
                        ),
                  contentPadding: const EdgeInsets.symmetric(vertical: 8),
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(8),
                    borderSide: BorderSide(color: p.line),
                  ),
                  enabledBorder: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(8),
                    borderSide: BorderSide(color: p.line),
                  ),
                ),
              ),
            ),
            Divider(height: 1, color: p.line),
            Expanded(
              child: _loading
                  ? Center(
                      child: CircularProgressIndicator(
                        strokeWidth: 1.5,
                        color: p.ink3,
                      ),
                    )
                  : _error != null && !widget.state.hasLocalStickerPacks
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: <Widget>[
                          Text(
                            context.tr(_error!),
                            style: TextStyle(fontSize: 12, color: p.accent),
                          ),
                          const SizedBox(height: 10),
                          MoonButton(
                            label: context.tr('重试'),
                            small: true,
                            onPressed: () => _sync(silent: false, force: true),
                          ),
                        ],
                      ),
                    )
                  : IndexedStack(
                      index: _tab,
                      children: <Widget>[
                        _allTab(context, p),
                        _packsTab(context, p),
                      ],
                    ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _tabs(BuildContext context, MoonPalette p) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Row(
        children: <Widget>[
          _TabButton(
            label: context.tr('表情'),
            selected: _tab == 0,
            onTap: () => setState(() => _tab = 0),
          ),
          const SizedBox(width: 16),
          _TabButton(
            label: context.tr('表情包'),
            selected: _tab == 1,
            onTap: () => setState(() => _tab = 1),
          ),
        ],
      ),
    );
  }

  Widget _allTab(BuildContext context, MoonPalette p) {
    final List<StickerPack> packs = widget.state.stickerPacks;
    if (packs.isEmpty) {
      return _empty(context);
    }
    final List<_StickerEntry> all = _filtered(_allStickers);
    final List<_StickerEntry> recent = _query.isEmpty ? _recent : const [];
    if (all.isEmpty) {
      if (_query.isEmpty) {
        return _empty(context, title: '这个表情包还是空的');
      }
      return Center(
        child: Text(
          context.tr('没有匹配的表情'),
          style: TextStyle(fontSize: 12, color: p.ink3),
        ),
      );
    }
    return CustomScrollView(
      slivers: <Widget>[
        if (recent.isNotEmpty) ...<Widget>[
          _sliverLabel(context, '最近使用'),
          _sliverGrid(context, recent),
        ],
        _sliverLabel(context, '全部表情'),
        _sliverGrid(context, all),
        const SliverToBoxAdapter(child: SizedBox(height: 12)),
      ],
    );
  }

  Widget _packsTab(BuildContext context, MoonPalette p) {
    final List<StickerPack> packs = widget.state.stickerPacks;
    if (packs.isEmpty) {
      return _empty(context);
    }
    if (_query.isNotEmpty) {
      final List<_StickerEntry> matches = _filtered(_allStickers);
      if (matches.isEmpty) {
        return Center(
          child: Text(
            context.tr('没有匹配的表情'),
            style: TextStyle(fontSize: 12, color: p.ink3),
          ),
        );
      }
      return CustomScrollView(slivers: <Widget>[_sliverGrid(context, matches)]);
    }
    final StickerPack selected = _selected!;
    return Row(
      children: <Widget>[
        SizedBox(
          width: 148,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
                child: MonoText(
                  trArgs(context, '表情包 {n}/{limit}', <String, String>{
                    'n':
                        '${packs.where((StickerPack pack) => !pack.isBuiltin).length}',
                    'limit': '$kStickerPackLimit',
                  }),
                ),
              ),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.only(bottom: 8),
                  children: <Widget>[
                    for (final StickerPack pack in packs)
                      InkWell(
                        onTap: () =>
                            setState(() => _selectedPackId = pack.packId),
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 9,
                          ),
                          color: pack.packId == selected.packId
                              ? p.surface2
                              : Colors.transparent,
                          child: Row(
                            children: <Widget>[
                              Expanded(
                                child: Text(
                                  pack.name,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 12.5,
                                    color: p.ink,
                                  ),
                                ),
                              ),
                              MonoText('${pack.stickers.length}'),
                            ],
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
        Container(width: 1, color: p.line),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
                child: Row(
                  children: <Widget>[
                    Expanded(
                      child: Text(
                        selected.name,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: p.ink,
                        ),
                      ),
                    ),
                    if (!selected.isBuiltin)
                      MonoText(
                        trArgs(context, '本包 {n}/{limit}', <String, String>{
                          'n': '${selected.stickers.length}',
                          'limit': '$kStickerPerPackLimit',
                        }),
                      ),
                  ],
                ),
              ),
              Expanded(
                child: selected.stickers.isEmpty
                    ? Center(
                        child: Text(
                          context.tr('这个表情包还是空的'),
                          style: TextStyle(fontSize: 12, color: p.ink3),
                        ),
                      )
                    : GridView.builder(
                        padding: const EdgeInsets.all(12),
                        gridDelegate:
                            const SliverGridDelegateWithMaxCrossAxisExtent(
                              maxCrossAxisExtent: 84,
                              mainAxisSpacing: 8,
                              crossAxisSpacing: 8,
                            ),
                        itemCount: selected.stickers.length,
                        itemBuilder: (BuildContext context, int index) {
                          final Sticker sticker = selected.stickers[index];
                          return _StickerTile(
                            packName: selected.name,
                            sticker: sticker,
                            index: index,
                            onTap: () => _send(sticker),
                          );
                        },
                      ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _empty(BuildContext context, {String title = '还没有表情包'}) {
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: <Widget>[
          Text(
            context.tr(title),
            style: TextStyle(fontSize: 13, color: context.moon.ink3),
          ),
          const SizedBox(height: 12),
          MoonButton(
            label: context.tr('去管理'),
            kind: MoonButtonKind.secondary,
            small: true,
            onPressed: _openManager,
          ),
        ],
      ),
    );
  }

  Widget _sliverLabel(BuildContext context, String key) {
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
        child: Text(
          context.tr(key),
          style: TextStyle(
            fontSize: 10,
            letterSpacing: 1.1,
            color: context.moon.ink3,
          ),
        ),
      ),
    );
  }

  Widget _sliverGrid(BuildContext context, List<_StickerEntry> entries) {
    return SliverPadding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      sliver: SliverGrid(
        gridDelegate: const SliverGridDelegateWithMaxCrossAxisExtent(
          maxCrossAxisExtent: 84,
          mainAxisSpacing: 8,
          crossAxisSpacing: 8,
        ),
        delegate: SliverChildBuilderDelegate((BuildContext context, int index) {
          final _StickerEntry entry = entries[index];
          return _StickerTile(
            packName: entry.pack.name,
            sticker: entry.sticker,
            index: index,
            onTap: () => _send(entry.sticker),
          );
        }, childCount: entries.length),
      ),
    );
  }
}

class _StickerEntry {
  const _StickerEntry(this.pack, this.sticker);

  final StickerPack pack;
  final Sticker sticker;
}

class _TabButton extends StatelessWidget {
  const _TabButton({
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(6),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: <Widget>[
              Text(
                label,
                style: TextStyle(
                  fontSize: 12.5,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
                  color: selected ? p.ink : p.ink3,
                ),
              ),
              const SizedBox(height: 3),
              Container(
                height: 2,
                width: 18,
                color: selected ? p.ink : Colors.transparent,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 固定尺寸格子：hover 轻微放大、tooltip 显示所属包名；InkWell 自带键盘激活。
class _StickerTile extends StatefulWidget {
  const _StickerTile({
    required this.packName,
    required this.sticker,
    required this.index,
    required this.onTap,
  });

  final String packName;
  final Sticker sticker;
  final int index;
  final VoidCallback onTap;

  @override
  State<_StickerTile> createState() => _StickerTileState();
}

class _StickerTileState extends State<_StickerTile> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Tooltip(
      message: widget.packName,
      waitDuration: const Duration(milliseconds: 350),
      child: Semantics(
        button: true,
        label: '${widget.packName} ${widget.index + 1}',
        child: MouseRegion(
          onEnter: (_) => setState(() => _hover = true),
          onExit: (_) => setState(() => _hover = false),
          child: AnimatedScale(
            scale: _hover ? 1.08 : 1,
            duration: const Duration(milliseconds: 120),
            curve: Curves.easeOut,
            child: InkWell(
              key: ValueKey<String>('sticker-${widget.sticker.stickerId}'),
              onTap: widget.onTap,
              borderRadius: BorderRadius.circular(8),
              focusColor: p.ink.withValues(alpha: 0.08),
              child: Container(
                padding: const EdgeInsets.all(4),
                decoration: BoxDecoration(
                  border: Border.all(color: _hover ? p.lineStrong : p.line),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Center(
                  child: StickerImage(
                    stickerId: widget.sticker.stickerId,
                    size: 56,
                    errorBuilder: (BuildContext ctx) => Icon(
                      Icons.broken_image_outlined,
                      size: 28,
                      color: ctx.moon.ink3,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
