package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;

import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.service.dispatch.DispatchRouteStore;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;

class DispatchContractTest extends ApiTestSupport {

    @Autowired
    DispatchRouteStore routeStore;

    @Autowired
    StringRedisTemplate redis;

    @Autowired
    DispatchProperties dispatchProperties;

    @Test
    void 路由target被篡改时阻断且只清当前错误索引() {
        long accountId = 988877766L;
        String index = "mondchat:account:" + accountId;
        String connectionId = "tampered-connection";
        redis.delete(index);
        redis.opsForSet().add(index, connectionId);
        redis.opsForHash()
                .putAll(
                        "mondchat:route:" + connectionId,
                        Map.of(
                                "account_id", Long.toString(accountId),
                                "node_id", "node-1",
                                "grpc_target", "http://attacker.invalid:1"));

        assertThat(routeStore.routes(accountId, DispatchRouteStore.Deadline.after(Duration.ofSeconds(2))))
                .isEmpty();
        assertThat(redis.opsForSet().isMember(index, connectionId)).isFalse();
        assertThat(redis.opsForHash().hasKey("mondchat:route:" + connectionId, "grpc_target"))
                .isTrue();
        redis.delete("mondchat:route:" + connectionId);
    }

    @Test
    void route哈希缺失只精确移除当前connectionId() {
        long accountId = 988877767L;
        String index = "mondchat:account:" + accountId;
        redis.delete(index);
        redis.opsForSet().add(index, "missing-connection");
        assertThat(routeStore.routes(accountId, DispatchRouteStore.Deadline.after(Duration.ofSeconds(2))))
                .isEmpty();
        assertThat(redis.opsForSet().isMember(index, "missing-connection")).isFalse();
    }

    @Test
    void 批量路由查询按账号返回并只清理错误索引() {
        long first = 988877770L;
        long second = 988877771L;
        long empty = 988877772L;
        String firstConnection = "batch-first";
        String secondConnection = "batch-second";
        String missingConnection = "batch-missing";
        String target = dispatchProperties.targets().getFirst();

        redis.opsForSet().add("mondchat:account:" + first, firstConnection);
        redis.opsForHash()
                .putAll(
                        "mondchat:route:" + firstConnection,
                        Map.of("account_id", Long.toString(first), "node_id", "node-1", "grpc_target", target));
        redis.opsForSet().add("mondchat:account:" + second, secondConnection, missingConnection);
        redis.opsForHash()
                .putAll(
                        "mondchat:route:" + secondConnection,
                        Map.of("account_id", Long.toString(second), "node_id", "node-1", "grpc_target", target));

        Map<Long, List<DispatchRouteStore.Route>> routes = routeStore.routes(
                List.of(first, second, empty), DispatchRouteStore.Deadline.after(Duration.ofSeconds(2)));

        assertThat(routes.get(first))
                .extracting(DispatchRouteStore.Route::connectionId)
                .containsExactly(firstConnection);
        assertThat(routes.get(second))
                .extracting(DispatchRouteStore.Route::connectionId)
                .containsExactly(secondConnection);
        assertThat(routes.get(empty)).isEmpty();
        assertThat(redis.opsForSet().isMember("mondchat:account:" + second, missingConnection))
                .isFalse();
        assertThat(redis.opsForSet().isMember("mondchat:account:" + first, firstConnection))
                .isTrue();

        redis.delete(List.of(
                "mondchat:account:" + first,
                "mondchat:account:" + second,
                "mondchat:route:" + firstConnection,
                "mondchat:route:" + secondConnection));
    }
}
