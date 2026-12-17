import 'dart:math' show pi;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../avatars.dart';
import '../i18n/context_tr.dart';
import '../image_cache.dart';
import '../theme.dart';

/// 主按钮只有一种形状：40 高、8 圆角、0 18 内边距（docs/truth/frontend/design.md）。
enum MoonButtonKind { primary, secondary, text, danger }

class MoonButton extends StatelessWidget {
  const MoonButton({
    super.key,
    required this.label,
    this.onPressed,
    this.kind = MoonButtonKind.primary,
    this.small = false,
    this.icon,
    this.busy = false,
  });

  final String label;
  final VoidCallback? onPressed;
  final MoonButtonKind kind;
  final bool small;
  final IconData? icon;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool enabled = onPressed != null && !busy;
    final Color fg = switch (kind) {
      MoonButtonKind.primary => p.bg,
      MoonButtonKind.secondary => p.ink,
      MoonButtonKind.text => p.ink2,
      MoonButtonKind.danger => p.accent,
    };
    final Color bg = switch (kind) {
      MoonButtonKind.primary => p.ink,
      _ => Colors.transparent,
    };
    final Color border = switch (kind) {
      MoonButtonKind.primary => p.ink,
      MoonButtonKind.secondary => p.lineStrong,
      MoonButtonKind.text => Colors.transparent,
      MoonButtonKind.danger => p.accent,
    };

