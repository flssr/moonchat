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
    final int ownPacks = packs
        .where((StickerPack pack) => !pack.isBuiltin)
        .length;
    final bool packLimit = ownPacks >= kStickerPackLimit;
    final bool editable = selected != null && !selected.isBuiltin;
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
                    'n': '$ownPacks',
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
                              Expanded(child: StickerPackLabel(pack: pack)),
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
                          !editable ||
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
                      onPressed: !editable || _busy ? null : _renamePack,
                    ),
                    const SizedBox(width: 4),
                    MoonButton(
                      label: context.tr('删除表情包'),
                      kind: MoonButtonKind.text,
                      small: true,
                      onPressed: !editable || _busy ? null : _deletePack,
                    ),
                    const Spacer(),
                    if (editable)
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
                                if (editable)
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

/// Pack list entry: the built-in pack is shown by its first sticker instead of a name.
class StickerPackLabel extends StatelessWidget {
  const StickerPackLabel({super.key, required this.pack});

  final StickerPack pack;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Widget name = Text(
      pack.name,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(fontSize: 12.5, color: p.ink),
    );
    if (!pack.isBuiltin || pack.stickers.isEmpty) {
      return name;
    }
    return Align(
      alignment: Alignment.centerLeft,
      child: Semantics(
        label: pack.name,
        child: StickerImage(
          stickerId: pack.stickers.first.stickerId,
          size: 36,
          errorBuilder: (_) => name,
        ),
      ),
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
