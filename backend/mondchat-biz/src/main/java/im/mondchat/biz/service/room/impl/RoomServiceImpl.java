package im.mondchat.biz.service.room.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.dto.room.RoomRequests;
import im.mondchat.biz.dto.room.RoomResponses;
import im.mondchat.biz.entity.Account;
import im.mondchat.biz.entity.AccountInfo;
import im.mondchat.biz.entity.AccountRoom;
import im.mondchat.biz.entity.RoomInfo;
import im.mondchat.biz.entity.RoomJoinRequest;
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.account.AccountMapper;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.mapper.room.AccountRoomMapper;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomJoinRequestMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.account.AccountLockService;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.blocklist.BlocklistService;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import im.mondchat.biz.service.room.RoomService;
import java.time.OffsetDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 群与成员的读写。三张表里 `room_member` 是唯一真相，`account_room` 是同一事务里的查询镜像
 * （一次写入使用同一个应用时间值）。
 */
@Service
@RequiredArgsConstructor
public class RoomServiceImpl implements RoomService {

    private static final String FROZEN = "frozen";
    private static final String HUMAN = "human";
    private static final String AGENT = "agent";
    private static final String ACCEPTED = "accepted";
    private static final String ROLE_OWNER = "owner";
    private static final String ROLE_ADMIN = "admin";
    private static final String ROLE_MEMBER = "member";
    private static final String PENDING = "pending";
    private static final String APPROVED = "approved";
    private static final String REJECTED = "rejected";
    private static final int MAX_PAGE_SIZE = 100;
    private static final long MAX_ROOM_MEMBERS = 200;

    private final RoomInfoMapper roomInfoMapper;
    private final RoomMemberMapper roomMemberMapper;
    private final RoomJoinRequestMapper roomJoinRequestMapper;
    private final AccountRoomMapper accountRoomMapper;
    private final AccountInfoMapper accountInfoMapper;
    private final AccountMapper accountMapper;
    private final AccountLockService accountLocks;
    private final FriendshipService friendshipService;
    private final BlocklistService blocklistService;
    private final ConversationMapper conversationMapper;
    private final AuthzCache authzCache;
    private final AccountRateLimiter accountRateLimiter;

    /** 「群主一定是成员」是事务产物：群、群主的成员行、镜像行一次写完。 */
    @Override
    @Transactional
    public RoomResponses.CreateResponse create(CurrentAccount me, RoomRequests.CreateRequest request) {
        Account owner = lockHuman(me);
        ensureNotFrozen(owner.getId());

        OffsetDateTime now = OffsetDateTime.now();
        RoomInfo room = RoomInfo.builder()
                .name(request.name())
                .description(request.description())
                .ownerAccountId(owner.getId())
                .createdAt(now)
                .updatedAt(now)
                .build();
        roomInfoMapper.insert(room);
        addMembership(room.getId(), owner.getId(), now);

        return new RoomResponses.CreateResponse(
                room.getId(), room.getName(), room.getDescription(), owner.getId(), now.toInstant());
    }

    @Override
    public RoomResponses.ListResponse mine(CurrentAccount me) {
        List<AccountRoom> links = accountRoomMapper.selectList(new LambdaQueryWrapper<AccountRoom>()
                .eq(AccountRoom::getAccountId, me.accountId())
                .isNull(AccountRoom::getDeletedAt)
                .orderByAsc(AccountRoom::getRoomId));
        if (links.isEmpty()) {
            return new RoomResponses.ListResponse(List.of());
        }
        List<Long> roomIds = links.stream().map(AccountRoom::getRoomId).toList();
        Map<Long, RoomInfo> rooms =
                roomInfoMapper.selectList(new LambdaQueryWrapper<RoomInfo>().in(RoomInfo::getId, roomIds)).stream()
                        .collect(Collectors.toMap(RoomInfo::getId, Function.identity()));
        Map<Long, RoomMember> myMembers = roomMemberMapper
                .selectList(new LambdaQueryWrapper<RoomMember>()
                        .eq(RoomMember::getAccountId, me.accountId())
                        .in(RoomMember::getRoomId, roomIds)
                        .isNull(RoomMember::getDeletedAt))
                .stream()
                .collect(Collectors.toMap(RoomMember::getRoomId, Function.identity()));
        Map<Long, Long> pendingCounts = pendingCountsByRoom(me, rooms, myMembers);
        List<RoomResponses.Item> items = links.stream()
                .map(link -> {
                    long roomId = link.getRoomId();
                    RoomInfo room = rooms.get(roomId);
                    String myRole = roleOf(room, myMembers.get(roomId));
                    return new RoomResponses.Item(
                            roomId,
                            room.getName(),
                            room.getOwnerAccountId(),
                            myRole,
                            pendingCounts.getOrDefault(roomId, 0L),
                            link.getJoinedAt().toInstant());
                })
                .toList();
        return new RoomResponses.ListResponse(items);
    }

