import 'package:flutter/material.dart';

import '../account_id.dart';
import '../api/api_client.dart';
import '../api/models.dart';
import '../i18n/context_tr.dart';
import '../i18n/moon_strings.dart';
import '../session/session_store.dart';
import '../state/app_state.dart';
import '../theme.dart';
import '../util/timer_registry.dart';
import 'login_quotes.dart';
import 'login_stage.dart';
import 'widgets.dart';

/// S1 登录 / 注册 + S2 登舱过渡（`docs/truth/frontend/README.md`）。
/// 表单在左，右侧是月面舞台；登录成功后播一次短促离场，再交给外壳换屏。
class LoginScreen extends StatefulWidget {
  const LoginScreen({
    super.key,
    required this.state,
    this.onArrived,
    this.onRegistered,
    this.edgeToEdge = false,
    this.languageCode = 'zh',
    this.onLanguageChanged,
  });

  final AppState state;
  final String languageCode;
  final ValueChanged<String>? onLanguageChanged;

  /// 登舱过渡播完（或减少动态时直接跳过）后回调；外壳据此切到主界面。
  final VoidCallback? onArrived;

  /// The account exists now; the login that follows can still fail.
  final ValueChanged<String>? onRegistered;

  /// 桌面壳把登录页铺满整个窗口：去掉居中卡片的外边距与圆角，表单和舞台顶到窗口边缘。
  final bool edgeToEdge;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen>
    with SingleTickerProviderStateMixin {
  final TextEditingController _email = TextEditingController();
  final TextEditingController _password = TextEditingController();
  final TextEditingController _name = TextEditingController();
  final TextEditingController _code = TextEditingController();

  static final RegExp _emailPattern = RegExp(
    r'^[^@\s]+@[^@\s.]+(\.[^@\s.]+)+$',
  );
  static final RegExp _codePattern = RegExp(r'^\d{6}$');

  /// 800ms 的登舱过渡，只分三个节拍：关门（0–22%）、点火（22–34%）、离地（22–100%）。
  /// 不做旋转、不出画、不闪白；登录是高频动作，整段控制在 1 秒内。
  late final AnimationController _arrival = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 800),
  );

  /// 过渡已经开始：表单淡出并停用，避免用户在这 800ms 里继续操作。
  bool _arriving = false;

  /// 「记住我」卡片恢复会话中：按钮转忙碌，别让它被连点。
  bool _restoring = false;

  /// 每次进入登录页取一句：State 只在进出登录页时重建，切主题或切注册模式都不会换。
  late final LoginQuote _quote = nextLoginQuote();

  bool _registerMode = false;
  bool _submitting = false;
  bool _sendingCode = false;
  int _resendCooldown = 0;
  static const String _cooldownTimerKey = 'resend_cooldown';
  final TimerRegistry _timers = TimerRegistry();
  bool _remember = false;
  bool _showForm = false;
  bool _leftDark = false;
  bool _leftDarkReady = false;

  /// 上次登录的邮箱预填：未勾选“记住我”时仍只记邮箱，省得每次重新输入。
  @override
  void initState() {
    super.initState();
    final String? email = widget.state.lastEmail;
    if (email != null && email.isNotEmpty) {
      _email.text = email;
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_leftDarkReady) {
      _leftDarkReady = true;
      _leftDark = Theme.of(context).brightness == Brightness.dark;
    }
  }

  String? _emailError;
  String? _passwordError;
  String? _nameError;
  String? _codeError;
  String? _codeHint;
  String? _formError;

  @override
  void dispose() {
    _timers.dispose();
    widget.state.cancelCaptcha();
    _email.dispose();
    _password.dispose();
    _name.dispose();
    _code.dispose();
    _arrival.dispose();
    super.dispose();
  }

  void _startCooldown(int seconds) {
    _timers.cancel(_cooldownTimerKey);
    if (seconds <= 0) {
      setState(() => _resendCooldown = 0);
      return;
    }
    setState(() => _resendCooldown = seconds);
    _timers.schedulePeriodic(_cooldownTimerKey, const Duration(seconds: 1), () {
      if (!mounted) {
        _timers.cancel(_cooldownTimerKey);
        return;
      }
      if (_resendCooldown <= 1) {
        _timers.cancel(_cooldownTimerKey);
        setState(() => _resendCooldown = 0);
      } else {
        setState(() => _resendCooldown--);
      }
    });
  }

  Future<void> _sendEmailCode() async {
    if (_sendingCode || _resendCooldown > 0) {
      return;
    }
    final String email = _email.text.trim();
    if (!_emailPattern.hasMatch(email)) {
      setState(() {
        _emailError = '需要一个带 @ 的邮箱';
        _formError = null;
      });
      return;
    }
    setState(() {
      _sendingCode = true;
      _emailError = null;
      _codeError = null;
      _formError = null;
      _codeHint = '请在浏览器中完成人机验证…';
    });
    try {
      final EmailCodeResult result = await widget.state
          .requestRegisterEmailCode(email: email);
      if (!mounted) {
        return;
      }
      setState(() => _codeHint = '验证码已发送，5 分钟内有效');
      _startCooldown(result.cooldownSeconds);
    } on ApiException catch (e) {
      if (!mounted) {
        return;
      }
      setState(() {
        _codeHint = null;
        if (e.code == 'conflict') {
          _formError = '这个邮箱已经注册过了';
        } else {
          _formError = e.displayText;
        }
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _codeHint = null;
          _formError = '操作失败，请重试';
        });
      }
    } finally {
      if (mounted) {
        setState(() => _sendingCode = false);
      }
    }
  }

  bool _validate() {
    final String email = _email.text.trim();
    final String password = _password.text;
    final String name = _name.text.trim();
    final String code = _code.text.trim();
    setState(() {
      _emailError = _emailPattern.hasMatch(email) ? null : '需要一个带 @ 的邮箱';
      _passwordError = (password.length < 8 || password.length > 72)
          ? '密码 8–72 位'
          : int.tryParse(password) != null
          ? '密码不能是纯数字'
          : null;
      _nameError = !_registerMode
          ? null
          : (name.isEmpty || name.length > 20)
          ? '名字 1–20 字'
          : null;
      _codeError = !_registerMode
          ? null
          : _codePattern.hasMatch(code)
          ? null
          : '请输入 6 位数字验证码';
      _formError = null;
    });
    return _emailError == null &&
        _passwordError == null &&
        _nameError == null &&
        _codeError == null;
  }

  Future<void> _submit() async {
    if (_submitting || !_validate()) {
      return;
    }
    setState(() {
      _submitting = true;
      _formError = null;
    });
    bool registered = false;
    try {
      if (_registerMode) {
        await widget.state.register(
          email: _email.text.trim(),
          password: _password.text,
          displayName: _name.text.trim(),
          emailCode: _code.text.trim(),
        );
        registered = true;
        widget.onRegistered?.call(_email.text.trim());
      }
      await widget.state.login(
        email: _email.text.trim(),
        password: _password.text,
        remember: _remember,
      );
      widget.state.rememberEmail(_email.text.trim());
      await _playArrival();
    } on ApiException catch (e) {
      if (!mounted) {
        return;
      }
      setState(() {
        if (registered) {
          // 账号已经建好了，失败的是随后的登录：切回登录模式，别让重试撞 `conflict`。
          _registerMode = false;
          _formError = '注册成功，请再登录一次';
        } else if (e.isUnauthenticated) {
          _formError = '邮箱或密码不对';
        } else if (e.code == 'conflict') {
          _formError = '这个邮箱已经注册过了';
        } else {
          _formError = e.displayText;
        }
      });
    } catch (_) {
      if (mounted) {
        setState(() => _formError = '操作失败，请重试');
      }
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  /// 登录成功后的登舱过渡；减少动态时直接交棒，不强制看完。
  Future<void> _playArrival() async {
    if (!mounted) {
      return;
    }
    if (MediaQuery.maybeOf(context)?.disableAnimations ?? false) {
      widget.onArrived?.call();
      return;
    }
    setState(() => _arriving = true);
    await _arrival.forward();
    if (mounted) {
      widget.onArrived?.call();
    }
  }

  /// 「记住我」卡片：恢复本机会话后同样播一次登舱过渡，出口和表单登录一致。
  Future<void> _restoreRemembered() async {
    if (_restoring || _arriving) {
      return;
    }
    setState(() => _restoring = true);
    await widget.state.restore();
    if (!mounted) {
      return;
    }
    setState(() => _restoring = false);
    if (!widget.state.isReady) {
      return;
    }
    await _playArrival();
  }

  /// 表单先淡出，舞台的关门/离地才开始；过渡期间点击不再落到表单上。
  Widget _fade(Widget child) {
    return IgnorePointer(
      ignoring: _arriving,
      child: AnimatedOpacity(
        opacity: _arriving ? 0 : 1,
        duration: const Duration(milliseconds: 420),
        curve: Curves.easeOutCubic,
        child: child,
      ),
    );
  }

  /// 桌面无边框窗口的登录页：表单与舞台直接铺满可用区域，不留居中的卡片边距。
  Widget _buildEdgeToEdge(BuildContext context) {
    final MoonPalette p = context.moon;
    final Widget stage = _buildStage(context);
    return Scaffold(
      backgroundColor: p.bg,
      body: LayoutBuilder(
        builder: (BuildContext context, BoxConstraints c) {
          final Widget form = _buildLeft(context);
          if (c.maxWidth < 900) {
            return Column(
              children: <Widget>[
                Expanded(
                  flex: 3,
                  child: SingleChildScrollView(child: _fade(form)),
                ),
                Expanded(flex: 2, child: stage),
              ],
            );
          }
          return Row(
            children: <Widget>[
              Expanded(
                flex: 44,
                child: ColoredBox(
                  color: _leftDark
                      ? MoonPalette.dark.surface
                      : MoonPalette.light.surface,
                  child: Center(
                    child: SingleChildScrollView(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 520),
                        child: _fade(form),
                      ),
                    ),
                  ),
                ),
              ),
              Expanded(flex: 56, child: stage),
            ],
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    if (widget.edgeToEdge) {
      return _buildEdgeToEdge(context);
    }
    return Scaffold(
      backgroundColor: p.bg,
      body: LayoutBuilder(
        builder: (BuildContext context, BoxConstraints c) {
          final bool narrow = c.maxWidth < 900;
          final Widget formBody = _buildLeft(context);
          // 宽屏表单区被 540 高度钉死；注册模式叠上字段错误会超出，给一个只在该分支生效的滚动。
          final Widget form = _fade(
            narrow ? formBody : SingleChildScrollView(child: formBody),
          );
          final Widget stage = _buildStage(context);
          return Center(
            child: SingleChildScrollView(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 1092),
                child: Padding(
                  padding: EdgeInsets.all(narrow ? 20 : 56),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      color: p.surface,
                      border: Border.all(color: p.line),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(12),
                      child: narrow
                          ? Column(
                              children: <Widget>[
                                form,
                                SizedBox(height: 300, child: stage),
                              ],
                            )
                          : SizedBox(
                              height: _registerMode ? 620 : 540,
                              child: Row(
                                children: <Widget>[
                                  Expanded(flex: 44, child: form),
                                  Expanded(flex: 56, child: stage),
                                ],
                              ),
                            ),
                    ),
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _quoteBlock(MoonPalette p) {
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 84),
      child: Container(
        padding: const EdgeInsets.only(left: 12),
        decoration: BoxDecoration(
          border: Border(
            left: BorderSide(color: p.accent.withValues(alpha: 0.55), width: 2),
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: <Widget>[
            Text(
              '“${context.tr(_quote.text)}”',
              style: TextStyle(fontSize: 13, height: 1.7, color: p.ink2),
            ),
            const SizedBox(height: 6),
            Text(
              '— ${context.tr(_quote.author)}',
              style: TextStyle(fontSize: 11, letterSpacing: 0.4, color: p.ink3),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildLeft(BuildContext context) {
    final StoredSession? saved = widget.state.rememberedSession;
    if (saved != null && !_showForm) {
      return _buildRemembered(context, saved);
    }
    return _buildForm(context);
  }

  Widget _buildRemembered(BuildContext context, StoredSession saved) {
    final bool dark = _leftDark;
    final MoonPalette p = dark ? MoonPalette.dark : MoonPalette.light;
    final String name =
        saved.displayName ?? '#${shortAccountId(saved.accountId)}';
    return Theme(
      data: buildMoonTheme(dark ? Brightness.dark : Brightness.light),
      child: Container(
        color: p.surface,
        padding: const EdgeInsets.fromLTRB(44, 40, 44, 32),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            Row(
              children: <Widget>[
                ClipRRect(
                  borderRadius: BorderRadius.circular(7),
                  child: Image.asset(
                    'assets/mondchat-logo.png',
                    width: 30,
                    height: 30,
                    filterQuality: FilterQuality.high,
                  ),
                ),
                const SizedBox(width: 10),
                Text(
                  'MondChat',
                  style: TextStyle(
                    fontSize: 30,
                    fontWeight: FontWeight.w400,
                    letterSpacing: -0.8,
                    color: p.ink,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 18),
            _quoteBlock(p),
            const SizedBox(height: 24),
            Row(
              children: <Widget>[
                MoonAvatar(
                  name: name,
                  seed: saved.accountId,
                  avatar: widget.state.avatarOf(saved.accountId),
                  size: 56,
                ),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: <Widget>[
                      Text(
                        name,
                        style: TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w600,
                          color: p.ink,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        '#${shortAccountId(saved.accountId)}',
                        style: TextStyle(fontSize: 12, color: p.ink3),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 28),
            MoonButton(
              label: context.tr('登录'),
              onPressed: _restoreRemembered,
              busy: _restoring,
            ),
            const SizedBox(height: 8),
            MoonButton(
              label: context.tr('切换账号'),
              kind: MoonButtonKind.text,
              onPressed: () => setState(() => _showForm = true),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildForm(BuildContext context) {
    final MoonPalette p = _leftDark ? MoonPalette.dark : MoonPalette.light;
    final double fieldGap = _registerMode ? 12 : 18;
    return Theme(
      data: buildMoonTheme(_leftDark ? Brightness.dark : Brightness.light),
      child: Container(
        color: p.surface,
        padding: EdgeInsets.fromLTRB(
          44,
          _registerMode ? 24 : 40,
          44,
          _registerMode ? 20 : 32,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: <Widget>[
            // 品牌锁排：标与字标并排一次，不再重复小字 MONDCHAT。
            Row(
              children: <Widget>[
                ClipRRect(
                  borderRadius: BorderRadius.circular(7),
                  child: Image.asset(
                    'assets/mondchat-logo.png',
                    width: 30,
                    height: 30,
                    filterQuality: FilterQuality.high,
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: Text(
                      'MondChat',
                      style: TextStyle(
                        fontSize: 30,
                        fontWeight: FontWeight.w400,
                        letterSpacing: -0.8,
                        color: p.ink,
                      ),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: context.tr(_leftDark ? '切到亮色' : '切到暗色'),
                  visualDensity: VisualDensity.compact,
                  onPressed: () => setState(() => _leftDark = !_leftDark),
                  icon: Icon(
                    _leftDark
                        ? Icons.light_mode_outlined
                        : Icons.dark_mode_outlined,
                    size: 18,
                    color: p.ink3,
                  ),
                ),
                PopupMenuButton<String>(
                  tooltip: context.tr('语言'),
                  initialValue: widget.languageCode,
                  onSelected: widget.onLanguageChanged,
                  itemBuilder: (BuildContext context) =>
                      <PopupMenuEntry<String>>[
                        for (final (String code, String label)
                            in kMoonLanguages)
                          PopupMenuItem<String>(
                            value: code,
                            child: Text(
                              label,
                              style: const TextStyle(fontSize: 13),
                            ),
                          ),
                      ],
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: <Widget>[
                        Icon(Icons.language, size: 18, color: p.ink3),
                        const SizedBox(width: 4),
                        Text(
                          widget.languageCode.toUpperCase(),
                          style: TextStyle(fontSize: 11, color: p.ink3),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            // 固定最小高度：引言长短不一，不能让下面的字段每次进入都跟着跳。
            _quoteBlock(p),
            SizedBox(height: _registerMode ? 14 : 24),
            if (_registerMode) ...<Widget>[
              MoonField(
                label: context.tr('名字'),
                controller: _name,
                errorText: _nameError == null ? null : context.tr(_nameError!),
                hint: context.tr('1–20 字'),
              ),
              SizedBox(height: fieldGap),
            ],
            MoonField(
              label: context.tr('邮箱'),
              controller: _email,
              errorText: _emailError == null ? null : context.tr(_emailError!),
              hint: 'you@example.com',
              keyboardType: TextInputType.emailAddress,
            ),
            if (_registerMode) ...<Widget>[
              SizedBox(height: fieldGap),
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: <Widget>[
                  Expanded(
                    child: MoonField(
                      label: context.tr('邮箱验证码'),
                      controller: _code,
                      errorText: _codeError == null
                          ? null
                          : context.tr(_codeError!),
                      hint: context.tr('6 位数字'),
                      keyboardType: TextInputType.number,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Padding(
                    padding: EdgeInsets.only(
                      bottom: _codeError == null ? 0 : 19,
                    ),
                    child: MoonButton(
                      label: _resendCooldown > 0
                          ? trArgs(context, '{n}s 后重试', <String, String>{
                              'n': '$_resendCooldown',
                            })
                          : context.tr('获取验证码'),
                      kind: MoonButtonKind.secondary,
                      busy: _sendingCode,
                      onPressed:
                          _submitting || _sendingCode || _resendCooldown > 0
                          ? null
                          : _sendEmailCode,
                    ),
                  ),
                ],
              ),
              if (_codeHint != null) ...<Widget>[
                const SizedBox(height: 6),
                Text(
                  context.tr(_codeHint!),
                  style: TextStyle(fontSize: 12, color: p.ink3),
                ),
              ],
            ],
            SizedBox(height: fieldGap),
            MoonField(
              label: context.tr('密码'),
              controller: _password,
              obscure: true,
              errorText: _passwordError == null
                  ? null
                  : context.tr(_passwordError!),
              hint: context.tr('8–72 位，不能是纯数字'),
              onSubmitted: (_) => _submit(),
            ),
            if (_formError != null) ...<Widget>[
              const SizedBox(height: 12),
              Text(
                context.tr(_formError!),
                style: TextStyle(fontSize: 12, color: p.accent),
              ),
            ],
            SizedBox(height: _registerMode ? 16 : 24),
            Row(
              children: <Widget>[
                Expanded(
                  child: MoonButton(
                    label: _registerMode
                        ? context.tr('注册并登录')
                        : context.tr('登录'),
                    onPressed: _submit,
                    busy: _submitting,
                  ),
                ),
                const SizedBox(width: 12),
                MoonButton(
                  label: _registerMode ? context.tr('已有账号') : context.tr('注册'),
                  kind: MoonButtonKind.text,
                  onPressed: _submitting
                      ? null
                      : () {
                          widget.state.cancelCaptcha();
                          setState(() {
                            _registerMode = !_registerMode;
                            _formError = null;
                            _nameError = null;
                            _codeError = null;
                            _codeHint = null;
                          });
                        },
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: <Widget>[
                Checkbox(
                  value: _remember,
                  onChanged: (bool? value) =>
                      setState(() => _remember = value ?? false),
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
                Text(
                  context.tr('记住我'),
                  style: TextStyle(fontSize: 12, color: p.ink3),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildStage(BuildContext context) {
    return LoginStage(arrival: _arrival, label: context.tr('发射基地'));
  }
}
