package im.mondchat.biz.service.dispatch;

import im.mondchat.biz.config.DispatchProperties;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.serializer.RedisSerializer;
import org.springframework.stereotype.Component;

/** 只按账号索引发现连接；缺失/错误路由仅精确清理当前 connectionId。 */
@Slf4j
@Component
public class DispatchRouteStore {

    private final StringRedisTemplate redis;
    private final Set<String> targets;

    public DispatchRouteStore(StringRedisTemplate redis, DispatchProperties properties) {
        this.redis = redis;
        this.targets = Set.copyOf(properties.targets());
    }

    public List<Route> routes(long accountId, Deadline deadline) {
        return routes(List.of(accountId), deadline).getOrDefault(accountId, List.of());
    }

    public Map<Long, List<Route>> routes(Collection<Long> accountIds, Deadline deadline) {
        List<Long> accounts = List.copyOf(new LinkedHashSet<>(accountIds));
        if (accounts.isEmpty()) {
            return Map.of();
        }
        deadline.check();
        List<Object> memberResults = redis.executePipelined(
                (RedisCallback<Object>) connection -> {
                    for (long accountId : accounts) {
                        connection.setCommands().sMembers(bytes(accountKey(accountId)));
                    }
                    return null;
                },
                RedisSerializer.string());

        Map<Long, Set<String>> connectionIdsByAccount = new LinkedHashMap<>();
        Set<String> allConnectionIds = new LinkedHashSet<>();
        for (int i = 0; i < accounts.size(); i++) {
            Set<String> connectionIds = stringSet(memberResults.get(i));
            connectionIdsByAccount.put(accounts.get(i), connectionIds);
            allConnectionIds.addAll(connectionIds);
        }
        if (allConnectionIds.isEmpty()) {
            return emptyRoutes(accounts);
        }

        deadline.check();
        List<String> connectionIds = List.copyOf(allConnectionIds);
        List<Object> hashResults = redis.executePipelined(
                (RedisCallback<Object>) connection -> {
                    for (String connectionId : connectionIds) {
                        connection.hashCommands().hGetAll(bytes(routeKey(connectionId)));
                    }
                    return null;
                },
                RedisSerializer.string());

        Map<String, Map<String, String>> hashes = new HashMap<>();
        for (int i = 0; i < connectionIds.size(); i++) {
            hashes.put(connectionIds.get(i), stringMap(hashResults.get(i)));
        }

        Map<Long, List<Route>> result = new LinkedHashMap<>();
        List<StaleRoute> stale = new ArrayList<>();
        for (long accountId : accounts) {
            List<Route> found = new ArrayList<>();
            for (String connectionId : connectionIdsByAccount.getOrDefault(accountId, Set.of())) {
                deadline.check();
                Map<String, String> hash = hashes.getOrDefault(connectionId, Map.of());
                String routeAccount = text(hash, "account_id");
                String target = text(hash, "grpc_target");
                String nodeId = text(hash, "node_id");
                if (routeAccount == null
                        || target == null
                        || nodeId == null
                        || !Long.toString(accountId).equals(routeAccount)
                        || !targets.contains(target)) {
                    stale.add(new StaleRoute(accountId, connectionId));
                    log.warn(
                            "丢弃无效 Dispatch 路由：connectionId={} accountId={} routeAccount={} target={}",
                            connectionId,
                            accountId,
                            routeAccount,
                            target);
                    continue;
                }
                found.add(new Route(connectionId, accountId, target));
            }
            result.put(accountId, List.copyOf(found));
        }
        removeStale(stale);
        return result;
    }

    private void removeStale(List<StaleRoute> stale) {
        if (stale.isEmpty()) {
            return;
        }
        try {
            redis.executePipelined(
                    (RedisCallback<Object>) connection -> {
                        for (StaleRoute route : stale) {
                            connection
                                    .setCommands()
                                    .sRem(bytes(accountKey(route.accountId())), bytes(route.connectionId()));
                        }
                        return null;
                    },
                    RedisSerializer.string());
        } catch (RuntimeException e) {
            log.warn("清理无效 Dispatch 路由失败", e);
        }
    }

    private static Map<Long, List<Route>> emptyRoutes(List<Long> accounts) {
        Map<Long, List<Route>> result = new LinkedHashMap<>();
        for (long accountId : accounts) {
            result.put(accountId, List.of());
        }
        return result;
    }

    private static Set<String> stringSet(Object value) {
        if (!(value instanceof Set<?> set)) {
            return Set.of();
        }
        Set<String> result = new LinkedHashSet<>();
        for (Object item : set) {
            result.add(asString(item));
        }
        return result;
    }

    private static Map<String, String> stringMap(Object value) {
        if (!(value instanceof Map<?, ?> map)) {
            return Map.of();
        }
        Map<String, String> result = new HashMap<>();
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            result.put(asString(entry.getKey()), asString(entry.getValue()));
        }
        return result;
    }

    private static String asString(Object value) {
        if (value instanceof byte[] bytes) {
            return new String(bytes, StandardCharsets.UTF_8);
        }
        return value == null ? null : value.toString();
    }

    private static String text(Map<String, String> hash, String field) {
        String value = hash.get(field);
        return value == null || value.isBlank() ? null : value;
    }

    private static byte[] bytes(String value) {
        return value.getBytes(StandardCharsets.UTF_8);
    }

    private static String accountKey(long accountId) {
        return "mondchat:account:" + accountId;
    }

    private static String routeKey(String connectionId) {
        return "mondchat:route:" + connectionId;
    }

    public record Route(String connectionId, long accountId, String grpcTarget) {}

    private record StaleRoute(long accountId, String connectionId) {}

    public record Deadline(long nanos) {
        public static Deadline after(Duration timeout) {
            return new Deadline(System.nanoTime() + timeout.toNanos());
        }

        public void check() {
            if (System.nanoTime() - nanos >= 0) {
                throw new IllegalStateException("Dispatch Redis route lookup deadline exceeded");
            }
        }
    }
}