    @Override
    public RoomResponses.InfoResponse info(CurrentAccount me, long roomId) {
        RoomInfo room = requireRoom(roomId);
        RoomMember member = requireMemberRow(roomId, me.accountId());
        String myRole = roleOf(room, member);
        long pendingCount = pendingJoinRequestCount(room, member, me);
        return new RoomResponses.InfoResponse(
                room.getId(),
                room.getName(),
                room.getDescription(),
                room.getOwnerAccountId(),
                memberCount(roomId),
                MAX_ROOM_MEMBERS,
                myRole,
                pendingCount,
                room.getCreatedAt().toInstant());
    }

    @Override
    public RoomResponses.MemberCountResponse memberCount(CurrentAccount me, long roomId) {
        requireRoom(roomId);
        requireMember(roomId, me.accountId());
        return new RoomResponses.MemberCountResponse(memberCount(roomId));
    }

    @Override
    public RoomResponses.MembersResponse members(CurrentAccount me, long roomId, int page, int size) {
        if (page < 1) {
            throw ApiException.validationFailed("page", "page 从 1 开始");
        }
        if (size < 1 || size > MAX_PAGE_SIZE) {
            throw ApiException.validationFailed("size", "size 取 1.." + MAX_PAGE_SIZE);
        }
        RoomInfo room = requireRoom(roomId);
        requireMember(roomId, me.accountId());

        long total = memberCount(roomId);
        List<RoomMember> rows = roomMemberMapper.selectList(new LambdaQueryWrapper<RoomMember>()
                .eq(RoomMember::getRoomId, roomId)
                .isNull(RoomMember::getDeletedAt)
                .orderByAsc(RoomMember::getJoinedAt)
                .orderByAsc(RoomMember::getAccountId)
                .last("limit " + size + " offset " + ((long) (page - 1) * size)));
        List<Long> accountIds = rows.stream().map(RoomMember::getAccountId).toList();
        Map<Long, AccountInfo> infos = infos(accountIds);
        Map<Long, Account> accounts = accounts(accountIds);
        Set<Long> friends = acceptedFriendIds(me.accountId());
        List<RoomResponses.MemberItem> items = rows.stream()
                .map(row -> {
                    AccountInfo member = infos.get(row.getAccountId());
                    Account account = accounts.get(row.getAccountId());
                    return new RoomResponses.MemberItem(
                            row.getAccountId(),
                            member == null ? null : member.getDisplayName(),
                            member == null ? null : member.getAvatar(),
                            friends.contains(row.getAccountId()),
                            row.getJoinedAt().toInstant(),
                            roleOf(room, row),
                            account == null ? null : account.getType());
                })
                .toList();
        return new RoomResponses.MembersResponse(items, page, size, total);
    }

