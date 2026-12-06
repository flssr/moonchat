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
        List<Attempt> attempts = attempts(command);
        awaitAll(attempts);
        List<LocalPushResult.TargetResult> results = new ArrayList<>(attempts.size());
        for (Attempt attempt : attempts) {
            results.add(new LocalPushResult.TargetResult(attempt.connectionId(), outcome(attempt)));
        }
        return new LocalPushResult(results);
    }

    public LocalPushBatchResult pushBatch(List<LocalPushCommand> commands) {
        List<Attempt> attempts = new ArrayList<>();
        for (LocalPushCommand command : commands) {
            attempts.addAll(attempts(command));
        }
        awaitAll(attempts);
        int accepted = 0;
        int missing = 0;
        for (Attempt attempt : attempts) {
            if (outcome(attempt) == LocalPushResult.Outcome.ACCEPTED) {
                accepted++;
            } else {
                missing++;
            }
        }
        return new LocalPushBatchResult(accepted, missing);
    }

    private List<Attempt> attempts(LocalPushCommand command) {
        List<Attempt> attempts = new ArrayList<>(command.connectionIds().size());
        for (UUID connectionId : command.connectionIds()) {
            Connection connection = registry.find(connectionId).orElse(null);
            CompletableFuture<Boolean> write = connection == null
                    ? CompletableFuture.completedFuture(false)
                    : connection.push(command.expectedAccountId(), command.serverFrame());
            attempts.add(new Attempt(connectionId, connection, write));
        }
        return attempts;
    }

    private void awaitAll(List<Attempt> attempts) {
        if (attempts.isEmpty()) {
            return;
        }
        CompletableFuture<?>[] writes = attempts.stream().map(Attempt::write).toArray(CompletableFuture[]::new);
        try {
            CompletableFuture.allOf(writes).get(policy.waitTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException e) {
            // One bounded wait for the whole request; slow targets must not be awaited serially.
        }
        for (Attempt attempt : attempts) {
            if (!attempt.write().isDone() && attempt.connection() != null) {
                attempt.connection().close();
            }
        }
    }

    private static LocalPushResult.Outcome outcome(Attempt attempt) {
        CompletableFuture<Boolean> write = attempt.write();
        if (!write.isDone() || write.isCompletedExceptionally()) {
            return LocalPushResult.Outcome.MISSING;
        }
        return Boolean.TRUE.equals(write.join())
                ? LocalPushResult.Outcome.ACCEPTED
                : LocalPushResult.Outcome.MISSING;
    }

    private record Attempt(UUID connectionId, Connection connection,
            CompletableFuture<Boolean> write) {
    }
}
