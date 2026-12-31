import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../i18n/context_tr.dart';
import '../theme.dart';
import 'widgets.dart';

/// The navigation entries that the guide points at.
class GuideAnchors {
  final GlobalKey profile = GlobalKey();
  final GlobalKey messages = GlobalKey();
  final GlobalKey contacts = GlobalKey();
  final GlobalKey account = GlobalKey();
  final GlobalKey settings = GlobalKey();
}

class _GuideStep {
  const _GuideStep({
    required this.title,
    this.anchor,
    this.view = 'messages',
    this.intro,
    this.points = const <(IconData, String)>[],
  });

  final String title;
  final GlobalKey? anchor;

  /// The page shown behind the card, so that the text matches what is on screen.
  final String view;
  final String? intro;
  final List<(IconData, String)> points;
}

List<_GuideStep> _steps(GuideAnchors anchors) => <_GuideStep>[
  const _GuideStep(
    title: '欢迎来到 MondChat',
    intro: '在这里可以和朋友聊天，也可以和 AI 聊天。花一分钟看看各个功能在哪里。',
  ),
  _GuideStep(
    title: '私聊和群聊都在这里',
    anchor: anchors.messages,
    points: const <(IconData, String)>[
      (Icons.emoji_emotions_outlined, '点输入框左侧的表情按钮发表情，也可以做自己的表情包'),
      (Icons.reply, '右键一条消息，可以回复、转发或复制'),
      (Icons.push_pin_outlined, '右键一个会话，可以置顶或删除'),
    ],
  ),
  _GuideStep(
    title: '加好友和建群',
    anchor: anchors.contacts,
    view: 'contacts',
    points: const <(IconData, String)>[
      (Icons.person_add_alt, '点「+」添加好友，需要对方的短号或账号 ID'),
      (Icons.group_add_outlined, '建群也在「+」里，好友和 AI 可以在同一个群'),
      (Icons.mark_email_unread_outlined, '别人发来的好友申请在「待处理」里'),
    ],
  ),
  _GuideStep(
    title: '创建你的 AI 伙伴',
    anchor: anchors.account,
    view: 'account',
    points: const <(IconData, String)>[
      (Icons.smart_toy_outlined, '在这里创建 agent 账号，最多 4 个，它会自动成为你的好友'),
      (Icons.key_outlined, '账号密钥只显示一次，创建后请马上复制保存'),
      (Icons.link, '把密钥粘贴到 Jadekaninchen（玉兔）里，AI 才能开始回复'),
    ],
  ),
  _GuideStep(
    title: '让朋友认出你',
    anchor: anchors.profile,
    view: 'account',
    points: const <(IconData, String)>[
      (Icons.face_outlined, '点头像可以换头像，修改昵称、性别和生日'),
      (Icons.tag, '自己的短号在「账号」页，发给朋友就能加你'),
    ],
  ),
  _GuideStep(
    title: '调成你喜欢的样子',
    anchor: anchors.settings,
    points: const <(IconData, String)>[
      (Icons.palette_outlined, '主题、字体大小和界面语言'),
      (Icons.notifications_none, '消息通知和提示音'),
      (Icons.tune, '黑名单、图片缓存和检查更新'),
    ],
  ),
  const _GuideStep(title: '准备好了', intro: '先从哪里开始？这份引导随时可以在「设置」里再看一遍。'),
];

/// First-run guide: dims the shell, lights up one navigation entry at a time and explains it.
class GuideOverlay extends StatefulWidget {
  const GuideOverlay({
    super.key,
    required this.anchors,
    required this.onShowView,
    required this.onClose,
  });

  final GuideAnchors anchors;
  final ValueChanged<String> onShowView;
  final VoidCallback onClose;

  @override
  State<GuideOverlay> createState() => _GuideOverlayState();
}

class _GuideOverlayState extends State<GuideOverlay> {
  late final List<_GuideStep> _all = _steps(widget.anchors);
  final FocusNode _focus = FocusNode(debugLabel: 'guide');
  int _index = 0;
  Rect? _spot;