    @Override
    @Transactional
    public RoomService.AddMemberResult addMember(
            CurrentAccount me, long roomId, RoomRequests.AddMemberRequest request) {
        long accountId = request.accountId();
        if (me.source() == CurrentAccount.Source.AGENT) {
            throw ApiException.forbidden("群与成员的操作只有真人能做");
        }
        requireRoom(roomId);
        if (!isMember(roomId, me.accountId())) {
            throw ApiException.forbidden("你不是这个群的成员");
        }
        // Count before target locks or lookups so missing-id probes consume the bucket and cannot leak existence.
        accountRateLimiter.check(me.accountId());
        Map<Long, Account> locked = accountLocks.lockAll(List.of(me.accountId(), accountId));
        Account operator = locked.get(me.accountId());
        ensureHuman(me, operator);
        ensureNotFrozen(operator.getId());
        RoomInfo room = lockRoom(roomId);
        RoomMember operatorMember = findMember(roomId, operator.getId());
        if (operatorMember == null || operatorMember.getDeletedAt() != null) {
            throw ApiException.forbidden("你不是这个群的成员");
        }
        String operatorRole = roleOf(room, operatorMember);
        AccountInfo target = accountInfoMapper.selectById(accountId);
        if (target == null) {
            throw ApiException.notFound("账号不存在");
        }
        RoomMember existing = findMember(roomId, accountId);
        if (accountId == operator.getId() || (existing != null && existing.getDeletedAt() == null)) {
            throw ApiException.conflict("这个账号已经在群里");
        }
        // Reject non-friends before block or frozen checks so strangers never learn either state.
        if (!friendshipService.areFriends(operator.getId(), accountId)) {
            throw ApiException.notFriend();
        }
        if (blocklistService.hasBlockedEither(operator.getId(), accountId)) {
            throw ApiException.blocked();
        }
        if (FROZEN.equals(target.getStatus())) {
            throw ApiException.accountFrozen();
        }
        if (memberCount(roomId) >= MAX_ROOM_MEMBERS) {
            throw ApiException.roomFull();
        }

        OffsetDateTime now = OffsetDateTime.now();
        if (ROLE_OWNER.equals(operatorRole)) {
            addMembership(roomId, accountId, now);
            closePendingRequestOnDirectJoin(roomId, accountId, operator.getId(), now);
            return RoomService.AddMemberResult.joined(
                    new RoomResponses.MemberResponse(roomId, accountId, now.toInstant()));
        }
        if (findPendingRequest(roomId, accountId) != null) {
            throw ApiException.joinRequestPending();
        }
        RoomJoinRequest joinRequest = RoomJoinRequest.builder()
                .roomId(roomId)
                .accountId(accountId)
                .inviterAccountId(operator.getId())
                .status(PENDING)
                .createdAt(now)
                .build();
        try {
            roomJoinRequestMapper.insert(joinRequest);
        } catch (DuplicateKeyException e) {
            throw ApiException.joinRequestPending();
        }
        return RoomService.AddMemberResult.pending(
                new RoomResponses.PendingJoinRequestResponse(joinRequest.getId(), PENDING));
    }

    @Override
    @Transactional
    public void leave(CurrentAccount me, long roomId) {
        Account account = lockHuman(me);
        ensureNotFrozen(account.getId());
        RoomInfo room = lockRoom(roomId);
        if (room.getOwnerAccountId() == account.getId().longValue()) {
            throw ApiException.ownerCannotLeave();
        }
        if (!isMember(roomId, account.getId())) {
            throw ApiException.notRoomMember();
        }

        OffsetDateTime now = OffsetDateTime.now();
        quit(roomId, account.getId(), now);
    }

    @Override
    @Transactional
    public void removeMember(CurrentAccount me, long roomId, long accountId) {
        Map<Long, Account> locked = accountLocks.lockAll(List.of(me.accountId(), accountId));
        Account operator = locked.get(me.accountId());
        ensureHuman(me, operator);
        ensureNotFrozen(operator.getId());
        RoomInfo room = lockRoom(roomId);
        RoomMember operatorMember = findMember(roomId, operator.getId());
        String operatorRole = roleOf(room, operatorMember);
        if (!ROLE_OWNER.equals(operatorRole) && !ROLE_ADMIN.equals(operatorRole)) {
            throw ApiException.forbidden("只有群主或管理员能移除成员");
        }
        if (accountId == room.getOwnerAccountId()) {
            throw ApiException.ownerCannotLeave();
        }
        RoomMember existing = findMember(roomId, accountId);
        if (existing == null || existing.getDeletedAt() != null) {
            throw ApiException.notFound("这个账号不是有效成员");
        }
        String targetRole = roleOf(room, existing);
        if (ROLE_ADMIN.equals(operatorRole) && !ROLE_MEMBER.equals(targetRole)) {
            throw ApiException.forbidden("管理员只能移除普通成员");
        }

        OffsetDateTime now = OffsetDateTime.now();
        quit(roomId, accountId, now);
    }

