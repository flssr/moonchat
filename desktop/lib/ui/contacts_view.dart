import 'package:flutter/material.dart';

import '../account_id.dart';
import '../api/api_client.dart';
import '../api/models.dart';
import '../greeting.dart';
import '../i18n/context_tr.dart';
import '../state/app_state.dart';
import '../theme.dart';
import 'friend_picker.dart';
import 'profile_panel.dart';
import 'widgets.dart';

/// Contacts view: friends, pending requests, account-ID friend lookup, and
/// room creation. Accounts are only located by account ID or profile link.
class ContactsView extends StatefulWidget {
  const ContactsView({super.key, required this.state, required this.narrow});

  final AppState state;

  /// 外壳按整个客户端宽度判定的 ≤620：与消息页共用同一个断点来源。
  final bool narrow;

  @override
  State<ContactsView> createState() => _ContactsViewState();
}

class _ContactsViewState extends State<ContactsView> {
  final TextEditingController _lookup = TextEditingController();
  String? _lookupError;
  bool _busy = false;

  /// 顶部查找只在好友里找：没找到时右侧显示「未搜索到此好友」。
  bool _lookupMissing = false;

  /// 每次「查找」都换一个 key：同一账号再查一次也要把「已申请」之类的本地状态复位。
  int _lookupAttempt = 0;

  /// 页签与选中项都在状态层（`docs/truth/frontend/README.md` 的 `friendsTab` / `selectedContact`）。
  String get _tab => widget.state.contactsTab;
  int? get _selectedId => widget.state.selectedContactId;

  @override
  void dispose() {
    _lookup.dispose();
    super.dispose();
  }

  List<Friendship> _filterFriends(List<Friendship> all) {
    final String raw = _lookup.text.trim();
    if (raw.isEmpty) {
      return all;
    }
    final String needle = raw.toLowerCase();
    final String bare = needle.startsWith('#')
        ? needle.substring(1).trim()
        : needle;
    final int? exactId = accountIdFromInput(raw);
    return all
        .where(
          (Friendship f) =>
              f.displayName.toLowerCase().contains(needle) ||
              (exactId != null && f.peerAccountId == exactId) ||
              (bare.isNotEmpty &&
                  (shortAccountId(f.peerAccountId).contains(bare) ||
                      '${f.peerAccountId}'.contains(bare))),
        )
        .toList(growable: false);
  }

  Future<void> _find() async {
    if (_busy) {
      return;
    }
    final String raw = _lookup.text.trim();
    if (raw.isEmpty) {
      setState(() {
        _lookupError = null;
        _lookupMissing = false;
      });
      return;
    }
    final int? exactId = accountIdFromInput(raw);
    final List<Friendship> matches = _filterFriends(widget.state.friends);
    int? targetId;
    if (exactId != null &&
        widget.state.friends.any(
          (Friendship f) => f.peerAccountId == exactId,
        )) {
      targetId = exactId;
    } else if (matches.isNotEmpty) {
      targetId = matches.first.peerAccountId;
    }
    if (targetId == null) {
      setState(() {
        _lookupError = null;
        _lookupMissing = true;
      });
      widget.state.setSelectedContact(null);
      return;
    }
    setState(() {
      _lookupError = null;
      _lookupMissing = false;
      _busy = true;
    });
    try {
      await widget.state.loadProfile(targetId);
      setState(() => _lookupAttempt++);
      widget.state.setSelectedContact(targetId);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _lookupError = e.displayText;
          _lookupMissing = true;
        });
        widget.state.setSelectedContact(null);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  /// 选中好友时清掉上一次“没搜到”的空态；再点同一好友收起资料，回到问候。
  void _selectFriend(int accountId) {
    final bool same = _selectedId == accountId;
    setState(() => _lookupMissing = false);
    widget.state.setSelectedContact(same ? null : accountId);
  }

