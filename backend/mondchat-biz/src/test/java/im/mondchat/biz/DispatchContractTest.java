package im.mondchat.biz;

import static org.assertj.core.api.Assertions.assertThat;

import im.mondchat.biz.service.dispatch.DispatchRouteStore;
import java.time.Duration;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;

class DispatchContractTest extends ApiTestSupport {

    @Autowired
    DispatchRouteStore routeStore;

    @Autowired
    StringRedisTemplate redis;

    @Test
    void 路由target被篡改时阻断且只清当前错误索引() {
        long accountId = 988877766L;
        String index = "mondchat:account:" + accountId;
        String connectionId = "tampered-connection";
        redis.delete(index);
        redis.opsForSet().add(index, connectionId);
        redis.opsForHash().putAll("mondchat:route:" + connectionId, Map.of(
                "account_id", Long.toString(accountId),
                "node_id", "node-1",
                "grpc_target", "http://attacker.invalid:1"));

        assertThat(routeStore.routes(accountId, DispatchRouteStore.Deadline.after(Duration.ofSeconds(2)))).isEmpty();
        assertThat(redis.opsForSet().isMember(index, connectionId)).isFalse();
        assertThat(redis.opsForHash().hasKey("mondchat:route:" + connectionId, "grpc_target")).isTrue();
        redis.delete("mondchat:route:" + connectionId);
    }

    @Test
    void route哈希缺失只精确移除当前connectionId() {
        long accountId = 988877767L;
        String index = "mondchat:account:" + accountId;
        redis.delete(index);
        redis.opsForSet().add(index, "missing-connection");
        assertThat(routeStore.routes(accountId, DispatchRouteStore.Deadline.after(Duration.ofSeconds(2)))).isEmpty();
        assertThat(redis.opsForSet().isMember(index, "missing-connection")).isFalse();
    }
}