    return Opacity(
      opacity: enabled ? 1 : 0.4,
      child: SizedBox(
        height: small ? 30 : 40,
        child: Material(
          color: bg,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(8),
            side: BorderSide(color: border),
          ),
          child: InkWell(
            onTap: enabled ? onPressed : null,
            borderRadius: BorderRadius.circular(8),
            hoverColor: p.ink.withValues(alpha: 0.04),
            child: Padding(
              padding: EdgeInsets.symmetric(horizontal: small ? 12 : 18),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                mainAxisAlignment: MainAxisAlignment.center,
                children: <Widget>[
                  if (busy)
                    SizedBox(
                      width: 12,
                      height: 12,
                      child: CircularProgressIndicator(
                        strokeWidth: 1.5,
                        color: fg,
                      ),
                    )
                  else if (icon != null)
                    Icon(icon, size: small ? 14 : 16, color: fg),
                  if (busy || icon != null) const SizedBox(width: 6),
                  Text(
                    label,
                    style: TextStyle(
                      color: fg,
                      fontSize: small ? 12 : 13.5,
                      fontWeight: FontWeight.w500,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 输入：1px 描边、8 圆角、10px 等宽大写标签，焦点加 3px 外环。
class MoonField extends StatefulWidget {
  const MoonField({
    super.key,
    required this.label,
    required this.controller,
    this.obscure = false,
    this.errorText,
    this.hint,
    this.keyboardType,
    this.onSubmitted,
    this.enabled = true,
    this.autofocus = false,
  });

  final String label;
  final TextEditingController controller;
  final bool obscure;
  final String? errorText;
  final String? hint;
  final TextInputType? keyboardType;
  final ValueChanged<String>? onSubmitted;
  final bool enabled;
  final bool autofocus;

  @override
  State<MoonField> createState() => _MoonFieldState();
}

class _MoonFieldState extends State<MoonField> {
  late final FocusNode _focus = FocusNode();
  bool _hidden = true;

  @override
  void initState() {
    super.initState();
    _focus.addListener(_onFocusChanged);
  }

  void _onFocusChanged() => setState(() {});

  @override
  void dispose() {
    _focus
      ..removeListener(_onFocusChanged)
      ..dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool hasError = widget.errorText != null;
    final Color border = hasError
        ? p.accent
        : _focus.hasFocus
        ? p.ink2
        : p.line;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        Text(
          widget.label.toUpperCase(),
          style: TextStyle(
            fontSize: 10,
            letterSpacing: 1.1,
            color: p.ink3,
            fontFamilyFallback: kMonoFallback,
          ),
        ),
        const SizedBox(height: 4),
        AnimatedContainer(
          duration: const Duration(milliseconds: 120),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: border),
            boxShadow: _focus.hasFocus
                ? <BoxShadow>[BoxShadow(color: p.accentSoft, spreadRadius: 3)]
                : null,
          ),
          padding: const EdgeInsets.fromLTRB(12, 7, 8, 7),
          child: Row(
            children: <Widget>[
              Expanded(
                child: TextField(
                  controller: widget.controller,
                  focusNode: _focus,
                  enabled: widget.enabled,
                  autofocus: widget.autofocus,
                  obscureText: widget.obscure && _hidden,
                  keyboardType: widget.keyboardType,
                  onSubmitted: widget.onSubmitted,
                  style: TextStyle(fontSize: 14, color: p.ink),
                  decoration: InputDecoration(
                    isDense: true,
                    border: InputBorder.none,
                    hintText: widget.hint,
                    hintStyle: TextStyle(fontSize: 14, color: p.ink3),
                    contentPadding: EdgeInsets.zero,
                  ),
                ),
              ),
              if (widget.obscure)
                IconButton(
                  onPressed: () => setState(() => _hidden = !_hidden),
                  icon: Icon(
                    _hidden
                        ? Icons.visibility_outlined
                        : Icons.visibility_off_outlined,
                    size: 16,
                    color: p.ink3,
                  ),
                  tooltip: _hidden ? context.tr('显示密码') : context.tr('隐藏密码'),
                  visualDensity: VisualDensity.compact,
                ),
            ],
          ),
        ),
        if (hasError) ...<Widget>[
          const SizedBox(height: 4),
          Text(
            widget.errorText!,
            style: TextStyle(fontSize: 11, color: p.accent),
          ),
        ],
      ],
    );
  }
}

/// 头像：平台内置 9 张直接渲染随包资源（零网络、复用 `AssetImage` 内存缓存）；
/// 用户上传头像经 `MediaImageStore` 优先命中本地磁盘缓存（`FileImage`），未命中再走鉴权代理并落盘；
/// `null` 仍本地生成首字头像。详见 `docs/truth/frontend/profile-settings.md`。
class MoonAvatar extends StatelessWidget {
  const MoonAvatar({
    super.key,
    required this.name,
    required this.seed,
    this.size = 34,
    this.avatar,
    this.previewBytes,
  });

  final String name;
  final int seed;
  final double size;

  /// 内置头像对象 key 或本人上传的对象 key；null 时用生成的首字头像。
  final String? avatar;

  /// 上传中的本地预览：有它就优先于 `avatar`，失败时仍能看到刚选的图。
  final Uint8List? previewBytes;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final int tone = (seed % 5);
    final List<Color> tones = <Color>[
      p.surface2,
      p.line,
      p.bubbleThem,
      p.bg,
      p.stage,
    ];

    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: tones[tone],
        shape: BoxShape.circle,
        border: Border.all(color: p.lineStrong),
      ),
      child: ClipOval(child: _content(p)),
    );
  }

  Widget _content(MoonPalette p) {
    if (previewBytes != null) {
      return Image.memory(
        previewBytes!,
        width: size,
        height: size,
        fit: BoxFit.cover,
        gaplessPlayback: true,
      );
    }
    final String? key = avatar;
    if (key == null) {
      return _initial(p);
    }
    if (isKnownAvatar(key)) {
      return _builtinAsset(p, key);
    }
    return _CachedImageView(
      cacheKey: ImageCacheKey.avatar(seed, key),
      loader: () => MediaImageStore.fetchAvatar(seed, key),
      width: size,
      height: size,
      fit: BoxFit.cover,
      placeholderBuilder: (_) => _initial(p),
      errorBuilder: (_) => _initial(p),
    );
  }

  Widget _builtinAsset(MoonPalette p, String key) {
    return Image.asset(
      avatarAsset(key),
      width: size,
      height: size,
      fit: BoxFit.cover,
      errorBuilder: (BuildContext _, Object _, StackTrace? _) => _initial(p),
    );
  }

  Widget _initial(MoonPalette p) {
    final String initial = name.isEmpty ? '?' : name.characters.first;
    return Text(
      initial,
      style: TextStyle(
        fontSize: size * 0.4,
        color: p.ink,
        fontWeight: FontWeight.w500,
      ),
    );
  }
}

/// 品牌加载动画：静止的 logo 图标 + 一圈细弧 + 淡光晕。
/// 图标本身不转不缩放（64px 位图放大或旋转会糊）；减少动态时只显示静态图标。
class MoonLogoLoader extends StatefulWidget {
  const MoonLogoLoader({super.key, this.size = 56});

