import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';

import '../account_id.dart';
import '../api/api_client.dart';
import '../api/models.dart';
import '../avatars.dart';
import '../i18n/context_tr.dart';
import '../image_processor.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'constellation.dart';
import 'widgets.dart';

/// 左下角头像打开的资料编辑。回填与保存都走 `GET` / `PUT /api/accounts/me`；
/// 登录与会话响应只带列表字段，所以打开时先拉一次完整资料。
Future<void> showProfileEditor(BuildContext context, AppState state) async {
  if (state.account == null) {
    return;
  }
  await showDialog<void>(
    context: context,
    builder: (BuildContext context) => _ProfileEditor(state: state),
  );
}

class _ProfileEditor extends StatefulWidget {
  const _ProfileEditor({required this.state});

  final AppState state;

  @override
  State<_ProfileEditor> createState() => _ProfileEditorState();
}

class _ProfileEditorState extends State<_ProfileEditor> {
  late final Account _account;
  late final TextEditingController _name;
  String _gender = 'private';
  DateTime? _birthday;
  String? _avatar;

  /// 上传中的本地预览：上传失败时保留字节，用户可以直接重试。
  Uint8List? _pendingBytes;
  String? _pendingType;

  /// 压缩/申请凭证/直传/落库的当前阶段，给按钮旁的进度提示用。
  String? _stage;

  bool _loading = true;
  String? _loadError;
  String? _nameError;
  String? _error;
  bool _busy = false;

  static const List<(String, String)> _genders = <(String, String)>[
    ('male', '男'),
    ('female', '女'),
    ('other', '其他'),
    ('private', '保密'),
  ];

  @override
  void initState() {
    super.initState();
    _account = widget.state.account!;
    _name = TextEditingController(text: _account.displayName)
      ..addListener(() {
        if (_nameError != null) {
          setState(() => _nameError = null);
        }
      });
    _avatar = widget.state.avatarOf(_account.accountId);
    _loadProfile();
  }

