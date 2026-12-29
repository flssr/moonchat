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
import im.mondchat.biz.entity.RoomMember;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.message.ConversationMapper;
import im.mondchat.biz.mapper.room.AccountRoomMapper;
import im.mondchat.biz.mapper.room.RoomInfoMapper;
import im.mondchat.biz.mapper.room.RoomMemberMapper;
import im.mondchat.biz.service.account.AccountLockService;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.blocklist.BlocklistService;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import im.mondchat.biz.service.room.RoomService;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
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
    private static final String ACCEPTED = "accepted";
    private static final int MAX_PAGE_SIZE = 100;
    private static final long MAX_ROOM_MEMBERS = 200;

    private final RoomInfoMapper roomInfoMapper;
    private final RoomMemberMapper roomMemberMapper;
    private final AccountRoomMapper accountRoomMapper;
    private final AccountInfoMapper accountInfoMapper;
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

    /** 我加入的群只读 `account_room`。 */
    @Override
    public RoomResponses.ListResponse mine(CurrentAccount me) {
        List<AccountRoom> links = accountRoomMapper.selectList(new LambdaQueryWrapper<AccountRoom>()
                .eq(AccountRoom::getAccountId, me.accountId())
                .isNull(AccountRoom::getDeletedAt)
                .orderByAsc(AccountRoom::getRoomId));
        if (links.isEmpty()) {
            return new RoomResponses.ListResponse(List.of());
        }

        Map<Long, RoomInfo> rooms = roomInfoMapper
                .selectList(new LambdaQueryWrapper<RoomInfo>()
                        .in(
                                RoomInfo::getId,
                                links.stream().map(AccountRoom::getRoomId).toList()))
                .stream()
                .collect(Collectors.toMap(RoomInfo::getId, Function.identity()));
        List<RoomResponses.Item> items = links.stream()
                .map(link -> {
                    RoomInfo room = rooms.get(link.getRoomId());
                    return new RoomResponses.Item(
                            link.getRoomId(),
                            room.getName(),
                            room.getOwnerAccountId(),
                            link.getJoinedAt().toInstant());
                })
                .toList();
        return new RoomResponses.ListResponse(items);
    }

    @Override
    public RoomResponses.InfoResponse info(CurrentAccount me, long roomId) {
        RoomInfo room = requireRoom(roomId);
        requireMember(roomId, me.accountId());
        return new RoomResponses.InfoResponse(
                room.getId(),
                room.getName(),
                room.getDescription(),
                room.getOwnerAccountId(),
                memberCount(roomId),
                MAX_ROOM_MEMBERS,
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
        requireRoom(roomId);
        requireMember(roomId, me.accountId());

        long total = memberCount(roomId);
        List<RoomMember> rows = roomMemberMapper.selectList(new LambdaQueryWrapper<RoomMember>()
                .eq(RoomMember::getRoomId, roomId)
                .isNull(RoomMember::getDeletedAt)
                .orderByAsc(RoomMember::getJoinedAt)
                .orderByAsc(RoomMember::getAccountId)
                .last("limit " + size + " offset " + ((long) (page - 1) * size)));
        Map<Long, AccountInfo> infos =
                infos(rows.stream().map(RoomMember::getAccountId).toList());
        Set<Long> friends = acceptedFriendIds(me.accountId());
        List<RoomResponses.MemberItem> items = rows.stream()
                .map(row -> {
                    AccountInfo member = infos.get(row.getAccountId());
                    return new RoomResponses.MemberItem(
                            row.getAccountId(),
                            member == null ? null : member.getDisplayName(),
                            member == null ? null : member.getAvatar(),
                            friends.contains(row.getAccountId()),
                            row.getJoinedAt().toInstant());
                })
                .toList();
        return new RoomResponses.MembersResponse(items, page, size, total);
    }

    @Override
    @Transactional
    public RoomResponses.MemberResponse addMember(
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
        lockRoom(roomId);
        if (!isMember(roomId, operator.getId())) {
            throw ApiException.forbidden("你不是这个群的成员");
        }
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
        addMembership(roomId, accountId, now);
        return new RoomResponses.MemberResponse(roomId, accountId, now.toInstant());
    }

    @Override
    @Transactional
    public void leave(CurrentAccount me, long roomId) {
        Account account = lockHuman(me);
        ensureNotFrozen(account.getId());
        RoomInfo room = requireRoom(roomId);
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
        RoomInfo room = requireRoom(roomId);
        if (room.getOwnerAccountId() != operator.getId().longValue()) {
            throw ApiException.forbidden("只有群主能移除成员");
        }
        if (accountId == room.getOwnerAccountId()) {
            throw ApiException.ownerCannotLeave();
        }
        RoomMember existing = findMember(roomId, accountId);
        if (existing == null || existing.getDeletedAt() != null) {
            throw ApiException.notFound("这个账号不是有效成员");
        }

        OffsetDateTime now = OffsetDateTime.now();
        quit(roomId, accountId, now);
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
                        .set(RoomMember::getDeletedAt, now));
        accountRoomMapper.update(
                null,
                new LambdaUpdateWrapper<AccountRoom>()
                        .eq(AccountRoom::getAccountId, accountId)
                        .eq(AccountRoom::getRoomId, roomId)
                        .set(AccountRoom::getDeletedAt, now));
        authzCache.evictRoomAfterCommit(roomId, accountId);
    }

    private RoomInfo requireRoom(long roomId) {
        RoomInfo room = roomInfoMapper.selectById(roomId);
        if (room == null) {
            throw ApiException.notFound("群不存在");
        }
        return room;
    }

    private void lockRoom(long roomId) {
        if (roomInfoMapper.lockById(roomId) == null) {
            throw ApiException.notFound("群不存在");
        }
    }

    private void requireMember(long roomId, long accountId) {
        if (!isMember(roomId, accountId)) {
            throw ApiException.notRoomMember();
        }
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

    /** 成员列表里的 `is_friend`：一次取到我的好友集合，省掉每行一次查询。 */
    private Set<Long> acceptedFriendIds(long me) {
        return friendshipService.list(new CurrentAccount(me, CurrentAccount.Source.OWNER), ACCEPTED).items().stream()
                .map(item -> item.peerAccountId())
                .collect(Collectors.toSet());
    }
}