  /// logo 图标边长；外圈按 1.6 倍收放。
  final double size;

  @override
  State<MoonLogoLoader> createState() => _MoonLogoLoaderState();
}

class _MoonLogoLoaderState extends State<MoonLogoLoader>
    with SingleTickerProviderStateMixin {
  late final AnimationController _turn = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // 减少动态时不空转控制器：既不闪也不占帧。
    if (MediaQuery.maybeOf(context)?.disableAnimations ?? false) {
      _turn.stop();
      _turn.value = 0;
    } else if (!_turn.isAnimating) {
      _turn.repeat();
    }
  }

  @override
  void dispose() {
    _turn.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final Widget tile = ClipRRect(
      borderRadius: BorderRadius.circular(widget.size * 0.22),
      child: Image.asset(
        'assets/mondchat-logo.png',
        width: widget.size,
        height: widget.size,
        filterQuality: FilterQuality.high,
      ),
    );
    if (MediaQuery.maybeOf(context)?.disableAnimations ?? false) {
      return tile;
    }
    final double box = widget.size * 1.6;
    return SizedBox(
      width: box,
      height: box,
      child: Stack(
        alignment: Alignment.center,
        children: <Widget>[
          AnimatedBuilder(
            animation: _turn,
            builder: (BuildContext context, Widget? _) => CustomPaint(
              size: Size.square(box),
              painter: _LogoLoaderRing(
                _turn.value,
                accent: p.accent,
                line: p.line,
              ),
            ),
          ),
          tile,
        ],
      ),
    );
  }
}

/// 1.4 秒一圈：底环固定，accent 弧转一圈；光晕每圈扩散淡出一次。
class _LogoLoaderRing extends CustomPainter {
  const _LogoLoaderRing(this.t, {required this.accent, required this.line});

  final double t;
  final Color accent;
  final Color line;

  @override
  void paint(Canvas canvas, Size size) {
    final Offset center = size.center(Offset.zero);
    final double radius = size.width / 2 - 3;
    final double pulse = Curves.easeOut.transform(t);
    canvas.drawCircle(
      center,
      radius * (0.9 + 0.22 * pulse),
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..color = accent.withValues(alpha: 0.30 * (1 - pulse)),
    );
    canvas.drawCircle(
      center,
      radius,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.2
        ..color = line,
    );
    canvas.drawArc(
      Rect.fromCircle(center: center, radius: radius),
      t * 2 * pi,
      0.22 * 2 * pi,
      false,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2
        ..strokeCap = StrokeCap.round
        ..color = accent,
    );
  }

  @override
  bool shouldRepaint(_LogoLoaderRing old) =>
      old.t != t || old.accent != accent || old.line != line;
}

/// 面板与消息气泡共用的表情图片组件：异步读本地持久化磁盘缓存（`FileImage` 复用 Flutter 内存缓存，
/// 动图 GIF/WebP 原字节透传），未命中再经鉴权代理拉取并落盘。
class StickerImage extends StatelessWidget {
  const StickerImage({
    super.key,
    required this.stickerId,
    required this.size,
    required this.errorBuilder,
  });

  final String stickerId;
  final double size;
  final WidgetBuilder errorBuilder;