  /// 添加好友：按短号/账号 ID 查人；已是好友直接给「发消息」，否则发好友申请。
  Future<void> _openAddFriend() async {
    final TextEditingController input = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (BuildContext context) {
        Profile? found;
        String? error;
        bool busy = false;
        return StatefulBuilder(
          builder: (BuildContext context, StateSetter setDialogState) {
            Future<void> search() async {
              final int? id = accountIdFromInput(input.text);
              if (id == null) {
                setDialogState(() => error = '需要短号或完整账号 ID');
                return;
              }
              setDialogState(() {
                busy = true;
                error = null;
                found = null;
              });
              try {
                final Profile profile = await widget.state.loadProfile(id);
                setDialogState(() => found = profile);
              } on ApiException catch (e) {
                setDialogState(
                  () => error = e.isNotFound ? '未找到该账号' : e.displayText,
                );
              } finally {
                if (context.mounted) {
                  setDialogState(() => busy = false);
                }
              }
            }

            Future<void> add() async {
              final Profile? profile = found;
              if (profile == null) {
                return;
              }
              setDialogState(() {
                busy = true;
                error = null;
              });
              try {
                await widget.state.requestFriend(profile.accountId);
                if (context.mounted) {
                  Navigator.of(context).pop();
                  ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                    SnackBar(
                      content: Text(
                        context.tr('好友申请已发送'),
                        style: TextStyle(color: context.moon.ink),
                      ),
                      backgroundColor: context.moon.surface,
                    ),
                  );
                }
              } on ApiException catch (e) {
                if (context.mounted) {
                  setDialogState(() => error = e.displayText);
                }
              } finally {
                if (context.mounted) {
                  setDialogState(() => busy = false);
                }
              }
            }

            final Profile? profile = found;
            final MoonPalette p = context.moon;
            final bool isSelf =
                profile != null &&
                profile.accountId == widget.state.account?.accountId;
            return AlertDialog(
              backgroundColor: p.surface,
              title: Text(
                context.tr('添加好友'),
                style: TextStyle(fontSize: 16, color: p.ink),
              ),
              content: SizedBox(
                width: 360,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    Row(
                      children: <Widget>[
                        Expanded(
                          child: TextField(
                            controller: input,
                            style: TextStyle(fontSize: 13, color: p.ink),
                            decoration: InputDecoration(
                              isDense: true,
                              labelText: context.tr('短号或账号 ID'),
                              hintText: context.tr('输入好友短号或账号 ID（如 10001）'),
                            ),
                            onSubmitted: (_) => search(),
                          ),
                        ),
                        const SizedBox(width: 8),
                        MoonButton(
                          label: context.tr('搜索'),
                          small: true,
                          busy: busy,
                          onPressed: search,
                        ),
                      ],
                    ),
                    if (profile != null) ...<Widget>[
                      const SizedBox(height: 16),
                      Row(
                        children: <Widget>[
                          MoonAvatar(
                            name: profile.displayName,
                            seed: profile.accountId,
                            avatar: widget.state.avatarOf(profile.accountId),
                            size: 36,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: <Widget>[
                                Text(
                                  profile.displayName,
                                  style: TextStyle(fontSize: 14, color: p.ink),
                                ),
                                MonoText(
                                  '#${shortAccountId(profile.accountId)}',
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      if (isSelf)
                        Text(
                          context.tr('这是你自己。'),
                          style: TextStyle(fontSize: 11.5, color: p.ink3),
                        )
                      else if (profile.isFriend)
                        MoonButton(
                          label: context.tr('发消息'),
                          small: true,
                          onPressed: () {
                            Navigator.of(context).pop();
                            widget.state.selectConversation(
                              'dm:${profile.accountId}',
                            );
                          },
                        )
                      else
                        MoonButton(
                          label: context.tr('加好友'),
                          small: true,
                          busy: busy,
                          onPressed: add,
                        ),
                    ],
                    if (error != null) ...<Widget>[
                      const SizedBox(height: 10),
                      Text(
                        context.tr(error!),
                        style: TextStyle(fontSize: 11, color: p.accent),
                      ),
                    ],
                  ],
                ),
              ),
              actions: <Widget>[
                MoonButton(
                  label: context.tr('取消'),
                  kind: MoonButtonKind.text,
                  small: true,
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            );
          },
        );
      },
    );
    // 退出动画期间对话框还会重建；控制器留到路由移除后交给 GC，避免 use-after-dispose。
  }

  /// 同意/拒绝走同一处：置忙、接住异常、复位，别把失败丢成无人接的异步错误。
  Future<void> _respond(int peerAccountId, String action) async {
    setState(() {
      _busy = true;
      _lookupError = null;
    });
    try {
      await widget.state.respondFriend(peerAccountId, action);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _lookupError = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _openCreateRoom() async {
    final TextEditingController name = TextEditingController();
    final TextEditingController description = TextEditingController();
    final Set<int> selected = <int>{};
    await showDialog<void>(
      context: context,
      builder: (BuildContext context) {
        String? error;
        bool busy = false;
        return StatefulBuilder(
          builder: (BuildContext context, StateSetter setDialogState) {
            Future<void> create() async {
              final String value = name.text.trim();
              final String intro = description.text.trim();
              if (value.isEmpty || value.length > 20) {
                setDialogState(() => error = '群名 1–20 字');
                return;
              }
              if (intro.length > 200) {
                setDialogState(() => error = '群简介最多 200 字');
                return;
              }
              setDialogState(() {
                busy = true;
                error = null;
              });
              try {
                final Room room = await widget.state.createRoom(
                  value,
                  description: intro,
                );
                final Map<int, String> names = <int, String>{
                  for (final Friendship f in widget.state.friends)
                    f.peerAccountId: f.displayName,
                };
                final List<(String, String?)> failed = <(String, String?)>[];
                for (final int id in selected) {
                  try {
                    await widget.state.addMember(room.roomId, id);
                  } on ApiException catch (e) {
                    final String who = names[id] ?? '#${shortAccountId(id)}';
                    failed.add((who, e.displayText));
                  } catch (_) {
                    final String who = names[id] ?? '#${shortAccountId(id)}';
                    failed.add((who, null));
                  }
                }
                if (context.mounted) {
                  Navigator.of(context).pop();
                  widget.state.setFilter('room');
                  widget.state.selectConversation('room:${room.roomId}');
                  if (failed.isNotEmpty) {
                    final String detail = failed
                        .map(
                          ((String, String?) item) => item.$2 == null
                              ? item.$1
                              : '${item.$1}（${context.tr(item.$2!)}）',
                        )
                        .join('、');
                    ScaffoldMessenger.maybeOf(context)?.showSnackBar(
                      SnackBar(
                        content: Text(
                          trArgs(context, '部分好友邀请失败：{detail}', <String, String>{
                            'detail': detail,
                          }),
                          style: TextStyle(color: context.moon.accent),
                        ),
                        backgroundColor: context.moon.surface,
                      ),
                    );
                  }
                }
              } on ApiException catch (e) {
                if (context.mounted) {
                  setDialogState(() => error = e.displayText);
                }
              } finally {
                if (context.mounted) {
                  setDialogState(() => busy = false);
                }
              }
            }

            return AlertDialog(
              backgroundColor: context.moon.surface,
              title: Text(
                context.tr('建群'),
                style: TextStyle(fontSize: 16, color: context.moon.ink),
              ),
              content: SizedBox(
                width: 380,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: <Widget>[
                    TextField(
                      controller: name,
                      maxLength: 20,
                      style: TextStyle(fontSize: 13, color: context.moon.ink),
                      decoration: InputDecoration(
                        isDense: true,
                        labelText: context.tr('群名 1–20 字'),
                      ),
                    ),
                    TextField(
                      controller: description,
                      maxLength: 200,
                      maxLines: 2,
                      style: TextStyle(fontSize: 13, color: context.moon.ink),
                      decoration: InputDecoration(
                        isDense: true,
                        labelText: context.tr('群简介 0–200 字（可选）'),
                      ),
                    ),
                    const SizedBox(height: 4),
                    Row(
                      children: <Widget>[
                        Expanded(
                          child: Text(
                            selected.isEmpty
                                ? context.tr('邀请好友')
                                : trArgs(
                                    context,
                                    '已选 {n} 位好友',
                                    <String, String>{'n': '${selected.length}'},
                                  ),
                            style: TextStyle(
                              fontSize: 12.5,
                              color: context.moon.ink3,
                            ),
                          ),
                        ),
                        MoonButton(
                          label: context.tr('邀请'),
                          kind: MoonButtonKind.secondary,
                          small: true,
                          onPressed: () async {
                            final List<int>? picked = await showFriendPicker(
                              context,
                              state: widget.state,
                              initialSelected: selected,
                              multi: true,
                            );
                            if (picked != null) {
                              setDialogState(
                                () => selected
                                  ..clear()
                                  ..addAll(picked),
                              );
                            }
                          },
                        ),
                      ],
                    ),
                    if (error != null) ...<Widget>[
                      const SizedBox(height: 8),
                      Text(
                        context.tr(error!),
                        style: TextStyle(
                          fontSize: 11,
                          color: context.moon.accent,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              actions: <Widget>[
                MoonButton(
                  label: context.tr('取消'),
                  kind: MoonButtonKind.text,
                  small: true,
                  onPressed: () => Navigator.of(context).pop(),
                ),
                MoonButton(
                  label: context.tr('创建'),
                  small: true,
                  busy: busy,
                  onPressed: create,
                ),
              ],
            );
          },
        );
      },
    );
    // 同上：建群弹窗的控制器也不在 await 之后手动释放。
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final List<Friendship> friends = widget.state.friends;
    final List<Friendship> pending = widget.state.pending;

    return MoonSplitLayout(
      narrow: widget.narrow,
      list: _list(p, friends, pending, widget.narrow),
      detail: _detail(p, widget.narrow),
    );
  }

  Widget _list(
    MoonPalette p,
    List<Friendship> friends,
    List<Friendship> pending,
    bool narrow,
  ) {
    final List<Widget> header = <Widget>[
      Container(
        height: 56,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        decoration: BoxDecoration(
          border: Border(bottom: BorderSide(color: p.line)),
        ),
        child: Row(
          children: <Widget>[
            Text(
              context.tr('联系人'),
              style: TextStyle(
                fontSize: 14.5,
                fontWeight: FontWeight.w600,
                color: p.ink,
              ),
            ),
            const Spacer(),
            // Collapse creation actions into one menu so the list keeps only the lookup field.
            PopupMenuButton<String>(
              position: PopupMenuPosition.under,
              padding: EdgeInsets.zero,
              color: p.surface,
              elevation: 6,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(8),
                side: BorderSide(color: p.line),
              ),
              onSelected: (String value) {
                switch (value) {
                  case 'create':
                    _openCreateRoom();
                  case 'friend':
                    _openAddFriend();
                }
              },
              itemBuilder: (BuildContext context) => <PopupMenuEntry<String>>[
                PopupMenuItem<String>(
                  value: 'create',
                  child: Text(
                    context.tr('创建群聊'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
                PopupMenuItem<String>(
                  value: 'friend',
                  child: Text(
                    context.tr('添加好友'),
                    style: const TextStyle(fontSize: 12.5),
                  ),
                ),
              ],
              child: Container(
                width: 30,
                height: 30,
                decoration: BoxDecoration(
                  border: Border.all(color: p.line),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(Icons.add, size: 16, color: p.ink2),
              ),
            ),
          ],
        ),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
        child: Row(
          children: <Widget>[
            Expanded(
              child: Container(
                height: 34,
                decoration: BoxDecoration(
                  border: Border.all(color: p.line),
                  borderRadius: BorderRadius.circular(8),
                ),
                padding: const EdgeInsets.symmetric(horizontal: 10),
                child: Row(
                  children: <Widget>[
                    Icon(Icons.search, size: 14, color: p.ink3),
                    const SizedBox(width: 6),
                    Expanded(
                      child: TextField(
                        controller: _lookup,
                        style: TextStyle(fontSize: 12.5, color: p.ink),
                        decoration: InputDecoration(
                          isDense: true,
                          border: InputBorder.none,
                          hintText: context.tr('搜索好友昵称或短号'),
                          hintStyle: TextStyle(fontSize: 12.5, color: p.ink3),
                        ),
                        onChanged: (_) => setState(() {
                          _lookupError = null;
                          _lookupMissing = false;
                        }),
                        onSubmitted: (_) => _find(),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(width: 6),
            MoonButton(
              label: context.tr('查找'),
              small: true,
              busy: _busy,
              onPressed: _find,
            ),
          ],
        ),
      ),
      if (_lookupError != null)
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: Align(
            alignment: Alignment.centerLeft,
            child: Text(
              context.tr(_lookupError!),
              style: TextStyle(fontSize: 11, color: p.accent),
            ),
          ),
        ),
      SizedBox(
        height: 36,
        child: Row(
          children: <Widget>[
            for (final (String key, String label, int count)
                in <(String, String, int)>[
                  ('friends', '好友', friends.length),
                  ('pending', '待处理', pending.length),
                ])
              Expanded(
                child: InkWell(
                  onTap: () => widget.state.setContactsTab(key),
                  child: Container(
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      border: Border(
                        bottom: BorderSide(
                          color: _tab == key ? p.ink : Colors.transparent,
                        ),
                      ),
                    ),
                    child: Text(
                      '${context.tr(label)} $count',
                      style: TextStyle(
                        fontSize: 11.5,
                        color: _tab == key ? p.ink : p.ink3,
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    ];
    final List<Friendship> filteredFriends = _filterFriends(friends);
    final Widget entries = _tab == 'friends'
        ? (friends.isEmpty
              ? MoonEmpty(
                  title: context.tr('还没有好友'),
                  hint: context.tr('加好友需要对方的短号或账号 ID。'),
                )
              : filteredFriends.isEmpty
              ? MoonEmpty(title: context.tr('未搜索到此好友'))
              : ListView.builder(
                  shrinkWrap: narrow,
                  physics: narrow ? const NeverScrollableScrollPhysics() : null,
                  itemCount: filteredFriends.length,
                  itemBuilder: (BuildContext context, int i) {
                    final Friendship f = filteredFriends[i];
                    return InkWell(
                      onTap: () => _selectFriend(f.peerAccountId),
                      child: Container(
                        height: 52,
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        color: _selectedId == f.peerAccountId
                            ? p.surface2
                            : Colors.transparent,
                        child: Row(
                          children: <Widget>[
                            MoonAvatar(
                              name: f.displayName,
                              seed: f.peerAccountId,
                              avatar: widget.state.avatarOf(f.peerAccountId),
                              size: 30,
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                f.displayName,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 13, color: p.ink),
                              ),
                            ),
                            IconButton(
                              tooltip: context.tr('发消息'),
                              visualDensity: VisualDensity.compact,
                              onPressed: () => widget.state.selectConversation(
                                'dm:${f.peerAccountId}',
                              ),
                              icon: Icon(
                                Icons.chat_bubble_outline,
                                size: 15,
                                color: p.ink3,
                              ),
                            ),
                          ],
                        ),
                      ),
                    );
                  },
                ))
        : (pending.isEmpty
              ? MoonEmpty(title: context.tr('没有待处理的申请。'))
              : ListView.builder(
                  shrinkWrap: narrow,
                  physics: narrow ? const NeverScrollableScrollPhysics() : null,
                  itemCount: pending.length,
                  itemBuilder: (BuildContext context, int i) {
                    final Friendship f = pending[i];
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(16, 10, 12, 10),
                      child: Row(
                        children: <Widget>[
                          MoonAvatar(
                            name: f.displayName,
                            seed: f.peerAccountId,
                            avatar: widget.state.avatarOf(f.peerAccountId),
                            size: 30,
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              f.displayName,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 13, color: p.ink),
                            ),
                          ),
                          IconButton(
                            tooltip: context.tr('同意'),
                            visualDensity: VisualDensity.compact,
                            onPressed: _busy
                                ? null
                                : () => _respond(f.peerAccountId, 'accept'),
                            icon: Icon(Icons.check, size: 16, color: p.ink),
                          ),
                          IconButton(
                            tooltip: context.tr('拒绝'),
                            visualDensity: VisualDensity.compact,
                            onPressed: _busy
                                ? null
                                : () => _respond(f.peerAccountId, 'reject'),
                            icon: Icon(Icons.close, size: 16, color: p.accent),
                          ),
                        ],
                      ),
                    );
                  },
                ));
    final Widget content = Column(
      children: <Widget>[
        ...header,
        if (narrow) entries else Expanded(child: entries),
      ],
    );
    return Container(
      decoration: BoxDecoration(
        color: p.surface,
        border: narrow
            ? Border(bottom: BorderSide(color: p.line))
            : Border(right: BorderSide(color: p.line)),
      ),
      child: narrow ? SingleChildScrollView(child: content) : content,
    );
  }

  Widget _detail(MoonPalette p, bool narrow) {
    return Container(
      color: p.bg,
      padding: narrow ? const EdgeInsets.all(18) : EdgeInsets.zero,
      child: _lookupMissing
          ? MoonEmpty(title: context.tr('未搜索到此好友'))
          : _selectedId == null
          ? MoonGreeting(name: widget.state.account?.displayName ?? '')
          : SingleChildScrollView(
              child: Align(
                alignment: Alignment.topLeft,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: ProfilePanel(
                    key: ValueKey<String>('${_selectedId!}-$_lookupAttempt'),
                    state: widget.state,
                    accountId: _selectedId!,
                    onMessage: () =>
                        widget.state.selectConversation('dm:$_selectedId'),
                  ),
                ),
              ),
            ),
    );
  }
}
