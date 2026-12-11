import 'dart:async';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../avatars.dart';
import '../i18n/context_tr.dart';
import '../image_processor.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'widgets.dart';

/// 与后端 `StickerServiceImpl` 对齐的额度：只用于界面提示与入口置灰，服务端仍会校验。
const int kStickerPackLimit = 20;
const int kStickerPerPackLimit = 100;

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
                    'n': '${packs.length}',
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

/// 表情管理：新建/重命名/删除包，给选中的包加表情或删表情；成功后本地增量更新，不再整表重拉。
class StickerManagerDialog extends StatefulWidget {
  const StickerManagerDialog({super.key, required this.state});

  final AppState state;

  @override
  State<StickerManagerDialog> createState() => _StickerManagerDialogState();
}

class _StickerManagerDialogState extends State<StickerManagerDialog> {
  int? _selectedPackId;
  bool _loading = false;
  bool _refreshing = false;
  bool _busy = false;
  String? _error;
  String? _stage;

  /// 上传失败后保留原字节与目标包，点「重试上传」复用，不再让用户重新选图。
  /// `_pendingStickerId` 记住首次签发的 ticket id：重试沿用它，服务端「同 id 已存在回
  /// 409」才会命中「已落库」分支，避免同一对象重复插入第二行。
  Uint8List? _pendingBytes;
  String? _pendingType;
  int? _pendingPackId;
  String? _pendingStickerId;
  late List<StickerPack> _observedPacks;

  @override
  void initState() {
    super.initState();
    final bool hasLocal = widget.state.primeStickerCache();
    _observedPacks = widget.state.stickerPacks;
    _loading = !hasLocal;
    widget.state.addListener(_onStateChanged);
    unawaited(_sync(silent: hasLocal, force: false));
  }

  @override
  void dispose() {
    widget.state.removeListener(_onStateChanged);
    super.dispose();
  }