  @override
  Widget build(BuildContext context) {
    return _CachedImageView(
      cacheKey: ImageCacheKey.sticker(stickerId),
      loader: () => MediaImageStore.fetchSticker(stickerId),
      width: size,
      height: size,
      fit: BoxFit.contain,
      placeholderBuilder: (_) => SizedBox(width: size, height: size),
      errorBuilder: errorBuilder,
    );
  }
}

/// 本地持久化缓存图片渲染器：
/// - 异步解析磁盘缓存或去重网络拉取，不阻塞 UI 线程
/// - 优先用 `FileImage` 渲染落盘文件，复用 Flutter `ImageCache` 避免滚动重复解码
/// - 解码失败（如磁盘文件半截损坏）自动淘汰该条缓存并重试一次，仍失败则平稳降级到 `errorBuilder`
class _CachedImageView extends StatefulWidget {
  const _CachedImageView({
    required this.cacheKey,
    required this.loader,
    required this.width,
    required this.height,
    required this.fit,
    required this.placeholderBuilder,
    required this.errorBuilder,
  });

  final ImageCacheKey cacheKey;
  final Future<CachedImage?> Function() loader;
  final double width;
  final double height;
  final BoxFit fit;
  final WidgetBuilder placeholderBuilder;
  final WidgetBuilder errorBuilder;

  @override
  State<_CachedImageView> createState() => _CachedImageViewState();
}

class _CachedImageViewState extends State<_CachedImageView> {
  CachedImage? _image;
  bool _failed = false;
  bool _retriedAfterDecodeError = false;
  int _generation = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant _CachedImageView oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.cacheKey != widget.cacheKey) {
      _retriedAfterDecodeError = false;
      _load();
    }
  }

  void _load() {
    final int gen = ++_generation;
    _image = null;
    _failed = false;
    widget.loader().then<void>(
      (CachedImage? resolved) {
        if (!mounted || _generation != gen) {
          return;
        }
        setState(() {
          _image = resolved;
          _failed = resolved == null;
        });
      },
      onError: (Object error, StackTrace stack) {
        // 自定义缓存或未覆盖的 I/O 异常：落到错误占位，不能留成未处理异步错误。
        if (!mounted || _generation != gen) {
          return;
        }
        setState(() {
          _image = null;
          _failed = true;
        });
      },
    );
  }

  void _handleDecodeError() {
    if (_retriedAfterDecodeError) {
      return;
    }
    _retriedAfterDecodeError = true;
    final int gen = ++_generation;
    final ImageCacheKey key = widget.cacheKey;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        await MediaImageStore.evict(key);
        if (!mounted || _generation != gen) {
          return;
        }
        final CachedImage? reloaded = await widget.loader();
        if (!mounted || _generation != gen) {
          return;
        }
        setState(() {
          _image = reloaded;
          _failed = reloaded == null;
        });
      } catch (_) {
        if (!mounted || _generation != gen) {
          return;
        }
        setState(() {
          _image = null;
          _failed = true;
        });
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final CachedImage? resolved = _image;
    if (resolved != null) {
      final ImageProvider<Object>? provider = resolved.file != null
          ? FileImage(resolved.file!)
          : resolved.bytes != null
          ? MemoryImage(resolved.bytes!)
          : null;
      if (provider != null) {
        return Image(
          // 解码失败重试会换回同一路径的新文件；FileImage 相等性只比路径，
          // 必须换 key 重建 Image 状态，才会真正重新 resolve 并解码。
          key: ValueKey<int>(_generation),
          image: provider,
          width: widget.width,
          height: widget.height,
          fit: widget.fit,
          gaplessPlayback: true,
          errorBuilder: (BuildContext ctx, Object _, StackTrace? _) {
            _handleDecodeError();
            return widget.errorBuilder(ctx);
          },
        );
      }
    }
    if (_failed) {
      return widget.errorBuilder(context);
    }
    return widget.placeholderBuilder(context);
  }
}

