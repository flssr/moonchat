package im.mondchat.biz.service.friendship.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import im.mondchat.biz.auth.CurrentAccount;
import im.mondchat.biz.common.ApiException;
import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.friendship.FriendshipRequests;
import im.mondchat.biz.dto.friendship.FriendshipResponses;
import im.mondchat.biz.entity.AccountInfo;
import im.mondchat.biz.entity.Blocklist;
import im.mondchat.biz.entity.Friendship;
import im.mondchat.biz.entity.FriendshipReverse;
import im.mondchat.biz.mapper.account.AccountInfoMapper;
import im.mondchat.biz.mapper.blocklist.BlocklistMapper;
import im.mondchat.biz.mapper.friendship.FriendshipMapper;
import im.mondchat.biz.mapper.friendship.FriendshipReverseMapper;
import im.mondchat.biz.service.account.AccountLockService;
import im.mondchat.biz.service.authz.AuthzCache;
import im.mondchat.biz.service.blocklist.BlocklistService;
import im.mondchat.biz.service.dispatch.DispatchRouteStore;
import im.mondchat.biz.service.friendship.FriendshipService;
import im.mondchat.biz.service.limiter.AccountRateLimiter;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 好友关系的读写。三条只能由应用层守的规则在这里：
 * 规范序（小 id 在前）、两张表同事务双写（同一个应用时间值）、拒绝写 tombstone 而不是新增状态值。
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class FriendshipServiceImpl implements FriendshipService {

    private static final String PENDING = "pending";
    private static final String ACCEPTED = "accepted";
    private static final String FROZEN = "frozen";

    private final FriendshipMapper friendshipMapper;
    private final FriendshipReverseMapper reverseMapper;
    private final AccountInfoMapper accountInfoMapper;
    private final BlocklistMapper blocklistMapper;
    private final AccountLockService accountLocks;
    private final AccountRateLimiter accountRateLimiter;
    private final BlocklistService blocklistService;
    private final AuthzCache authzCache;
    private final DispatchRouteStore routeStore;
    private final DispatchProperties dispatchProperties;

    @Override
    public FriendshipResponses.ListResponse list(CurrentAccount me, String status) {
        String wanted = status == null ? ACCEPTED : status;
        if (!PENDING.equals(wanted) && !ACCEPTED.equals(wanted)) {
            throw ApiException.validationFailed("status", "status 只能是 pending 或 accepted");
        }

        long meId = me.accountId();
        // 按我在规范序里的位置选表：我是较小的一方查主表，我是较大的一方查反向表。
        List<Row> rows = new ArrayList<>();
        friendshipMapper
                .selectList(new LambdaQueryWrapper<Friendship>()
                        .eq(Friendship::getAccountId, meId)
                        .eq(Friendship::getStatus, wanted)
                        .isNull(Friendship::getDeletedAt))
                .forEach(row -> rows.add(new Row(row.getPeerAccountId(), row.getRequestedBy(), row.getCreatedAt())));
        reverseMapper
                .selectList(new LambdaQueryWrapper<FriendshipReverse>()
                        .eq(FriendshipReverse::getAccountId, meId)
                        .eq(FriendshipReverse::getStatus, wanted)
                        .isNull(FriendshipReverse::getDeletedAt))
                .forEach(row -> rows.add(new Row(row.getPeerAccountId(), row.getRequestedBy(), row.getCreatedAt())));

        // 待处理只看「发给我的」：我发出去的那些不在这里
        if (PENDING.equals(wanted)) {
            rows.removeIf(row -> row.requestedBy() == meId);
        }

        Map<Long, AccountInfo> infos =
                infos(rows.stream().map(Row::peerAccountId).toList());
        Set<Long> onlinePeers = ACCEPTED.equals(wanted) ? onlinePeers(meId, rows, infos) : Set.of();
        List<FriendshipResponses.Item> items = rows.stream()
                .map(row -> {
                    AccountInfo peer = infos.get(row.peerAccountId());
                    return new FriendshipResponses.Item(
                            row.peerAccountId(),
                            peer == null ? null : peer.getDisplayName(),
                            peer == null ? null : peer.getAvatar(),
                            wanted,
                            PENDING.equals(wanted),
                            row.requestedAt().toInstant(),
                            onlinePeers.contains(row.peerAccountId()));
                })
                .toList();
        return new FriendshipResponses.ListResponse(items);
    }

    @Override
    @Transactional
    public FriendshipResponses.RequestResponse request(CurrentAccount me, FriendshipRequests.CreateRequest request) {
        long meId = me.accountId();
        long peerId = request.peerAccountId();
        if (meId == peerId) {
            throw ApiException.validationFailed("peer_account_id", "不能给自己发好友申请");
        }
        accountLocks.lockAll(List.of(meId, peerId));
        AccountInfo peer = accountInfoMapper.selectById(peerId);
        if (peer == null) {
            throw ApiException.notFound("账号不存在");
        }
        if (FROZEN.equals(accountInfoMapper.selectById(meId).getStatus()) || FROZEN.equals(peer.getStatus())) {
            throw ApiException.accountFrozen();
        }
        // 黑名单对称切断通信：任一方拉黑了另一方，双方都不能再发好友申请
        if (blocklistService.hasBlockedEither(meId, peerId)) {
            throw ApiException.blocked();
        }

        long lower = Math.min(meId, peerId);
        long higher = Math.max(meId, peerId);
        Friendship existing = findRow(lower, higher);
        if (existing != null && existing.getDeletedAt() == null) {
            throw ApiException.conflict(ACCEPTED.equals(existing.getStatus()) ? "已经是好友" : "已经有待处理的申请");
        }

        // 校验先于桶：429 只落在真正会被处理的申请上，不会盖住 404 / 409
        if (me.source() == CurrentAccount.Source.AGENT) {
            accountRateLimiter.check(meId);
        }

        OffsetDateTime now = OffsetDateTime.now();
        long friendshipId;
        if (existing == null) {
            Friendship row = Friendship.builder()
                    .accountId(lower)
                    .peerAccountId(higher)
                    .status(PENDING)
                    .requestedBy(meId)
                    .createdAt(now)
                    .updatedAt(now)
                    .build();
            // 两个并发申请可能都读到「无行」：唯一键兜底，落败方回 409（与上面的预查同义）
            try {
                friendshipMapper.insert(row);
                reverseMapper.insert(FriendshipReverse.builder()
                        .accountId(higher)
                        .peerAccountId(lower)
                        .friendshipId(row.getId())
                        .status(PENDING)
                        .requestedBy(meId)
                        .createdAt(now)
                        .updatedAt(now)
                        .build());
            } catch (DuplicateKeyException e) {
                throw ApiException.conflict("对这个人已经有好友关系或待处理的申请");
            }
            friendshipId = row.getId();
        } else {
            // 被拒绝过或删过：复用原行，不插入第二个同 pair 行
            friendshipId = existing.getId();
            friendshipMapper.update(
                    null,
                    new LambdaUpdateWrapper<Friendship>()
                            .eq(Friendship::getId, friendshipId)
                            .set(Friendship::getStatus, PENDING)
                            .set(Friendship::getRequestedBy, meId)
                            .set(Friendship::getCreatedAt, now)
                            .set(Friendship::getUpdatedAt, now)
                            .set(Friendship::getDeletedAt, null));
            reverseMapper.update(
                    null,
                    new LambdaUpdateWrapper<FriendshipReverse>()
                            .eq(FriendshipReverse::getFriendshipId, friendshipId)
                            .set(FriendshipReverse::getStatus, PENDING)
                            .set(FriendshipReverse::getRequestedBy, meId)
                            .set(FriendshipReverse::getCreatedAt, now)
                            .set(FriendshipReverse::getUpdatedAt, now)
                            .set(FriendshipReverse::getDeletedAt, null));
        }

        return new FriendshipResponses.RequestResponse(peerId, PENDING, false);
    }

    @Override
    @Transactional
    public FriendshipResponses.AcceptResponse accept(CurrentAccount me, long peerAccountId) {
        accountLocks.lockAll(List.of(me.accountId(), peerAccountId));
        Friendship row = pendingRowForAnswer(me, peerAccountId);
        markRow(row.getId(), ACCEPTED, OffsetDateTime.now(), false);
        return new FriendshipResponses.AcceptResponse(peerAccountId, ACCEPTED);
    }

    @Override
    @Transactional
    public void reject(CurrentAccount me, long peerAccountId) {
        accountLocks.lockAll(List.of(me.accountId(), peerAccountId));
        Friendship row = pendingRowForAnswer(me, peerAccountId);
        markRow(row.getId(), row.getStatus(), OffsetDateTime.now(), true);
    }

    @Override
    @Transactional
    public void delete(CurrentAccount me, long peerAccountId) {
        accountLocks.lockAll(List.of(me.accountId(), peerAccountId));
        ensureNotFrozen(me.accountId());
        long lower = Math.min(me.accountId(), peerAccountId);
        long higher = Math.max(me.accountId(), peerAccountId);
        Friendship row = findRow(lower, higher);
        if (row == null || row.getDeletedAt() != null || !ACCEPTED.equals(row.getStatus())) {
            throw ApiException.notFound("没有有效的好友关系");
        }
        markRow(row.getId(), ACCEPTED, OffsetDateTime.now(), true);
        authzCache.evictDmAfterCommit(me.accountId(), peerAccountId);
    }

    @Override
    public boolean areFriends(long one, long another) {
        long lower = Math.min(one, another);
        long higher = Math.max(one, another);
        return friendshipMapper.selectCount(new LambdaQueryWrapper<Friendship>()
                        .eq(Friendship::getAccountId, lower)
                        .eq(Friendship::getPeerAccountId, higher)
                        .eq(Friendship::getStatus, ACCEPTED)
                        .isNull(Friendship::getDeletedAt))
                > 0;
    }

    /**
     * 建 agent 就在同一事务里建好友：主表按规范序插 `(lower, higher)`，拿到 id 后镜像写 `(higher, lower)`。
     * 新 agent 的 id 是新的，这对关系必然不存在，所以不做唯一键兜底（docs/truth/backend/friendship.md）。
     */
    @Override
    public void createAccepted(long ownerId, long agentId) {
        long lower = Math.min(ownerId, agentId);
        long higher = Math.max(ownerId, agentId);
        OffsetDateTime now = OffsetDateTime.now();

        Friendship row = Friendship.builder()
                .accountId(lower)
                .peerAccountId(higher)
                .status(ACCEPTED)
                .requestedBy(ownerId)
                .createdAt(now)
                .updatedAt(now)
                .build();
        friendshipMapper.insert(row);
        reverseMapper.insert(FriendshipReverse.builder()
                .accountId(higher)
                .peerAccountId(lower)
                .friendshipId(row.getId())
                .status(ACCEPTED)
                .requestedBy(ownerId)
                .createdAt(now)
                .updatedAt(now)
                .build());
    }

    /** 应答前要过三关：有这条有效申请、不是我发出去的、它还在 `pending`。 */
    private Friendship pendingRowForAnswer(CurrentAccount me, long peerAccountId) {
        ensureNotFrozen(me.accountId());
        Friendship row = findRow(Math.min(me.accountId(), peerAccountId), Math.max(me.accountId(), peerAccountId));
        if (row == null || row.getDeletedAt() != null) {
            throw ApiException.notFound("没有待处理的申请");
        }
        if (row.getRequestedBy() == me.accountId()) {
            throw ApiException.forbidden("这条申请是你发出去的，不能自己应答");
        }
        if (!PENDING.equals(row.getStatus())) {
            throw ApiException.conflict("这条关系已经不是待处理");
        }
        return row;
    }

    /** 两张表同事务写同一个结果：一次写入使用同一个应用时间值。 */
    private void markRow(long friendshipId, String status, OffsetDateTime now, boolean tombstone) {
        friendshipMapper.update(
                null,
                new LambdaUpdateWrapper<Friendship>()
                        .eq(Friendship::getId, friendshipId)
                        .set(Friendship::getStatus, status)
                        .set(Friendship::getUpdatedAt, now)
                        .set(Friendship::getDeletedAt, tombstone ? now : null));
        reverseMapper.update(
                null,
                new LambdaUpdateWrapper<FriendshipReverse>()
                        .eq(FriendshipReverse::getFriendshipId, friendshipId)
                        .set(FriendshipReverse::getStatus, status)
                        .set(FriendshipReverse::getUpdatedAt, now)
                        .set(FriendshipReverse::getDeletedAt, tombstone ? now : null));
    }

    private Friendship findRow(long lower, long higher) {
        return friendshipMapper.selectOne(new LambdaQueryWrapper<Friendship>()
                .eq(Friendship::getAccountId, lower)
                .eq(Friendship::getPeerAccountId, higher));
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

    /** 仅对 active 且双向未拉黑的已成立好友查询 Dispatch Redis 路由；Redis 异常降级离线。 */
    private Set<Long> onlinePeers(long meId, List<Row> rows, Map<Long, AccountInfo> infos) {
        List<Long> activeIds = rows.stream()
                .map(Row::peerAccountId)
                .filter(id -> {
                    AccountInfo peer = infos.get(id);
                    return peer != null && !FROZEN.equals(peer.getStatus());
                })
                .toList();
        if (activeIds.isEmpty()) {
            return Set.of();
        }
        Set<Long> blocked = new HashSet<>();
        blocklistMapper
                .selectList(new LambdaQueryWrapper<Blocklist>()
                        .and(w ->
                                w.eq(Blocklist::getOwnerAccountId, meId).in(Blocklist::getBlockedAccountId, activeIds))
                        .or(w ->
                                w.in(Blocklist::getOwnerAccountId, activeIds).eq(Blocklist::getBlockedAccountId, meId)))
                .forEach(row -> blocked.add(
                        row.getOwnerAccountId() == meId ? row.getBlockedAccountId() : row.getOwnerAccountId()));
        List<Long> visibleIds =
                activeIds.stream().filter(id -> !blocked.contains(id)).toList();
        if (visibleIds.isEmpty()) {
            return Set.of();
        }
        try {
            Map<Long, List<DispatchRouteStore.Route>> routes =
                    routeStore.routes(visibleIds, DispatchRouteStore.Deadline.after(dispatchProperties.timeout()));
            Set<Long> online = new HashSet<>();
            routes.forEach((id, found) -> {
                if (!found.isEmpty()) {
                    online.add(id);
                }
            });
            return online;
        } catch (RuntimeException e) {
            log.warn("好友在线状态查询 Dispatch 路由失败，降级离线：accountId={} peers={}", meId, visibleIds.size(), e);
            return Set.of();
        }
    }

    /** 两侧表取出来后摊平成同一个形状：对端、谁发起的、什么时候。 */
    private record Row(long peerAccountId, long requestedBy, OffsetDateTime requestedAt) {}
}
