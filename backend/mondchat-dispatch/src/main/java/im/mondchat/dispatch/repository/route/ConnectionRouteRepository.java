package im.mondchat.dispatch.repository.route;

import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public interface ConnectionRouteRepository {
    CompletableFuture<Boolean> register(ConnectionRoute route, int ttlSeconds, Duration timeout);

    CompletableFuture<Boolean> renew(UUID connectionId, String accountId, int ttlSeconds, Duration timeout);

    CompletableFuture<Boolean> cleanup(UUID connectionId, String accountId, Duration timeout);
}