    @Override
    @Transactional
    public void setAdmin(CurrentAccount me, long roomId, long accountId, boolean admin) {
        Map<Long, Account> locked = accountLocks.lockAll(List.of(me.accountId(), accountId));
        Account operator = locked.get(me.accountId());
        Account target = locked.get(accountId);
        ensureHuman(me, operator);
        ensureNotFrozen(operator.getId());
        RoomInfo room = lockRoom(roomId);
        if (room.getOwnerAccountId() != operator.getId().longValue()) {
            throw ApiException.forbidden("只有群主能设置或取消管理员");
        }
        if (accountId == room.getOwnerAccountId()) {
            throw ApiException.conflict("不能设置或取消群主的管理员身份");
        }
        if (AGENT.equals(target.getType())) {
            throw ApiException.agentCannotBeAdmin();
        }
        RoomMember existing = findMember(roomId, accountId);
        if (existing == null || existing.getDeletedAt() != null) {
            throw ApiException.notFound("这个账号不是有效成员");
        }
        String role = admin ? ROLE_ADMIN : ROLE_MEMBER;
        if (role.equals(existing.getRole())) {
            return;
        }
        roomMemberMapper.update(
                null,
                new LambdaUpdateWrapper<RoomMember>()
                        .eq(RoomMember::getRoomId, roomId)
                        .eq(RoomMember::getAccountId, accountId)
                        .set(RoomMember::getRole, role));
    }

    @Override
    public RoomResponses.JoinRequestsResponse joinRequests(CurrentAccount me, long roomId) {
        if (me.source() == CurrentAccount.Source.AGENT) {
            throw ApiException.forbidden("只有群主或管理员能查看入群申请");
        }
        RoomInfo room = requireRoom(roomId);
        RoomMember reviewer = requireMemberRow(roomId, me.accountId());
        String reviewerRole = roleOf(room, reviewer);
        if (!ROLE_OWNER.equals(reviewerRole) && !ROLE_ADMIN.equals(reviewerRole)) {
            throw ApiException.forbidden("只有群主或管理员能查看入群申请");
        }
        List<RoomJoinRequest> pending = pendingRequests(roomId);
        if (pending.isEmpty()) {
            return new RoomResponses.JoinRequestsResponse(List.of());
        }
        Map<Long, RoomMember> inviters = inviterMembers(roomId, pending);
        List<RoomJoinRequest> visible = pending.stream()
                .filter(request -> canReview(room, reviewer, inviters.get(request.getInviterAccountId())))
                .toList();
        if (visible.isEmpty()) {
            return new RoomResponses.JoinRequestsResponse(List.of());
        }
        List<Long> accountIds = visible.stream()
                .flatMap(request -> Stream.of(request.getAccountId(), request.getInviterAccountId()))
                .distinct()
                .toList();
        Map<Long, AccountInfo> infos = infos(accountIds);
        Map<Long, Account> inviteeAccounts = accounts(
                visible.stream().map(RoomJoinRequest::getAccountId).distinct().toList());
        List<RoomResponses.JoinRequestItem> items = visible.stream()
                .map(request -> {
                    AccountInfo invitee = infos.get(request.getAccountId());
                    AccountInfo inviterInfo = infos.get(request.getInviterAccountId());
                    Account inviteeAccount = inviteeAccounts.get(request.getAccountId());
                    RoomMember inviterMember = inviters.get(request.getInviterAccountId());
                    return new RoomResponses.JoinRequestItem(
                            request.getId(),
                            request.getAccountId(),
                            invitee == null ? null : invitee.getDisplayName(),
                            invitee == null ? null : invitee.getAvatar(),
                            inviteeAccount == null ? null : inviteeAccount.getType(),
                            request.getInviterAccountId(),
                            inviterInfo == null ? null : inviterInfo.getDisplayName(),
                            roleOf(room, inviterMember),
                            request.getCreatedAt().toInstant());
                })
                .toList();
        return new RoomResponses.JoinRequestsResponse(items);
    }

    @Override
    @Transactional
    public void approveJoinRequest(CurrentAccount me, long roomId, long requestId) {
        reviewJoinRequest(me, roomId, requestId, true);
    }

    @Override
    @Transactional
    public void rejectJoinRequest(CurrentAccount me, long roomId, long requestId) {
        reviewJoinRequest(me, roomId, requestId, false);
    }

