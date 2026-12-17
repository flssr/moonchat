package im.mondchat.biz.service.authz;

import im.mondchat.biz.config.AuthzCacheProperties;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 鉴权与授权正向缓存（Lease + Lua + 有界抖动自旋）。
 *
 * <p>只缓存允许态（{@code "1"}），绝不缓存拒绝态；热路径走原生 {@code GET}/{@code MGET} 零 Lua，
 * 冷路径先原子 All-or-Nothing 抢 Lease 再查 PG，PG 放行后按 Lease token 条件提交，
 * 写变更在 PG 提交后同步 {@code DEL}，协议层杜绝 Stale-Set。Redis 任意异常自动降级回源 PG，
 * 不把已提交写请求变成 500。
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AuthzCache {

    private static final String ALLOW = "1";
    private static final String LEASE_PREFIX = "L:";
    private static final String RESULT_HIT = "HIT";
    private static final String RESULT_CONTENDED = "CONTENDED";
    private static final String RESULT_ACQ_PREFIX = "ACQ:";

    /**
     * 原子 All-or-Nothing 读或抢 Lease：
     * <ul>
     *   <li>全部为 {@code "1"} → {@code "HIT"}</li>
     *   <li>任一 key 已被他人持有 Lease（或非 {@code "1"} 非空）→ 不占任何新 Lease，返回 {@code "CONTENDED"}</li>
     *   <li>仅含 {@code "1"} 与空键 → 原子将全部空键设为 {@code ARGV[1]}（{@code PX ARGV[2]}），返回 {@code "ACQ:i,j"}</li>
     * </ul>
     */
    private static final DefaultRedisScript<String> TRY_GET_OR_ACQUIRE_LEASE =
            new DefaultRedisScript<>("""
            local missing = {}
            for i = 1, #KEYS do
                local v = redis.call('GET', KEYS[i])
                if v == false then
                    missing[#missing + 1] = i
                elseif v ~= '1' then
                    return 'CONTENDED'
                end
            end
            if #missing == 0 then
                return 'HIT'
            end
            local leaseTtl = tonumber(ARGV[2])
            for i = 1, #missing do
                redis.call('SET', KEYS[missing[i]], ARGV[1], 'PX', leaseTtl)
            end
            return 'ACQ:' .. table.concat(missing, ',')
            """, String.class);

    /** 仅当 key 仍等于本请求持有的 Lease 时才写入 {@code "1"}（每个 key 独立抖动 TTL）。 */
    private static final DefaultRedisScript<Long> COMMIT_LEASES = new DefaultRedisScript<>("""
            local committed = 0
            for i = 1, #KEYS do
                if redis.call('GET', KEYS[i]) == ARGV[1] then
                    redis.call('SET', KEYS[i], '1', 'PX', tonumber(ARGV[i + 1]))
                    committed = committed + 1
                end
            end
            return committed
            """, Long.class);

    /** PG 拒绝时 best-effort 释放本请求持有的 Lease，避免拖累后续请求。 */
    private static final DefaultRedisScript<Long> RELEASE_LEASES = new DefaultRedisScript<>("""
            local released = 0
            for i = 1, #KEYS do
                if redis.call('GET', KEYS[i]) == ARGV[1] then
                    redis.call('DEL', KEYS[i])
                    released = released + 1
                end
            end
            return released
            """, Long.class);

    private final StringRedisTemplate redis;
    private final AuthzCacheProperties properties;

    /**
     * 校验一组正向授权键：全命中 {@code "1"} 直接放行，否则通过 Lease + 有界抖动自旋协调回源 {@code pgFallback}。
     * {@code pgFallback} 正常返回即表示允许，抛异常即表示拒绝。
     */
    public void check(List<String> keys, Runnable pgFallback) {
        if (!properties.isEnabled() || keys.isEmpty()) {
            pgFallback.run();
            return;
        }
        FastRead fast = fastRead(keys);
        if (fast == FastRead.ALL_HIT) {
            return;
        }
        if (fast == FastRead.ERROR) {
            pgFallback.run();
            return;
        }

        String leaseValue = LEASE_PREFIX + UUID.randomUUID();
        LeaseAttempt attempt = acquireWithSpin(keys, leaseValue, fast == FastRead.CONTENDED);
        if (attempt.hit()) {
            return;
        }

        boolean allowed = false;
        try {
            pgFallback.run();
            allowed = true;
        } finally {
            if (!attempt.acquiredKeys().isEmpty()) {
                if (allowed) {
                    commitLeases(attempt.acquiredKeys(), leaseValue);
                } else {
                    releaseLeases(attempt.acquiredKeys(), leaseValue);
                }
            }
        }
    }

    /** PG 事务提交后同步失效整棵账号树的活跃缓存键（未来冻结/解冻复用同一方法）。 */
    public void evictAccountAfterCommit(Collection<Long> accountIds) {
        if (accountIds == null || accountIds.isEmpty()) {
            return;
        }
        evictAfterCommit(accountIds.stream().map(AuthzKeys::accountActive).toList());
    }

    /** PG 事务提交后同步失效私聊关系键（拉黑、取消拉黑、删好友）。 */
    public void evictDmAfterCommit(long one, long another) {
        evictAfterCommit(List.of(AuthzKeys.dm(one, another)));
    }

    /** PG 事务提交后同步失效群成员键（退群、踢人）。 */
    public void evictRoomAfterCommit(long roomId, long accountId) {
        evictAfterCommit(List.of(AuthzKeys.room(roomId, accountId)));
    }

    private FastRead fastRead(List<String> keys) {
        try {
            if (keys.size() == 1) {
                String value = redis.opsForValue().get(keys.getFirst());
                if (ALLOW.equals(value)) {
                    return FastRead.ALL_HIT;
                }
                return value == null ? FastRead.MISSING : FastRead.CONTENDED;
            }
            List<String> values = redis.opsForValue().multiGet(keys);
            if (values == null || values.size() != keys.size()) {
                return FastRead.ERROR;
            }
            boolean allHit = true;
            for (String value : values) {
                if (ALLOW.equals(value)) {
                    continue;
                }
                if (value != null) {
                    return FastRead.CONTENDED;
                }
                allHit = false;
            }
            return allHit ? FastRead.ALL_HIT : FastRead.MISSING;
        } catch (RuntimeException e) {
            log.warn("授权缓存热读失败，降级回源 PG：keys={}", keys, e);
            return FastRead.ERROR;
        }
    }

    private LeaseAttempt acquireWithSpin(List<String> keys, String leaseValue, boolean alreadyContended) {
        if (!alreadyContended) {
            LeaseAttempt first = tryAcquire(keys, leaseValue);
            if (first.done()) {
                return first;
            }
        }
        int maxAttempts = properties.spinMaxAttempts();
        for (int attempt = 0; attempt < maxAttempts; attempt++) {
            if (!sleepJittered()) {
                return LeaseAttempt.noLease();
            }
            LeaseAttempt next = tryAcquire(keys, leaseValue);
            if (next.done()) {
                return next;
            }
        }
        return LeaseAttempt.noLease();
    }

    private LeaseAttempt tryAcquire(List<String> keys, String leaseValue) {
        try {
            String reply = redis.execute(
                    TRY_GET_OR_ACQUIRE_LEASE,
                    keys,
                    leaseValue,
                    Long.toString(properties.leaseTtl().toMillis()));
            if (RESULT_HIT.equals(reply)) {
                return LeaseAttempt.hitResult();
            }
            if (RESULT_CONTENDED.equals(reply)) {
                return LeaseAttempt.contendedResult();
            }
            if (reply != null && reply.startsWith(RESULT_ACQ_PREFIX)) {
                String[] parts = reply.substring(RESULT_ACQ_PREFIX.length()).split(",");
                List<String> acquired = new ArrayList<>(parts.length);
                for (String part : parts) {
                    acquired.add(keys.get(Integer.parseInt(part) - 1));
                }
                return LeaseAttempt.acquired(acquired);
            }
            log.warn("授权缓存抢 Lease 返回异常结果，降级直查 PG：reply={} keys={}", reply, keys);
            return LeaseAttempt.noLease();
        } catch (RuntimeException e) {
            log.warn("授权缓存抢 Lease 失败，降级直查 PG：keys={}", keys, e);
            return LeaseAttempt.noLease();
        }
    }

    private void commitLeases(List<String> acquiredKeys, String leaseValue) {
        try {
            Object[] args = new Object[acquiredKeys.size() + 1];
            args[0] = leaseValue;
            for (int i = 0; i < acquiredKeys.size(); i++) {
                args[i + 1] = Long.toString(jitteredTtlMillis());
            }
            redis.execute(COMMIT_LEASES, acquiredKeys, args);
        } catch (RuntimeException e) {
            log.warn("授权缓存提交 Lease 失败，忽略回填：keys={}", acquiredKeys, e);
        }
    }

    private void releaseLeases(List<String> acquiredKeys, String leaseValue) {
        try {
            redis.execute(RELEASE_LEASES, acquiredKeys, leaseValue);
        } catch (RuntimeException e) {
            log.warn("授权缓存释放 Lease 失败，等待 Lease TTL 自动过期：keys={}", acquiredKeys, e);
        }
    }

    private long jitteredTtlMillis() {
        long baseMs = properties.ttl().toMillis();
        long minMs = Math.max(1L, Math.round(baseMs * 0.9));
        long maxMs = Math.max(minMs, Math.round(baseMs * 1.1));
        return minMs == maxMs ? minMs : ThreadLocalRandom.current().nextLong(minMs, maxMs + 1);
    }

    private boolean sleepJittered() {
        long baseMs = properties.spinBaseWait().toMillis();
        long jitterMs = properties.spinJitterWait().toMillis();
        long waitMs = baseMs + (jitterMs > 0 ? ThreadLocalRandom.current().nextLong(jitterMs + 1) : 0);
        if (waitMs <= 0) {
            return true;
        }
        try {
            Thread.sleep(waitMs);
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    private void evictAfterCommit(List<String> keys) {
        if (!properties.isEnabled() || keys.isEmpty()) {
            return;
        }
        List<String> snapshot = List.copyOf(keys);
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    deleteKeys(snapshot);
                }
            });
        } else {
            deleteKeys(snapshot);
        }
    }

    private void deleteKeys(List<String> keys) {
        try {
            if (keys.size() == 1) {
                redis.delete(keys.getFirst());
            } else {
                redis.delete(keys);
            }
        } catch (RuntimeException e) {
            log.warn("授权缓存提交后失效失败，回退 TTL 兜底：keys={}", keys, e);
        }
    }

    private enum FastRead {
        ALL_HIT,
        MISSING,
        CONTENDED,
        ERROR
    }

    private record LeaseAttempt(boolean hit, boolean contended, List<String> acquiredKeys) {

        boolean done() {
            return !contended;
        }

        static LeaseAttempt hitResult() {
            return new LeaseAttempt(true, false, List.of());
        }

        static LeaseAttempt contendedResult() {
            return new LeaseAttempt(false, true, List.of());
        }

        static LeaseAttempt acquired(List<String> keys) {
            return new LeaseAttempt(false, false, List.copyOf(keys));
        }

        static LeaseAttempt noLease() {
            return new LeaseAttempt(false, false, List.of());
        }
    }
}