  void _onStateChanged() {
    if (!mounted) {
      return;
    }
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

  Future<void> _createPack() async {
    final String? name = await showDialog<String>(
      context: context,
      builder: (BuildContext context) => const _PackNameDialog(),
    );
    if (name == null || name.trim().isEmpty || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final StickerPack pack = await widget.state.createStickerPack(
        name.trim(),
      );
      if (mounted) {
        setState(() => _selectedPackId = pack.packId);
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _renamePack() async {
    final StickerPack? pack = _selected;
    if (pack == null || _busy) {
      return;
    }
    final String? name = await showDialog<String>(
      context: context,
      builder: (BuildContext context) =>
          _PackNameDialog(title: context.tr('重命名表情包'), initial: pack.name),
    );
    if (name == null || name.trim().isEmpty || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.renameStickerPack(pack.packId, name.trim());
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _addSticker() async {
    final StickerPack? pack = _selected;
    if (pack == null || _busy) {
      return;
    }
    // 与头像侧同规则：进选图器前置忙，双击/回车不能并发第二条流水线。
    setState(() {
      _busy = true;
      _error = null;
    });
    const XTypeGroup images = XTypeGroup(
      label: 'stickers',
      extensions: <String>['jpg', 'jpeg', 'png', 'webp', 'gif'],
    );
    bool pendingReady = false;
    try {
      final XFile? file = await openFile(
        acceptedTypeGroups: const <XTypeGroup>[images],
      );
      if (file == null) {
        return;
      }
      final Uint8List bytes = await file.readAsBytes();
      final String? type = imageContentTypeForName(file.name);
      if (type == null) {
        if (mounted) {
          setState(() => _error = '只支持 JPG、PNG、WebP、GIF');
        }
        return;
      }
      if (mounted) {
        setState(() => _stage = '正在压缩表情');
      }
      // 先压缩再落 pending：本地压缩失败不保留待重试字节（与头像侧一致），
      // 重试上传复用同一份压缩结果，不重压。
      final PreparedImage prepared = await prepareStickerAsync(
        bytes,
        contentType: type,
      );
      if (!mounted) {
        return;
      }
      setState(() {
        _pendingBytes = prepared.bytes;
        _pendingType = prepared.contentType;
        _pendingPackId = pack.packId;
        _pendingStickerId = null;
      });
      pendingReady = true;
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } catch (_) {
      if (mounted) {
        setState(() => _error = '操作失败，请重试');
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _stage = null;
        });
      }
    }
    if (pendingReady) {
      await _uploadPendingSticker();
    }
  }

  Future<void> _uploadPendingSticker() async {
    final Uint8List? bytes = _pendingBytes;
    final String? type = _pendingType;
    final int? packId = _pendingPackId;
    if (bytes == null || type == null || packId == null || _busy) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.uploadSticker(
        packId: packId,
        bytes: bytes,
        contentType: type,
        alreadyPrepared: true,
        reuseStickerId: _pendingStickerId,
        onStage: (String stage) {
          if (mounted) {
            setState(() => _stage = stage);
          }
        },
        onTicketIssued: (String stickerId) {
          // 记住首次签发的 id：重试沿用它才会命中服务端 409「已落库」分支。
          _pendingStickerId = stickerId;
        },
      );
      if (mounted) {
        setState(() {
          _pendingBytes = null;
          _pendingType = null;
          _pendingPackId = null;
          _pendingStickerId = null;
        });
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } catch (_) {
      if (mounted) {
        setState(() => _error = '操作失败，请重试');
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _stage = null;
        });
      }
    }
  }

  Future<void> _deletePack() async {
    final StickerPack? pack = _selected;
    if (pack == null || _busy) {
      return;
    }
    final bool confirmed = await _confirm(
      context.tr('删除表情包？'),
      context.tr('删除后聊天里的旧表情仍会保留'),
    );
    if (!confirmed || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.deleteStickerPack(pack.packId);
      if (mounted) {
        setState(() => _selectedPackId = null);
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _deleteSticker(Sticker sticker) async {
    final StickerPack? pack = _selected;
    if (pack == null || _busy) {
      return;
    }
    final bool confirmed = await _confirm(
      context.tr('删除表情？'),
      context.tr('删除后聊天里的旧表情仍会保留'),
    );
    if (!confirmed || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.deleteSticker(
        packId: pack.packId,
        stickerId: sticker.stickerId,
      );
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<bool> _confirm(String title, String body) async {
    final bool? ok = await showDialog<bool>(
      context: context,
      builder: (BuildContext context) => AlertDialog(
        backgroundColor: context.moon.surface,
        content: Text(
          '$title\n$body',
          style: TextStyle(fontSize: 13, color: context.moon.ink),
        ),
        actions: <Widget>[
          MoonButton(
            label: context.tr('取消'),
            kind: MoonButtonKind.text,
            small: true,
            onPressed: () => Navigator.of(context).pop(false),
          ),
          MoonButton(
            label: context.tr('删除'),
            kind: MoonButtonKind.danger,
            small: true,
            onPressed: () => Navigator.of(context).pop(true),
          ),
        ],
      ),
    );
    return ok == true;
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final StickerPack? selected = _selected;
    return Dialog(
      backgroundColor: p.surface,
      insetPadding: const EdgeInsets.all(24),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: p.line),
      ),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 620, maxHeight: 500),
        child: Column(
          children: <Widget>[
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 12, 12, 8),
              child: Row(
                children: <Widget>[
                  Text(
                    context.tr('表情包管理'),
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: p.ink,
                    ),
                  ),
                  const Spacer(),
                  IconButton(
                    key: const ValueKey<String>('sticker-manager-refresh'),
                    tooltip: context.tr('刷新'),
                    visualDensity: VisualDensity.compact,
                    onPressed: _refreshing || _loading || _busy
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
            Expanded(child: _body(context, p, selected)),
          ],
        ),
      ),
    );
  }

  Widget _body(BuildContext context, MoonPalette p, StickerPack? selected) {
    if (_loading) {
      return Center(
        child: CircularProgressIndicator(strokeWidth: 1.5, color: p.ink3),
      );
    }
    final List<StickerPack> packs = widget.state.stickerPacks;
    final bool packLimit = packs.length >= kStickerPackLimit;
    return Row(
      children: <Widget>[
        SizedBox(
          width: 160,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.fromLTRB(8, 8, 8, 2),
                child: MoonButton(
                  label: context.tr('新建表情包'),
                  kind: MoonButtonKind.secondary,
                  small: true,
                  onPressed: _busy || packLimit ? null : _createPack,
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
                child: MonoText(
                  trArgs(context, '表情包 {n}/{limit}', <String, String>{
                    'n': '${packs.length}',
                    'limit': '$kStickerPackLimit',
                  }),
                ),
              ),
              if (packLimit)
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
                  child: Text(
                    trArgs(context, '表情包已满 {limit} 个', <String, String>{
                      'limit': '$kStickerPackLimit',
                    }),
                    style: TextStyle(fontSize: 10.5, color: p.accent),
                  ),
                ),
              Expanded(
                child: ListView(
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
                          color: pack.packId == selected?.packId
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
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                Row(
                  children: <Widget>[
                    MoonButton(
                      label: context.tr('添加表情'),
                      small: true,
                      busy: _busy,
                      onPressed:
                          selected == null ||
                              _busy ||
                              selected.stickers.length >= kStickerPerPackLimit
                          ? null
                          : _addSticker,
                    ),
                    const SizedBox(width: 4),
                    // 重试只跟着目标包显示：切到别的包不再给出「会传进上一个包」的按钮。
                    if (_pendingBytes != null &&
                        _pendingPackId == selected?.packId)
                      MoonButton(
                        label: context.tr('重试上传'),
                        kind: MoonButtonKind.secondary,
                        small: true,
                        onPressed: _busy ? null : _uploadPendingSticker,
                      ),
                    if (_pendingBytes != null &&
                        _pendingPackId == selected?.packId)
                      const SizedBox(width: 4),
                    MoonButton(
                      label: context.tr('重命名'),
                      kind: MoonButtonKind.text,
                      small: true,
                      onPressed: selected == null || _busy ? null : _renamePack,
                    ),
                    const SizedBox(width: 4),
                    MoonButton(
                      label: context.tr('删除表情包'),
                      kind: MoonButtonKind.text,
                      small: true,
                      onPressed: selected == null || _busy ? null : _deletePack,
                    ),
                    const Spacer(),
                    if (selected != null)
                      MonoText(
                        trArgs(context, '本包 {n}/{limit}', <String, String>{
                          'n': '${selected.stickers.length}',
                          'limit': '$kStickerPerPackLimit',
                        }),
                      ),
                  ],
                ),
                if (selected != null &&
                    selected.stickers.length >= kStickerPerPackLimit)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      trArgs(context, '本包已满 {limit} 个', <String, String>{
                        'limit': '$kStickerPerPackLimit',
                      }),
                      style: TextStyle(fontSize: 10.5, color: p.accent),
                    ),
                  ),
                if (_error != null) ...<Widget>[
                  const SizedBox(height: 8),
                  Text(
                    context.tr(_error!),
                    style: TextStyle(fontSize: 11.5, color: p.accent),
                  ),
                ],
                if (_stage != null) ...<Widget>[
                  const SizedBox(height: 6),
                  Text(
                    context.tr(_stage!),
                    style: TextStyle(fontSize: 10.5, color: p.ink3),
                  ),
                ],
                const SizedBox(height: 10),
                Expanded(
                  child: selected == null || selected.stickers.isEmpty
                      ? Center(
                          child: Text(
                            context.tr('这个表情包还是空的'),
                            style: TextStyle(fontSize: 12, color: p.ink3),
                          ),
                        )
                      : GridView.builder(
                          gridDelegate:
                              const SliverGridDelegateWithMaxCrossAxisExtent(
                                maxCrossAxisExtent: 84,
                                mainAxisSpacing: 8,
                                crossAxisSpacing: 8,
                              ),
                          itemCount: selected.stickers.length,
                          itemBuilder: (BuildContext context, int index) {
                            final Sticker sticker = selected.stickers[index];
                            return Stack(
                              children: <Widget>[
                                Positioned.fill(
                                  child: Container(
                                    padding: const EdgeInsets.all(4),
                                    decoration: BoxDecoration(
                                      border: Border.all(color: p.line),
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: StickerImage(
                                      stickerId: sticker.stickerId,
                                      size: 52,
                                      errorBuilder: (BuildContext ctx) => Icon(
                                        Icons.broken_image_outlined,
                                        size: 26,
                                        color: ctx.moon.ink3,
                                      ),
                                    ),
                                  ),
                                ),
                                Positioned(
                                  right: 0,
                                  top: 0,
                                  child: InkWell(
                                    onTap: _busy
                                        ? null
                                        : () => _deleteSticker(sticker),
                                    child: Container(
                                      padding: const EdgeInsets.all(2),
                                      decoration: BoxDecoration(
                                        color: p.surface,
                                        shape: BoxShape.circle,
                                        border: Border.all(color: p.line),
                                      ),
                                      child: Icon(
                                        Icons.close,
                                        size: 12,
                                        color: p.ink3,
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            );
                          },
                        ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// 包名输入：控制器归弹窗自己所有，退出动画结束前不会被提前 dispose。
class _PackNameDialog extends StatefulWidget {
  const _PackNameDialog({this.title, this.initial});

  final String? title;
  final String? initial;

  @override
  State<_PackNameDialog> createState() => _PackNameDialogState();
}

class _PackNameDialogState extends State<_PackNameDialog> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initial,
  );

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: context.moon.surface,
      title: Text(
        widget.title ?? context.tr('新建表情包'),
        style: const TextStyle(fontSize: 15),
      ),
      content: TextField(
        controller: _controller,
        autofocus: true,
        maxLength: 20,
        decoration: InputDecoration(hintText: context.tr('表情包名字')),
        onSubmitted: (String value) => Navigator.of(context).pop(value),
      ),
      actions: <Widget>[
        MoonButton(
          label: context.tr('取消'),
          kind: MoonButtonKind.text,
          small: true,
          onPressed: () => Navigator.of(context).pop(),
        ),
        MoonButton(
          label: context.tr('确定'),
          small: true,
          onPressed: () => Navigator.of(context).pop(_controller.text),
        ),
      ],
    );
  }
}
