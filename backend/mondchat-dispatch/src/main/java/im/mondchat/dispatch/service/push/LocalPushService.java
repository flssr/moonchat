package im.mondchat.dispatch.service.push;

import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

public final class LocalPushService {
    private final ConnectionRegistry registry;
    private final LocalPushPolicy policy;

    public LocalPushService(ConnectionRegistry registry, LocalPushPolicy policy) {
        this.registry = registry;
        this.policy = policy;
    }

    public LocalPushResult push(LocalPushCommand command) {
        List<Attempt> attempts = new ArrayList<>();
        for (UUID connectionId : command.connectionIds()) {
            Connection connection = registry.find(connectionId).orElse(null);
            CompletableFuture<Boolean> write = connection == null
                    ? CompletableFuture.completedFuture(false)
                    : connection.push(command.expectedAccountId(), command.serverFrame());
            attempts.add(new Attempt(connectionId, connection, write));
        }

        boolean completed = awaitAll(attempts);
        List<LocalPushResult.TargetResult> results = new ArrayList<>(attempts.size());
        for (Attempt attempt : attempts) {
            boolean accepted = completed && Boolean.TRUE.equals(attempt.write().join());
            results.add(new LocalPushResult.TargetResult(attempt.connectionId(),
                    accepted ? LocalPushResult.Outcome.ACCEPTED : LocalPushResult.Outcome.MISSING));
        }
        return new LocalPushResult(results);
    }

    private boolean awaitAll(List<Attempt> attempts) {
        CompletableFuture<?>[] writes = attempts.stream().map(Attempt::write).toArray(CompletableFuture[]::new);
        try {
            CompletableFuture.allOf(writes).get(policy.waitTimeout().toMillis(), TimeUnit.MILLISECONDS);
            return true;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException e) {
            // One bounded wait for the whole request; slow targets must not be awaited serially.
        }
        attempts.forEach(attempt -> {
            if (attempt.connection() != null) {
                attempt.connection().close();
            }
        });
        return false;
    }

    private record Attempt(UUID connectionId, Connection connection, CompletableFuture<Boolean> write) {
    }
}