    private void reviewJoinRequest(CurrentAccount me, long roomId, long requestId, boolean approve) {
        if (me.source() == CurrentAccount.Source.AGENT) {
            throw ApiException.forbidden("只有群主或管理员能审批入群申请");
        }
        RoomInfo room = requireRoom(roomId);
        RoomMember reviewer = requireMemberRow(roomId, me.accountId());
        String reviewerRole = roleOf(room, reviewer);
        if (!ROLE_OWNER.equals(reviewerRole) && !ROLE_ADMIN.equals(reviewerRole)) {
            throw ApiException.forbidden("只有群主或管理员能审批入群申请");
        }
        RoomJoinRequest request = findJoinRequest(roomId, requestId);
        if (request == null) {
            throw ApiException.notFound("入群申请不存在");
        }
        if (!PENDING.equals(request.getStatus())) {
            throw ApiException.conflict("这条入群申请已经被处理");
        }
        accountLocks.lockAll(List.of(me.accountId(), request.getInviterAccountId(), request.getAccountId()));
        room = lockRoom(roomId);
        request = findJoinRequest(roomId, requestId);
        if (request == null) {
            throw ApiException.notFound("入群申请不存在");
        }
        if (!PENDING.equals(request.getStatus())) {
            throw ApiException.conflict("这条入群申请已经被处理");
        }
        reviewer = findMember(roomId, me.accountId());
        if (reviewer == null || reviewer.getDeletedAt() != null) {
            throw ApiException.notRoomMember();
        }
        reviewerRole = roleOf(room, reviewer);
        if (!ROLE_OWNER.equals(reviewerRole) && !ROLE_ADMIN.equals(reviewerRole)) {
            throw ApiException.forbidden("只有群主或管理员能审批入群申请");
        }
        RoomMember inviter = findMember(roomId, request.getInviterAccountId());
        if (!canReview(room, reviewer, inviter)) {
            throw ApiException.forbidden("你没有权限处理这条入群申请");
        }
        OffsetDateTime now = OffsetDateTime.now();
        if (!approve) {
            markJoinRequest(request.getId(), REJECTED, me.accountId(), now);
            return;
        }
        if (inviter == null || inviter.getDeletedAt() != null) {
            throw ApiException.conflict("邀请已失效");
        }
        long inviteeId = request.getAccountId();
        AccountInfo inviteeInfo = accountInfoMapper.selectById(inviteeId);
        if (inviteeInfo == null) {
            throw ApiException.notFound("账号不存在");
        }
        RoomMember existing = findMember(roomId, inviteeId);
        if (existing != null && existing.getDeletedAt() == null) {
            throw ApiException.conflict("这个账号已经在群里");
        }
        if (!friendshipService.areFriends(request.getInviterAccountId(), inviteeId)) {
            throw ApiException.notFriend();
        }
        if (blocklistService.hasBlockedEither(request.getInviterAccountId(), inviteeId)) {
            throw ApiException.blocked();
        }
        if (FROZEN.equals(inviteeInfo.getStatus())) {
            throw ApiException.accountFrozen();
        }
        if (memberCount(roomId) >= MAX_ROOM_MEMBERS) {
            throw ApiException.roomFull();
        }
        addMembership(roomId, inviteeId, now);
        markJoinRequest(request.getId(), APPROVED, me.accountId(), now);
    }

    /**
     * 入群：没行就插入，purge 前重进就复用原行并刷新加入时间。
     * 两个并发请求可能都读到「无行」：主键兜底，落败方回 409（与 #16 的预查同义）。
     * PG 已经中止了本事务，这里只是把唯一键冲突翻成契约里那个码。
     */
    private void addMembership(long roomId, long accountId, OffsetDateTime now) {
        if (findMember(roomId, accountId) == null) {
            try {
                roomMemberMapper.insert(RoomMember.builder()
                        .roomId(roomId)
                        .accountId(accountId)
                        .role(ROLE_MEMBER)
                        .joinedAt(now)
                        .build());
                accountRoomMapper.insert(AccountRoom.builder()
                        .accountId(accountId)
                        .roomId(roomId)
                        .joinedAt(now)
                        .build());
            } catch (DuplicateKeyException e) {
                throw ApiException.conflict("这个账号已经在群里");
            }
            conversationMapper.resetRoomVisibility(accountId, roomId);
            return;
        }
        roomMemberMapper.update(
                null,
                new LambdaUpdateWrapper<RoomMember>()
                        .eq(RoomMember::getRoomId, roomId)
                        .eq(RoomMember::getAccountId, accountId)
                        .set(RoomMember::getJoinedAt, now)
                        .set(RoomMember::getRole, ROLE_MEMBER)
                        .set(RoomMember::getDeletedAt, null));
        accountRoomMapper.update(
                null,
                new LambdaUpdateWrapper<AccountRoom>()
                        .eq(AccountRoom::getAccountId, accountId)
                        .eq(AccountRoom::getRoomId, roomId)
                        .set(AccountRoom::getJoinedAt, now)
                        .set(AccountRoom::getDeletedAt, null));
        conversationMapper.resetRoomVisibility(accountId, roomId);
    }

