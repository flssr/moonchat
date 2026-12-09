import 'dart:async';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';

import '../api/api_client.dart';
import '../api/models.dart';
import '../avatars.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'widgets.dart';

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

  Future<void> _openManager() async {
    await showDialog<void>(
      context: context,
      builder: (BuildContext context) =>
          StickerManagerDialog(state: widget.state),
    );
  }

  Future<void> _send(String stickerId) async {
    Navigator.of(context).pop();
    await widget.onSend(stickerId);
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
        constraints: const BoxConstraints(maxWidth: 520, maxHeight: 440),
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
            Expanded(child: _body(context, p)),
          ],
        ),
      ),
    );
  }

  Widget _body(BuildContext context, MoonPalette p) {
    if (_loading) {
      return Center(
        child: CircularProgressIndicator(strokeWidth: 1.5, color: p.ink3),
      );
    }
    if (_error != null && !widget.state.hasLocalStickerPacks) {
      return Center(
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
      );
    }
    final List<StickerPack> packs = widget.state.stickerPacks;
    if (packs.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Text(
              context.tr('还没有表情包'),
              style: TextStyle(fontSize: 13, color: p.ink3),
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
    final StickerPack selected = _selected!;
    return Row(
      children: <Widget>[
        Container(
          width: 132,
          decoration: BoxDecoration(
            border: Border(right: BorderSide(color: p.line)),
          ),
          child: ListView(
            padding: const EdgeInsets.symmetric(vertical: 8),
            children: <Widget>[
              for (final StickerPack pack in packs)
                InkWell(
                  onTap: () => setState(() => _selectedPackId = pack.packId),
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 12,
                      vertical: 9,
                    ),
                    color: pack.packId == selected.packId
                        ? p.surface2
                        : Colors.transparent,
                    child: Text(
                      pack.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, color: p.ink),
                    ),
                  ),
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
                  gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                    crossAxisCount: 4,
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                  ),
                  itemCount: selected.stickers.length,
                  itemBuilder: (BuildContext context, int index) {
                    final Sticker sticker = selected.stickers[index];
                    return InkWell(
                      key: ValueKey<String>('sticker-${sticker.stickerId}'),
                      onTap: () => _send(sticker.stickerId),
                      borderRadius: BorderRadius.circular(8),
                      child: Container(
                        padding: const EdgeInsets.all(4),
                        decoration: BoxDecoration(
                          border: Border.all(color: p.line),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: StickerImage(
                          stickerId: sticker.stickerId,
                          size: 56,
                          errorBuilder: (BuildContext ctx) => Icon(
                            Icons.broken_image_outlined,
                            size: 28,
                            color: ctx.moon.ink3,
                          ),
                        ),
                      ),
                    );
                  },
                ),
        ),
      ],
    );
  }
}

/// 表情管理：新建/删除包，给选中的包加表情或删表情；成功后本地增量更新，不再整表重拉。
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
      builder: (BuildContext context) => const _NewPackDialog(),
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

  Future<void> _addSticker() async {
    final StickerPack? pack = _selected;
    if (pack == null || _busy) {
      return;
    }
    const XTypeGroup images = XTypeGroup(
      label: 'stickers',
      extensions: <String>['jpg', 'jpeg', 'png', 'webp', 'gif'],
    );
    final XFile? file = await openFile(
      acceptedTypeGroups: const <XTypeGroup>[images],
    );
    if (file == null) {
      return;
    }
    final Uint8List bytes = await file.readAsBytes();
    final String? type = imageContentTypeForName(file.name);
    if (type == null) {
      setState(() => _error = '只支持 JPG、PNG、WebP、GIF');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.uploadSticker(
        packId: pack.packId,
        bytes: bytes,
        contentType: type,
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
        constraints: const BoxConstraints(maxWidth: 560, maxHeight: 480),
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
    return Row(
      children: <Widget>[
        Container(
          width: 150,
          decoration: BoxDecoration(
            border: Border(right: BorderSide(color: p.line)),
          ),
          child: Column(
            children: <Widget>[
              Padding(
                padding: const EdgeInsets.all(8),
                child: MoonButton(
                  label: context.tr('新建表情包'),
                  kind: MoonButtonKind.secondary,
                  small: true,
                  onPressed: _busy ? null : _createPack,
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
                          child: Text(
                            pack.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12.5, color: p.ink),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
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
                      onPressed: selected == null || _busy ? null : _addSticker,
                    ),
                    const SizedBox(width: 8),
                    MoonButton(
                      label: context.tr('删除表情包'),
                      kind: MoonButtonKind.text,
                      small: true,
                      onPressed: selected == null || _busy ? null : _deletePack,
                    ),
                    const Spacer(),
                    if (_busy)
                      SizedBox(
                        width: 14,
                        height: 14,
                        child: CircularProgressIndicator(
                          strokeWidth: 1.5,
                          color: p.ink3,
                        ),
                      ),
                  ],
                ),
                if (_error != null) ...<Widget>[
                  const SizedBox(height: 8),
                  Text(
                    context.tr(_error!),
                    style: TextStyle(fontSize: 11.5, color: p.accent),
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
                              const SliverGridDelegateWithFixedCrossAxisCount(
                                crossAxisCount: 4,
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

/// 新建包的名字输入：控制器归弹窗自己所有，退出动画结束前不会被提前 dispose。
class _NewPackDialog extends StatefulWidget {
  const _NewPackDialog();

  @override
  State<_NewPackDialog> createState() => _NewPackDialogState();
}

class _NewPackDialogState extends State<_NewPackDialog> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: context.moon.surface,
      title: Text(context.tr('新建表情包'), style: const TextStyle(fontSize: 15)),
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