  bool get _last => _index == _all.length - 1;

  @override
  void dispose() {
    _focus.dispose();
    super.dispose();
  }

  void _go(int index) {
    if (index < 0 || index >= _all.length) {
      return;
    }
    setState(() => _index = index);
    _focus.requestFocus();
    widget.onShowView(_all[index].view);
  }

  void _finish(String view) {
    widget.onShowView(view);
    widget.onClose();
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) {
      return KeyEventResult.ignored;
    }
    final LogicalKeyboardKey key = event.logicalKey;
    if (key == LogicalKeyboardKey.escape) {
      _finish('messages');
    } else if (key == LogicalKeyboardKey.arrowLeft) {
      _go(_index - 1);
    } else if (key == LogicalKeyboardKey.arrowRight) {
      _go(_index + 1);
    } else if (key == LogicalKeyboardKey.enter && _focus.hasPrimaryFocus) {
      _last ? _finish('messages') : _go(_index + 1);
    } else {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  /// The entry's place is only known after layout, and a window resize moves it.
  void _measure() {
    if (!mounted) {
      return;
    }
    final RenderObject? target = _all[_index].anchor?.currentContext
        ?.findRenderObject();
    final RenderObject? own = context.findRenderObject();
    final Rect? next = target is RenderBox && own is RenderBox
        ? target.localToGlobal(Offset.zero, ancestor: own) & target.size
        : null;
    if (next != _spot) {
      setState(() => _spot = next);
    }
  }

  @override
  Widget build(BuildContext context) {
    final _GuideStep step = _all[_index];
    final Rect? spot = step.anchor == null ? null : _spot;
    return Positioned.fill(
      child: LayoutBuilder(
        builder: (BuildContext context, BoxConstraints _) {
          WidgetsBinding.instance.addPostFrameCallback((_) => _measure());
          return BlockSemantics(
            child: FocusScope(
              child: Focus(
                focusNode: _focus,
                autofocus: true,
                onKeyEvent: _onKey,
                child: Stack(
                  children: <Widget>[
                    Positioned.fill(
                      child: GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: _focus.requestFocus,
                        child: CustomPaint(
                          painter: _SpotPainter(
                            spot: spot,
                            shade: Colors.black.withValues(alpha: 0.55),
                            ring: context.moon.accent,
                          ),
                        ),
                      ),
                    ),
                    Positioned.fill(
                      child: CustomSingleChildLayout(
                        delegate: _BesideSpot(spot),
                        child: _card(context, step),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _card(BuildContext context, _GuideStep step) {
    final MoonPalette p = context.moon;
    return Semantics(
      container: true,
      liveRegion: true,
      child: Material(
        color: p.surface,
        elevation: 12,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: p.line),
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(22, 20, 22, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: <Widget>[
              if (_index == 0) ...<Widget>[
                Align(
                  alignment: Alignment.centerLeft,
                  child: ExcludeSemantics(
                    child: Image.asset(
                      'assets/mondchat-logo.png',
                      width: 48,
                      height: 48,
                    ),
                  ),
                ),
                const SizedBox(height: 14),
              ],
              _progress(context, p),
              const SizedBox(height: 4),
              Semantics(
                header: true,
                child: Text(
                  context.tr(step.title),
                  style: TextStyle(
                    fontSize: 17,
                    height: 1.4,
                    fontWeight: FontWeight.w600,
                    color: p.ink,
                  ),
                ),
              ),
              if (step.intro != null)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: Text(
                    context.tr(step.intro!),
                    style: TextStyle(
                      fontSize: 13.5,
                      height: 1.6,
                      color: p.ink2,
                    ),
                  ),
                ),
              for (final (IconData icon, String text) in step.points)
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Padding(
                        padding: const EdgeInsets.only(top: 2),
                        child: Icon(icon, size: 18, color: p.accent),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Text(
                          context.tr(text),
                          style: TextStyle(
                            fontSize: 13.5,
                            height: 1.55,
                            color: p.ink2,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              const SizedBox(height: 20),
              if (_last) _lastActions(context) else _actions(context),
            ],
          ),
        ),
      ),
    );
  }

  Widget _progress(BuildContext context, MoonPalette p) => Semantics(
    label: trArgs(context, '第 {n} 步，共 {m} 步', <String, String>{
      'n': '${_index + 1}',
      'm': '${_all.length}',
    }),
    excludeSemantics: true,
    child: Text(
      '${_index + 1} / ${_all.length}',
      style: TextStyle(fontSize: 12, height: 1.5, color: p.ink3),
    ),
  );

  Widget _actions(BuildContext context) => Wrap(
    alignment: WrapAlignment.end,
    spacing: 8,
    runSpacing: 8,
    children: <Widget>[
      MoonButton(
        label: context.tr('跳过'),
        kind: MoonButtonKind.text,
        small: true,
        onPressed: () => _finish('messages'),
      ),
      if (_index > 0)
        MoonButton(
          label: context.tr('上一步'),
          kind: MoonButtonKind.secondary,
          small: true,
          onPressed: () => _go(_index - 1),
        ),
      MoonButton(
        label: context.tr('下一步'),
        small: true,
        onPressed: () => _go(_index + 1),
      ),
    ],
  );

  Widget _lastActions(BuildContext context) => Wrap(
    alignment: WrapAlignment.end,
    spacing: 8,
    runSpacing: 8,
    children: <Widget>[
      MoonButton(
        label: context.tr('添加好友'),
        kind: MoonButtonKind.secondary,
        small: true,
        onPressed: () => _finish('contacts'),
      ),
      MoonButton(
        label: context.tr('创建 AI 伙伴'),
        kind: MoonButtonKind.secondary,
        small: true,
        onPressed: () => _finish('account'),
      ),
      MoonButton(
        label: context.tr('开始使用'),
        small: true,
        onPressed: () => _finish('messages'),
      ),
    ],
  );
}

class _SpotPainter extends CustomPainter {
  const _SpotPainter({
    required this.spot,
    required this.shade,
    required this.ring,
  });

  final Rect? spot;
  final Color shade;
  final Color ring;

  @override
  void paint(Canvas canvas, Size size) {
    final Path path = Path()..addRect(Offset.zero & size);
    final Paint fill = Paint()..color = shade;
    if (spot == null) {
      canvas.drawPath(path, fill);
      return;
    }
    final RRect hole = RRect.fromRectAndRadius(
      spot!.deflate(3),
      const Radius.circular(8),
    );
    path
      ..addRRect(hole)
      ..fillType = PathFillType.evenOdd;
    canvas
      ..drawPath(path, fill)
      ..drawRRect(
        hole,
        Paint()
          ..color = ring
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2,
      );
  }

  @override
  bool shouldRepaint(_SpotPainter old) =>
      old.spot != spot || old.shade != shade || old.ring != ring;
}

/// Puts the card to the right of the lit entry, or in the middle when there is none.
class _BesideSpot extends SingleChildLayoutDelegate {
  const _BesideSpot(this.spot);

  static const double _margin = 16;

  final Rect? spot;

  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) {
    final double left = (spot?.right ?? 0) + _margin;
    return BoxConstraints(
      maxWidth: math.max(
        0,
        math.min(400, constraints.maxWidth - left - _margin),
      ),
      maxHeight: math.max(0, constraints.maxHeight - 2 * _margin),
    );
  }

  @override
  Offset getPositionForChild(Size size, Size childSize) {
    final Rect? target = spot;
    if (target == null) {
      return Offset(
        (size.width - childSize.width) / 2,
        (size.height - childSize.height) / 2,
      );
    }
    final double lowest = size.height - childSize.height - _margin;
    return Offset(
      target.right + _margin,
      (target.top - _margin / 2).clamp(_margin, math.max(_margin, lowest)),
    );
  }

  @override
  bool shouldRelayout(_BesideSpot old) => old.spot != spot;
}