    /** 退群与被移除是同一件事：两张成员表同事务写同一个 tombstone 时间。 */
    private void quit(long roomId, long accountId, OffsetDateTime now) {
        roomMemberMapper.update(
                null,
                new LambdaUpdateWrapper<RoomMember>()
                        .eq(RoomMember::getRoomId, roomId)
                        .eq(RoomMember::getAccountId, accountId)
                        .set(RoomMember::getDeletedAt, now)
                        .set(RoomMember::getRole, ROLE_MEMBER));
        accountRoomMapper.update(
                null,
                new LambdaUpdateWrapper<AccountRoom>()
                        .eq(AccountRoom::getAccountId, accountId)
                        .eq(AccountRoom::getRoomId, roomId)
                        .set(AccountRoom::getDeletedAt, now));
        rejectPendingRequestsByInviter(roomId, accountId, now);
        authzCache.evictRoomAfterCommit(roomId, accountId);
    }

    private void rejectPendingRequestsByInviter(long roomId, long inviterId, OffsetDateTime now) {
        roomJoinRequestMapper.update(
                null,
                new LambdaUpdateWrapper<RoomJoinRequest>()
                        .eq(RoomJoinRequest::getRoomId, roomId)
                        .eq(RoomJoinRequest::getInviterAccountId, inviterId)
                        .eq(RoomJoinRequest::getStatus, PENDING)
                        .set(RoomJoinRequest::getStatus, REJECTED)
                        .set(RoomJoinRequest::getReviewedAt, now));
    }

    private void closePendingRequestOnDirectJoin(long roomId, long accountId, long ownerId, OffsetDateTime now) {
        roomJoinRequestMapper.update(
                null,
                new LambdaUpdateWrapper<RoomJoinRequest>()
                        .eq(RoomJoinRequest::getRoomId, roomId)
                        .eq(RoomJoinRequest::getAccountId, accountId)
                        .eq(RoomJoinRequest::getStatus, PENDING)
                        .set(RoomJoinRequest::getStatus, APPROVED)
                        .set(RoomJoinRequest::getReviewerAccountId, ownerId)
                        .set(RoomJoinRequest::getReviewedAt, now));
    }

    private void markJoinRequest(long requestId, String status, long reviewerId, OffsetDateTime now) {
        int updated = roomJoinRequestMapper.update(
                null,
                new LambdaUpdateWrapper<RoomJoinRequest>()
                        .eq(RoomJoinRequest::getId, requestId)
                        .eq(RoomJoinRequest::getStatus, PENDING)
                        .set(RoomJoinRequest::getStatus, status)
                        .set(RoomJoinRequest::getReviewerAccountId, reviewerId)
                        .set(RoomJoinRequest::getReviewedAt, now));
        if (updated == 0) {
            throw ApiException.conflict("这条入群申请已经被处理");
        }
    }

    private RoomJoinRequest findJoinRequest(long roomId, long requestId) {
        return roomJoinRequestMapper.selectOne(new LambdaQueryWrapper<RoomJoinRequest>()
                .eq(RoomJoinRequest::getId, requestId)
                .eq(RoomJoinRequest::getRoomId, roomId));
    }

    private RoomJoinRequest findPendingRequest(long roomId, long accountId) {
        return roomJoinRequestMapper.selectOne(new LambdaQueryWrapper<RoomJoinRequest>()
                .eq(RoomJoinRequest::getRoomId, roomId)
                .eq(RoomJoinRequest::getAccountId, accountId)
                .eq(RoomJoinRequest::getStatus, PENDING));
    }

