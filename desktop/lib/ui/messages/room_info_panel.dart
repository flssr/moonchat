import 'package:flutter/material.dart';

import '../../account_id.dart';
import '../../api/api_client.dart';
import '../../api/models.dart';
import '../../i18n/context_tr.dart';
import '../../state/app_state.dart';
import '../../theme.dart';
import '../friend_picker.dart';
import '../widgets.dart';
import 'room_join_requests.dart';

/// S4 群信息：群名、群主、成员、邀请、退群 / 移人。
class RoomInfoPanel extends StatefulWidget {
  const RoomInfoPanel({super.key, required this.state, required this.roomId});

  final AppState state;
  final int roomId;

  @override
  State<RoomInfoPanel> createState() => _RoomInfoPanelState();
}

class _RoomInfoPanelState extends State<RoomInfoPanel> {
  String? _inviteError;

  /// 成员行上的错误（移除/邀请失败）。
  String? _memberError;
  bool _busy = false;
  String? _notice;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// 数据都由状态层持有：这里只触发加载，不在视图里存第二份。
  /// 顺序执行：两个都完成时各自 notify，成员列表不会因为先到的群详情而空着。
  Future<void> _load() async {
    try {
      await widget.state.loadRoom(widget.roomId);
      await widget.state.loadMembers(widget.roomId, force: true);
      await widget.state.roomsCubit.loadJoinRequests(widget.roomId);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _inviteError = e.displayText);
      }
    }
  }

  /// Runs one member action with the shared busy and error handling.
  Future<void> _act(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _memberError = null;
      _notice = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _memberError = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _openInvite() async {
    final RoomDetail? detail = widget.state.roomOf(widget.roomId);
    final int count =
        widget.state.membersOf(widget.roomId)?.total ??
        detail?.memberCount ??
        0;
    if (detail != null &&
        detail.memberLimit > 0 &&
        count >= detail.memberLimit) {
      setState(
        () => _memberError = trArgs(context, '群已满 {limit} 人', <String, String>{
          'limit': '${detail.memberLimit}',
        }),
      );
      return;
    }
    final Set<int> memberIds =
        (widget.state.membersOf(widget.roomId)?.items ?? const <RoomMember>[])
            .map((RoomMember m) => m.accountId)
            .toSet();
    final List<int>? picked = await showFriendPicker(
      context,
      state: widget.state,
      exclude: memberIds,
      multi: false,
    );
    if (picked == null || picked.isEmpty || !mounted) {
      return;
    }
    setState(() {
      _busy = true;
      _memberError = null;
      _notice = null;
    });
    try {
      // `addMember` 已经把成员刷新过了，这里不再整群重拉。
      final bool pending = await widget.state.addMember(
        widget.roomId,
        picked.first,
      );
      if (pending && mounted) {
        setState(
          () => _notice = detail?.myRole == RoomRole.admin
              ? '已提交，等群主同意后入群。'
              : '已提交，等群主或管理员同意后入群。',
        );
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() {
          _memberError = e.code == 'not_friend' ? '只能邀请好友入群' : e.displayText;
        });
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  Future<void> _leave() async {
    setState(() => _busy = true);
    try {
      // 退群是显式动作：状态层会把当前会话清掉，不再用 `-1` 哨兵通知外层。
      await widget.state.leaveRoom(widget.roomId);
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _inviteError = e.displayText);
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final MoonPalette p = context.moon;
    final int me = widget.state.account?.accountId ?? 0;
    final RoomDetail? detail = widget.state.roomOf(widget.roomId);
    final Paged<RoomMember>? members = widget.state.membersOf(widget.roomId);
    final bool isOwner = detail?.ownerAccountId == me;
    final RoomRole? myRole = detail?.myRole;
    final List<RoomJoinRequest> requests = widget.state.roomsCubit
        .joinRequestsOf(widget.roomId);
    final int limit = detail?.memberLimit ?? 0;
    // 邀请/移除后 `loadMembers` 已刷新总数，群详情里的旧值会滞后。
    final int count = members?.total ?? detail?.memberCount ?? 0;
    final bool full = limit > 0 && count >= limit;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
      children: <Widget>[
        Text(
          widget.state.conversationOf('room:${widget.roomId}')?.title ??
              context.tr('群'),
          style: TextStyle(
            fontSize: 14.5,
            fontWeight: FontWeight.w600,
            color: p.ink,
          ),
        ),
        const SizedBox(height: 4),
        MonoText(
          limit > 0
              ? trArgs(context, '群号 {id} · {m}/{limit} 人', <String, String>{
                  'id': groupNumberLabel(widget.roomId),
                  'm': '$count',
                  'limit': '$limit',
                })
              : trArgs(context, '群号 {id} · {m} 人', <String, String>{
                  'id': groupNumberLabel(widget.roomId),
                  'm': '$count',
                }),
        ),
        if (detail?.description != null &&
            detail!.description!.trim().isNotEmpty) ...<Widget>[
          const SizedBox(height: 10),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: p.surface,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: p.line),
            ),
            child: Text(
              detail.description!,
              style: TextStyle(fontSize: 12.5, height: 1.6, color: p.ink2),
            ),
          ),
        ],
        const SizedBox(height: 16),
        if (requests.isNotEmpty)
          RoomJoinRequests(
            requests: requests,
            full: full,
            onReview: _busy
                ? null
                : (RoomJoinRequest r, bool approve) => _act(
                    () => widget.state.roomsCubit.reviewJoinRequest(
                      widget.roomId,
                      r.requestId,
                      approve: approve,
                    ),
                  ),
          ),
        Text(
          context.tr('成员'),
          style: TextStyle(fontSize: 11, letterSpacing: 1, color: p.ink3),
        ),
        const SizedBox(height: 6),
        for (final RoomMember m in members?.items ?? const <RoomMember>[])
          InkWell(
            onTap: () => widget.state.openProfile(m.accountId),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Row(
                children: <Widget>[
                  MoonAvatar(
                    name: m.displayName,
                    seed: m.accountId,
                    avatar: widget.state.avatarOf(m.accountId),
                    size: 24,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      m.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, color: p.ink),
                    ),
                  ),
                  if (m.accountId == detail?.ownerAccountId)
                    MoonTag(text: context.tr('群主'), strong: true)
                  else if (m.role == RoomRole.admin)
                    MoonTag(text: context.tr('管理员')),
                  if (myRole == RoomRole.owner &&
                      m.isHuman &&
                      m.accountId != me)
                    IconButton(
                      tooltip: context.tr(
                        m.role == RoomRole.admin ? '取消管理员' : '设为管理员',
                      ),
                      visualDensity: VisualDensity.compact,
                      onPressed: _busy
                          ? null
                          : () => _act(
                              () => widget.state.roomsCubit.setAdmin(
                                widget.roomId,
                                m.accountId,
                                admin: m.role != RoomRole.admin,
                              ),
                            ),
                      icon: Icon(
                        m.role == RoomRole.admin
                            ? Icons.remove_moderator_outlined
                            : Icons.add_moderator_outlined,
                        size: 14,
                        color: p.ink2,
                      ),
                    ),
                  if (m.accountId != me &&
                      (isOwner ||
                          (myRole == RoomRole.admin &&
                              m.role == RoomRole.member)))
                    IconButton(
                      tooltip: context.tr('移除'),
                      visualDensity: VisualDensity.compact,
                      onPressed: _busy
                          ? null
                          : () => _act(
                              () => widget.state.removeMember(
                                widget.roomId,
                                m.accountId,
                              ),
                            ),
                      icon: Icon(
                        Icons.person_remove_outlined,
                        size: 14,
                        color: p.accent,
                      ),
                    ),
                ],
              ),
            ),
          ),
        // 成员接口是唯一分页的接口（默认 50）；超过一页时明确告诉用户，别假装是全部。
        if ((members?.total ?? 0) > (members?.items.length ?? 0))
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: MonoText(
              trArgs(context, '仅显示前 {n} 位，共 {m} 位', <String, String>{
                'n': '${members!.items.length}',
                'm': '${members.total}',
              }),
            ),
          ),
        Opacity(
          opacity: full || _busy ? 0.4 : 1,
          child: InkWell(
            onTap: full || _busy ? null : _openInvite,
            borderRadius: BorderRadius.circular(18),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(
                children: <Widget>[
                  Container(
                    width: 24,
                    height: 24,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: p.line),
                    ),
                    child: Icon(Icons.add, size: 14, color: p.ink3),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    context.tr('邀请'),
                    style: TextStyle(fontSize: 12.5, color: p.ink3),
                  ),
                ],
              ),
            ),
          ),
        ),
        if (full)
          Padding(
            padding: const EdgeInsets.only(left: 2, top: 2),
            child: Text(
              trArgs(context, '群已满 {limit} 人', <String, String>{
                'limit': '$limit',
              }),
              style: TextStyle(fontSize: 11, color: p.ink3),
            ),
          ),
        const SizedBox(height: 16),
        if (_notice != null) ...<Widget>[
          Text(
            context.tr(_notice!),
            style: TextStyle(fontSize: 11, color: p.ink2),
          ),
          const SizedBox(height: 8),
        ],
        if (_memberError != null) ...<Widget>[
          Text(
            context.tr(_memberError!),
            style: TextStyle(fontSize: 11, color: p.accent),
          ),
          const SizedBox(height: 8),
        ],
        if (_inviteError != null) ...<Widget>[
          Text(
            context.tr(_inviteError!),
            style: TextStyle(fontSize: 11, color: p.accent),
          ),
          const SizedBox(height: 8),
        ],
        const SizedBox(height: 16),
        if (isOwner)
          Align(
            alignment: Alignment.centerLeft,
            child: Tooltip(
              message: context.tr('群主不能退群：V1 没有群主转让，也没有解散群'),
              child: Opacity(
                opacity: 0.4,
                child: MoonButton(
                  label: context.tr('退群'),
                  kind: MoonButtonKind.secondary,
                  small: true,
                  onPressed: null,
                ),
              ),
            ),
          )
        else
          MoonButton(
            label: context.tr('退群'),
            kind: MoonButtonKind.secondary,
            small: true,
            onPressed: _busy ? null : _leave,
          ),
        const SizedBox(height: 8),
        Text(
          context.tr(
            isOwner
                ? '群主不能退群（V1 没有转让）。'
                : switch (myRole) {
                    RoomRole.admin => '你邀请的人需要群主同意后才能入群。',
                    RoomRole.member => '你邀请的人需要群主或管理员同意后才能入群。',
                    _ => '邀请即入群，不需要对方同意。',
                  },
          ),
          style: TextStyle(fontSize: 11, height: 1.5, color: p.ink3),
        ),
      ],
    );
  }
}