  /// 头像走服务端 `PUT /api/accounts/me/avatar`：选中即生效，失败回滚到上一枚。
  Future<void> _pickAvatar(String? key) async {
    if (_busy) {
      return;
    }
    final String? previous = _avatar;
    setState(() {
      _avatar = key;
      _pendingBytes = null;
      _pendingType = null;
      _busy = true;
      _error = null;
    });
    try {
      await widget.state.updateAvatar(key);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _avatar = previous;
          _error = e.displayText;
        });
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  /// 选一张本地图片：先裁切压缩为 512×512 WebP，停在圆形预览等用户确认；
  /// 确认后才走「凭证 → 直传（去重则跳过）→ 落库」。压缩在独立 isolate 里跑。
  Future<void> _pickUpload() async {
    if (_busy) {
      return;
    }
    // 进选图器前置忙：原生对话框出现前的双击/回车不能并发起第二条流水线。
    setState(() {
      _busy = true;
      _error = null;
    });
    const XTypeGroup images = XTypeGroup(
      label: 'images',
      extensions: <String>['jpg', 'jpeg', 'png', 'webp'],
    );
    try {
      final XFile? file = await openFile(
        acceptedTypeGroups: const <XTypeGroup>[images],
      );
      if (file == null) {
        return;
      }
      final String? rawType = imageContentTypeForName(file.name);
      if (rawType == null || rawType == 'image/gif') {
        if (mounted) {
          setState(() => _error = '只支持 JPG、PNG、WebP');
        }
        return;
      }
      if (mounted) {
        setState(() => _stage = '正在压缩图片');
      }
      final Uint8List rawBytes = await file.readAsBytes();
      final PreparedImage prepared = await prepareAvatarAsync(
        rawBytes,
        contentType: rawType,
      );
      if (!mounted) {
        return;
      }
      setState(() {
        _pendingBytes = prepared.bytes;
        _pendingType = prepared.contentType;
        _error = null;
      });
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _error = e.displayText);
      }
    } catch (_) {
      // 选图器、文件读取或 isolate 的原始错误：给通用兜底，不让阶段提示卡死。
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

  /// 取消待应用的上传：只丢本地预览，服务端仍是上一枚头像。
  void _cancelPending() {
    if (_busy) {
      return;
    }
    setState(() {
      _pendingBytes = null;
      _pendingType = null;
      _error = null;
    });
  }

  Future<void> _uploadPending() async {
    final Uint8List? bytes = _pendingBytes;
    final String? type = _pendingType;
    if (bytes == null || type == null || _busy) {
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _stage = '申请上传凭证';
    });
    try {
      final String saved = await widget.state.uploadAvatar(
        bytes: bytes,
        contentType: type,
        alreadyPrepared: true,
        onStage: (String stage) {
          if (mounted) {
            setState(() => _stage = stage);
          }
        },
      );
      if (mounted) {
        setState(() {
          _avatar = saved;
          _pendingBytes = null;
          _pendingType = null;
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

  /// 回填的唯一来源：`GET /api/accounts/me`。
  Future<void> _loadProfile() async {
    setState(() {
      _loading = true;
      _loadError = null;
    });
    try {
      final MyProfile profile = await widget.state.myProfile();
      if (!mounted) {
        return;
      }
      setState(() {
        _name.text = profile.displayName;
        _gender = profile.gender ?? 'private';
        _birthday = profile.birthday;
        _avatar = profile.avatar;
        _pendingBytes = null;
        _pendingType = null;
        _loading = false;
      });
    } on ApiException catch (e) {
      if (!mounted) {
        return;
      }
      if (e.isUnauthenticated) {
        Navigator.of(context).pop();
        return;
      }
      setState(() {
        _loading = false;
        _loadError = e.displayText;
      });
    }
  }

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  Future<void> _pickBirthday() async {
    final DateTime now = DateTime.now();
    final DateTime first = DateTime(1900);
    final DateTime last = DateTime(now.year, now.month, now.day);
    DateTime initial = _birthday ?? DateTime(2000, 1, 1);
    if (initial.isBefore(first)) {
      initial = first;
    } else if (initial.isAfter(last)) {
      initial = last;
    }
    final DateTime? picked = await showDatePicker(
      context: context,
      initialDate: initial,
      firstDate: first,
      lastDate: last,
      helpText: context.tr('选择生日'),
      cancelText: context.tr('取消'),
      confirmText: context.tr('确定'),
    );
    if (picked != null) {
      setState(
        () => _birthday = DateTime(picked.year, picked.month, picked.day),
      );
    }
  }

  Future<void> _save() async {
    if (_busy) {
      return;
    }
    final String name = _name.text.trim();
    if (name.isEmpty || name.length > 20) {
      setState(() => _nameError = '昵称 1–20 字');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _nameError = null;
    });
    try {
      // `PUT` 是全量提交：三个字段都发，生日为 null 就是清空。
      await widget.state.updateProfile(
        displayName: name,
        gender: _gender,
        birthday: _birthday,
      );
      if (mounted) {
        Navigator.of(context).pop();
      }
    } on ApiException catch (e) {
      if (!mounted) {
        return;
      }
      if (e.isUnauthenticated) {
        // AppState 已经把界面切回登录页，收掉这个资料弹窗。
        Navigator.of(context).pop();
        return;
      }
      setState(() => _error = e.displayText);
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final double maxHeight = MediaQuery.sizeOf(context).height * 0.86;
    return PopScope(
      canPop: !_busy,
      child: Dialog(
        backgroundColor: p.surface,
        insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: p.line),
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: 420, maxHeight: maxHeight),
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(24, 16, 24, 20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: <Widget>[
                _header(context, p),
                if (_loading)
                  _loadingBody(context, p)
                else if (_loadError != null)
                  _errorBody(context, p, _loadError!)
                else
                  _form(context, p),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _header(BuildContext context, MoonPalette p) {
    return Row(
      children: <Widget>[
        Text(
          context.tr('个人资料'),
          style: TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w600,
            color: p.ink,
          ),
        ),
        const Spacer(),
        IconButton(
          tooltip: context.tr('关闭'),
          visualDensity: VisualDensity.compact,
          onPressed: _busy ? null : () => Navigator.of(context).pop(),
          icon: Icon(Icons.close, size: 16, color: p.ink3),
        ),
      ],
    );
  }

  Widget _loadingBody(BuildContext context, MoonPalette p) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 32),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.center,
        children: <Widget>[
          SizedBox(
            width: 16,
            height: 16,
            child: CircularProgressIndicator(strokeWidth: 1.5, color: p.ink3),
          ),
          const SizedBox(width: 10),
          Text(
            context.tr('加载中'),
            style: TextStyle(fontSize: 12, color: p.ink3),
          ),
        ],
      ),
    );
  }

  Widget _errorBody(BuildContext context, MoonPalette p, String error) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        const SizedBox(height: 16),
        Text(
          context.tr(error),
          style: TextStyle(fontSize: 11.5, color: p.accent),
        ),
        const SizedBox(height: 20),
        Row(
          children: <Widget>[
            MoonButton(label: context.tr('重试'), onPressed: _loadProfile),
            const SizedBox(width: 8),
            MoonButton(
              label: context.tr('取消'),
              kind: MoonButtonKind.text,
              onPressed: () => Navigator.of(context).pop(),
            ),
          ],
        ),
      ],
    );
  }

  Widget _form(BuildContext context, MoonPalette p) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: <Widget>[
        const SizedBox(height: 4),
        Row(
          children: <Widget>[
            MoonAvatar(
              name: _account.displayName,
              seed: _account.accountId,
              avatar: _avatar,
              previewBytes: _pendingBytes,
              size: 72,
            ),
            const SizedBox(width: 14),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: <Widget>[
                  Text(
                    _account.displayName,
                    style: TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w600,
                      color: p.ink,
                    ),
                  ),
                  MonoText(
                    '#${shortAccountId(_account.accountId)}',
                    selectable: true,
                  ),
                  if (_pendingBytes != null) ...<Widget>[
                    const SizedBox(height: 4),
                    Text(
                      context.tr('上传预览，尚未保存'),
                      style: TextStyle(fontSize: 10.5, color: p.ink3),
                    ),
                  ],
                ],
              ),
            ),
            if (_account.type != 'agent' && _pendingBytes == null)
              MoonButton(
                label: context.tr('更换头像'),
                icon: Icons.upload_outlined,
                kind: MoonButtonKind.secondary,
                small: true,
                onPressed: _busy ? null : _pickUpload,
              ),
          ],
        ),
        const SizedBox(height: 20),
        Text(context.tr('选择默认头像'), style: _labelStyle(p)),
        const SizedBox(height: 8),
        Wrap(
          spacing: 10,
          runSpacing: 10,
          children: <Widget>[
            _AvatarOption(
              label: context.tr('默认'),
              name: _account.displayName,
              seed: _account.accountId,
              selected: _avatar == null,
              onTap: _busy ? null : () => _pickAvatar(null),
            ),
            for (final (int i, String key) in avatarsFor(_account.type).indexed)
              _AvatarOption(
                label: '${context.tr('头像')} ${i + 1}',
                name: _account.displayName,
                seed: _account.accountId,
                avatar: key,
                selected: _avatar == key,
                onTap: _busy ? null : () => _pickAvatar(key),
              ),
          ],
        ),
        const SizedBox(height: 20),
        if (_account.type == 'agent')
          Text(
            context.tr('agent 账号只使用内置头像。'),
            style: TextStyle(fontSize: 11, height: 1.6, color: p.ink3),
          )
        else ...<Widget>[
          Text(context.tr('上传图片'), style: _labelStyle(p)),
          const SizedBox(height: 8),
          Row(
            children: <Widget>[
              MoonButton(
                label: context.tr(_pendingBytes == null ? '选择图片' : '重新选择'),
                kind: MoonButtonKind.secondary,
                small: true,
                onPressed: _busy ? null : _pickUpload,
              ),
              if (_pendingBytes != null) ...<Widget>[
                const SizedBox(width: 8),
                MoonButton(
                  label: context.tr(_error == null ? '应用头像' : '重试上传'),
                  small: true,
                  busy: _busy,
                  onPressed: _busy ? null : _uploadPending,
                ),
                const SizedBox(width: 8),
                MoonButton(
                  label: context.tr('取消'),
                  kind: MoonButtonKind.text,
                  small: true,
                  onPressed: _busy ? null : _cancelPending,
                ),
              ],
            ],
          ),
          if (_stage != null) ...<Widget>[
            const SizedBox(height: 6),
            Text(
              context.tr(_stage!),
              style: TextStyle(fontSize: 10.5, color: p.ink3),
            ),
          ],
          if (_pendingBytes != null) ...<Widget>[
            const SizedBox(height: 6),
            Text(
              context.tr('已裁切为方形，应用后生效。'),
              style: TextStyle(fontSize: 10.5, color: p.ink3),
            ),
          ],
          const SizedBox(height: 4),
          Text(
            context.tr('JPG、PNG、WebP，最大 2MB'),
            style: TextStyle(fontSize: 10.5, color: p.ink3),
          ),
        ],
        const SizedBox(height: 24),
        MoonField(
          label: context.tr('昵称'),
          controller: _name,
          enabled: !_busy,
          errorText: _nameError == null ? null : context.tr(_nameError!),
          hint: context.tr('1–20 字'),
          onSubmitted: (_) {
            if (!_busy) {
              _save();
            }
          },
        ),
        const SizedBox(height: 18),
        Text(context.tr('性别'), style: _labelStyle(p)),
        const SizedBox(height: 6),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: <Widget>[
            for (final (String key, String label) in _genders)
              MoonChoicePill(
                label: context.tr(label),
                selected: _gender == key,
                onTap: _busy ? null : () => setState(() => _gender = key),
              ),
          ],
        ),
        const SizedBox(height: 18),
        Text(context.tr('生日'), style: _labelStyle(p)),
        const SizedBox(height: 4),
        InkWell(
          onTap: _busy ? null : _pickBirthday,
          borderRadius: BorderRadius.circular(8),
          child: Container(
            height: 40,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(
              border: Border.all(color: p.line),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(
              children: <Widget>[
                Text(
                  _birthday == null
                      ? context.tr('选择生日')
                      : _formatBirthday(context, _birthday!),
                  style: TextStyle(
                    fontSize: 14,
                    color: _birthday == null ? p.ink3 : p.ink,
                  ),
                ),
                const Spacer(),
                if (_birthday != null)
                  GestureDetector(
                    onTap: _busy
                        ? null
                        : () => setState(() => _birthday = null),
                    child: Text(
                      context.tr('清除'),
                      style: TextStyle(fontSize: 11, color: p.ink3),
                    ),
                  ),
                const SizedBox(width: 8),
                Icon(Icons.calendar_today_outlined, size: 16, color: p.ink3),
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Row(
          children: <Widget>[
            Text(context.tr('星座'), style: _labelStyle(p)),
            const SizedBox(width: 12),
            Text(
              _birthday == null
                  ? context.tr('选择生日后自动计算')
                  : context.tr(constellationOf(_birthday!)),
              style: TextStyle(
                fontSize: 13,
                color: _birthday == null ? p.ink3 : p.ink,
              ),
            ),
          ],
        ),
        if (_error != null) ...<Widget>[
          const SizedBox(height: 16),
          Text(
            context.tr(_error!),
            style: TextStyle(fontSize: 11.5, color: p.accent),
          ),
        ],
        const SizedBox(height: 24),
        Row(
          children: <Widget>[
            MoonButton(label: context.tr('保存'), busy: _busy, onPressed: _save),
            const SizedBox(width: 8),
            MoonButton(
              label: context.tr('取消'),
              kind: MoonButtonKind.text,
              onPressed: _busy ? null : () => Navigator.of(context).pop(),
            ),
          ],
        ),
      ],
    );
  }

  TextStyle _labelStyle(MoonPalette p) => TextStyle(
    fontSize: 10,
    letterSpacing: 1.1,
    color: p.ink3,
    fontFamilyFallback: kMonoFallback,
  );

  String _formatBirthday(BuildContext context, DateTime d) {
    switch (Localizations.localeOf(context).languageCode) {
      case 'en':
        const List<String> months = <String>[
          'Jan',
          'Feb',
          'Mar',
          'Apr',
          'May',
          'Jun',
          'Jul',
          'Aug',
          'Sep',
          'Oct',
          'Nov',
          'Dec',
        ];
        return '${months[d.month - 1]} ${d.day}, ${d.year}';
      case 'de':
        return '${d.day}.${d.month}.${d.year}';
      case 'ja':
        return '${d.year}年${d.month}月${d.day}日';
      default:
        return '${d.year}年${d.month}月${d.day}日';
    }
  }
}

/// 头像候选：52px 格子、选中描边 + 对勾；InkWell 自带 hover / focus 与键盘激活，
/// 读屏从 `Semantics` 读出「头像 N」与选中状态。
class _AvatarOption extends StatelessWidget {
  const _AvatarOption({
    required this.label,
    required this.name,
    required this.seed,
    required this.selected,
    required this.onTap,
    this.avatar,
  });

  final String label;
  final String name;
  final int seed;
  final String? avatar;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final bool enabled = onTap != null;
    return Semantics(
      button: true,
      enabled: enabled,
      selected: selected,
      label: label,
      onTap: onTap,
      excludeSemantics: true,
      child: Tooltip(
        message: label,
        child: InkWell(
          onTap: onTap,
          focusColor: p.ink.withValues(alpha: 0.08),
          hoverColor: p.ink.withValues(alpha: 0.05),
          borderRadius: BorderRadius.circular(10),
          child: Container(
            width: 52,
            height: 52,
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(10),
              border: Border.all(
                width: selected ? 2 : 1,
                color: selected
                    ? p.ink
                    : (enabled ? p.line : p.line.withValues(alpha: 0.5)),
              ),
            ),
            child: Stack(
              clipBehavior: Clip.none,
              children: <Widget>[
                Center(
                  child: MoonAvatar(
                    name: name,
                    seed: seed,
                    avatar: avatar,
                    size: 42,
                  ),
                ),
                if (selected)
                  Positioned(
                    right: -5,
                    bottom: -5,
                    child: Container(
                      width: 16,
                      height: 16,
                      decoration: BoxDecoration(
                        color: p.ink,
                        shape: BoxShape.circle,
                        border: Border.all(color: p.surface, width: 1.5),
                      ),
                      child: Icon(Icons.check, size: 10, color: p.surface),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
