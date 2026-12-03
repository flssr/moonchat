package im.mondchat.biz.service.dispatch;

import im.mondchat.biz.config.DispatchProperties;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.core.StringRedisTemplate;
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
        String index = "mondchat:account:" + accountId;
        Set<String> connectionIds = redis.opsForSet().members(index);
        if (connectionIds == null || connectionIds.isEmpty()) {
            return List.of();
        }
        List<Route> routes = new ArrayList<>();
        for (String connectionId : connectionIds) {
            deadline.check();
            Map<Object, Object> hash = redis.opsForHash().entries("mondchat:route:" + connectionId);
            String routeAccount = text(hash, "account_id");
            String target = text(hash, "grpc_target");
            String nodeId = text(hash, "node_id");
            if (routeAccount == null || target == null || nodeId == null
                    || !Long.toString(accountId).equals(routeAccount) || !targets.contains(target)) {
                redis.opsForSet().remove(index, connectionId);
                log.warn("丢弃无效 Dispatch 路由：connectionId={} accountId={} routeAccount={} target={}",
                        connectionId, accountId, routeAccount, target);
                continue;
            }
            routes.add(new Route(connectionId, accountId, target));
        }
        return List.copyOf(routes);
    }

    private static String text(Map<Object, Object> hash, String field) {
        Object value = hash.get(field);
        return value == null || value.toString().isBlank() ? null : value.toString();
    }

    public record Route(String connectionId, long accountId, String grpcTarget) {
    }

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