    private List<RoomJoinRequest> pendingRequests(long roomId) {
        return roomJoinRequestMapper.selectList(new LambdaQueryWrapper<RoomJoinRequest>()
                .eq(RoomJoinRequest::getRoomId, roomId)
                .eq(RoomJoinRequest::getStatus, PENDING)
                .orderByAsc(RoomJoinRequest::getCreatedAt)
                .orderByAsc(RoomJoinRequest::getId));
    }

    private Map<Long, RoomMember> inviterMembers(long roomId, List<RoomJoinRequest> pending) {
        List<Long> inviterIds = pending.stream()
                .map(RoomJoinRequest::getInviterAccountId)
                .distinct()
                .toList();
        return roomMemberMapper
                .selectList(new LambdaQueryWrapper<RoomMember>()
                        .eq(RoomMember::getRoomId, roomId)
                        .in(RoomMember::getAccountId, inviterIds))
                .stream()
                .collect(Collectors.toMap(RoomMember::getAccountId, Function.identity()));
    }

    private boolean canReview(RoomInfo room, RoomMember reviewer, RoomMember inviter) {
        if (reviewer == null || reviewer.getDeletedAt() != null || inviter == null || inviter.getDeletedAt() != null) {
            return false;
        }
        if (reviewer.getAccountId().longValue() == inviter.getAccountId().longValue()) {
            return false;
        }
        String reviewerRole = roleOf(room, reviewer);
        String inviterRole = roleOf(room, inviter);
        if (ROLE_OWNER.equals(reviewerRole)) {
            return true;
        }
        if (ROLE_ADMIN.equals(reviewerRole)) {
            return ROLE_MEMBER.equals(inviterRole);
        }
        return false;
    }

    // Batch pending-request counts for reviewer rooms in GET /api/rooms so clients can show cross-room badges.
    private Map<Long, Long> pendingCountsByRoom(
            CurrentAccount me, Map<Long, RoomInfo> rooms, Map<Long, RoomMember> myMembers) {
        if (me.source() == CurrentAccount.Source.AGENT) {
            return Map.of();
        }
        List<Long> reviewableIds = myMembers.entrySet().stream()
                .filter(e -> {
                    RoomInfo room = rooms.get(e.getKey());
                    String role = room == null ? null : roleOf(room, e.getValue());
                    return ROLE_OWNER.equals(role) || ROLE_ADMIN.equals(role);
                })
                .map(Map.Entry::getKey)
                .toList();
        if (reviewableIds.isEmpty()) {
            return Map.of();
        }
        List<RoomJoinRequest> pending = roomJoinRequestMapper.selectList(new LambdaQueryWrapper<RoomJoinRequest>()
                .in(RoomJoinRequest::getRoomId, reviewableIds)
                .eq(RoomJoinRequest::getStatus, PENDING));
        if (pending.isEmpty()) {
            return Map.of();
        }
        List<Long> pendingRooms =
                pending.stream().map(RoomJoinRequest::getRoomId).distinct().toList();
        List<Long> inviterIds = pending.stream()
                .map(RoomJoinRequest::getInviterAccountId)
                .distinct()
                .toList();
        Map<String, RoomMember> inviters = roomMemberMapper
                .selectList(new LambdaQueryWrapper<RoomMember>()
                        .in(RoomMember::getRoomId, pendingRooms)
                        .in(RoomMember::getAccountId, inviterIds))
                .stream()
                .collect(Collectors.toMap(m -> m.getRoomId() + ":" + m.getAccountId(), Function.identity()));
        Map<Long, Long> counts = new HashMap<>();
        for (RoomJoinRequest req : pending) {
            RoomInfo room = rooms.get(req.getRoomId());
            RoomMember inviter = inviters.get(req.getRoomId() + ":" + req.getInviterAccountId());
            if (room != null && canReview(room, myMembers.get(req.getRoomId()), inviter)) {
                counts.merge(req.getRoomId(), 1L, Long::sum);
            }
        }
        return counts;
    }