/// 可选胶囊：资料编辑的性别、设置页的字体/语言共用。
class MoonChoicePill extends StatelessWidget {
  const MoonChoicePill({
    super.key,
    required this.label,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Semantics(
      button: true,
      enabled: onTap != null,
      selected: selected,
      label: label,
      onTap: onTap,
      excludeSemantics: true,
      child: Opacity(
        opacity: onTap == null ? 0.4 : 1,
        child: IntrinsicWidth(
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 40),
            child: InkWell(
              onTap: onTap,
              borderRadius: BorderRadius.circular(999),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 120),
                padding: const EdgeInsets.symmetric(horizontal: 14),
                alignment: Alignment.center,
                decoration: BoxDecoration(
                  color: selected ? p.surface2 : Colors.transparent,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(color: selected ? p.ink2 : p.line),
                ),
                child: Text(
                  label,
                  style: TextStyle(
                    fontSize: 12.5,
                    color: selected ? p.ink : p.ink3,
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

/// 关系标记：20 高、全圆、1px 描边。
class MoonTag extends StatelessWidget {
  const MoonTag({super.key, required this.text, this.strong = false});

  final String text;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Container(
      height: 20,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: strong ? p.ink2 : p.ink3),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: 10.5, color: strong ? p.ink2 : p.ink3),
      ),
    );
  }
}

/// 空状态：左对齐、最大 38ch、不画插画（docs/truth/frontend/design.md）。
class MoonEmpty extends StatelessWidget {
  const MoonEmpty({super.key, required this.title, this.hint, this.action});

  final String title;
  final String? hint;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    return Align(
      alignment: Alignment.topLeft,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 320),
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: <Widget>[
              Text(
                title,
                style: TextStyle(
                  fontSize: 15,
                  color: p.ink,
                  fontWeight: FontWeight.w500,
                ),
              ),
              if (hint != null) ...<Widget>[
                const SizedBox(height: 8),
                Text(
                  hint!,
                  style: TextStyle(fontSize: 13, height: 1.6, color: p.ink3),
                ),
              ],
              if (action != null) ...<Widget>[
                const SizedBox(height: 16),
                action!,
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// 等宽小字：时间、账号 id、密钥。
class MonoText extends StatelessWidget {
  const MonoText(
    this.text, {
    super.key,
    this.size = 10.5,
    this.color,
    this.selectable = false,
  });

  final String text;
  final double size;
  final Color? color;
  final bool selectable;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final TextStyle style = TextStyle(
      fontSize: size,
      color: color ?? p.ink3,
      fontFamilyFallback: kMonoFallback,
      height: 1.3,
    );
    if (selectable) {
      return SelectableText(text, style: style);
    }
    return Text(text, style: style);
  }
}

Future<void> copyText(BuildContext context, String value, String tip) async {
  await Clipboard.setData(ClipboardData(text: value));
  if (!context.mounted) {
    return;
  }
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(
        tip,
        style: TextStyle(fontSize: 13, color: context.moon.ink),
      ),
      backgroundColor: context.moon.surface,
      duration: const Duration(seconds: 2),
    ),
  );
}

String formatClock(DateTime? utc) {
  if (utc == null) {
    return '';
  }
  final DateTime local = utc.toLocal();
  final String hh = local.hour.toString().padLeft(2, '0');
  final String mm = local.minute.toString().padLeft(2, '0');
  return '$hh:$mm';
}

/// 列表 + 详情：宽屏并排，容器 ≤620 时上下两段（`docs/truth/frontend/design.md`）。
/// 断点由外壳统一给出，联系人页与账号页不再各自按父容器宽度算一次。
class MoonSplitLayout extends StatelessWidget {
  const MoonSplitLayout({
    super.key,
    required this.narrow,
    required this.list,
    required this.detail,
  });

  final bool narrow;
  final Widget list;
  final Widget detail;

  @override
  Widget build(BuildContext context) {
    if (narrow) {
      return Column(
        children: <Widget>[
          Expanded(flex: 6, child: list),
          Expanded(flex: 5, child: detail),
        ],
      );
    }
    return Row(
      children: <Widget>[
        SizedBox(width: 320, child: list),
        Expanded(child: detail),
      ],
    );
  }
}