    private long pendingJoinRequestCount(RoomInfo room, RoomMember member, CurrentAccount me) {
        if (me.source() == CurrentAccount.Source.AGENT) {
            return 0;
        }
        String role = roleOf(room, member);
        if (!ROLE_OWNER.equals(role) && !ROLE_ADMIN.equals(role)) {
            return 0;
        }
        List<RoomJoinRequest> pending = pendingRequests(room.getId());
        if (pending.isEmpty()) {
            return 0;
        }
        Map<Long, RoomMember> inviters = inviterMembers(room.getId(), pending);
        return pending.stream()
                .filter(request -> canReview(room, member, inviters.get(request.getInviterAccountId())))
                .count();
    }

    private String roleOf(RoomInfo room, RoomMember member) {
        if (member == null || member.getDeletedAt() != null) {
            return null;
        }
        if (member.getAccountId().longValue() == room.getOwnerAccountId().longValue()) {
            return ROLE_OWNER;
        }
        return ROLE_ADMIN.equals(member.getRole()) ? ROLE_ADMIN : ROLE_MEMBER;
    }

    private RoomInfo requireRoom(long roomId) {
        RoomInfo room = roomInfoMapper.selectById(roomId);
        if (room == null) {
            throw ApiException.notFound("群不存在");
        }
        return room;
    }

    private RoomInfo lockRoom(long roomId) {
        RoomInfo room = roomInfoMapper.lockById(roomId);
        if (room == null) {
            throw ApiException.notFound("群不存在");
        }
        return room;
    }

    private void requireMember(long roomId, long accountId) {
        requireMemberRow(roomId, accountId);
    }

    private RoomMember requireMemberRow(long roomId, long accountId) {
        RoomMember member = findMember(roomId, accountId);
        if (member == null || member.getDeletedAt() != null) {
            throw ApiException.notRoomMember();
        }
        return member;
    }

    /** 授权事实只读 `room_member` 的有效行，不看 `account_room`。 */
    private boolean isMember(long roomId, long accountId) {
        RoomMember member = findMember(roomId, accountId);
        return member != null && member.getDeletedAt() == null;
    }

    private RoomMember findMember(long roomId, long accountId) {
        return roomMemberMapper.selectOne(new LambdaQueryWrapper<RoomMember>()
                .eq(RoomMember::getRoomId, roomId)
                .eq(RoomMember::getAccountId, accountId));
    }

    private long memberCount(long roomId) {
        return roomMemberMapper.selectCount(new LambdaQueryWrapper<RoomMember>()
                .eq(RoomMember::getRoomId, roomId)
                .isNull(RoomMember::getDeletedAt));
    }

    private Account lockHuman(CurrentAccount me) {
        Account account = accountLocks.require(me.accountId());
        ensureHuman(me, account);
        return account;
    }

    private void ensureHuman(CurrentAccount me, Account account) {
        if (me.source() == CurrentAccount.Source.AGENT || !HUMAN.equals(account.getType())) {
            throw ApiException.forbidden("群与成员的操作只有真人能做");
        }
    }

    private void ensureNotFrozen(long accountId) {
        if (FROZEN.equals(accountInfoMapper.selectById(accountId).getStatus())) {
            throw ApiException.accountFrozen();
        }
    }

    private Map<Long, AccountInfo> infos(List<Long> accountIds) {
        if (accountIds.isEmpty()) {
            return Map.of();
        }
        return accountInfoMapper
                .selectList(new LambdaQueryWrapper<AccountInfo>().in(AccountInfo::getAccountId, accountIds))
                .stream()
                .collect(Collectors.toMap(AccountInfo::getAccountId, info -> info));
    }

    private Map<Long, Account> accounts(List<Long> accountIds) {
        if (accountIds.isEmpty()) {
            return Map.of();
        }
        return accountMapper.selectList(new LambdaQueryWrapper<Account>().in(Account::getId, accountIds)).stream()
                .collect(Collectors.toMap(Account::getId, Function.identity()));
    }

    /** 成员列表里的 `is_friend`：一次取到我的好友集合，省掉每行一次查询。 */
    private Set<Long> acceptedFriendIds(long me) {
        return friendshipService.list(new CurrentAccount(me, CurrentAccount.Source.OWNER), ACCEPTED).items().stream()
                .map(item -> item.peerAccountId())
                .collect(Collectors.toSet());
    }
}
