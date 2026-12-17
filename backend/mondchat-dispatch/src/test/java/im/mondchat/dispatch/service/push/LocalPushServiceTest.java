package im.mondchat.dispatch.service.push;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;

class LocalPushServiceTest {
    @Test
    void aggregatesResultsInRequestOrder() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        Connection first = mock(Connection.class);
        Connection third = mock(Connection.class);
        UUID firstId = UUID.randomUUID();
        UUID missingId = UUID.randomUUID();
        UUID thirdId = UUID.randomUUID();
        byte[] payload = new byte[] {0, (byte) 0xff, 7};
        when(registry.find(firstId)).thenReturn(Optional.of(first));
        when(registry.find(missingId)).thenReturn(Optional.empty());
        when(registry.find(thirdId)).thenReturn(Optional.of(third));
        when(first.push("42", payload)).thenReturn(CompletableFuture.completedFuture(true));
        when(third.push("42", payload)).thenReturn(CompletableFuture.completedFuture(false));

        LocalPushResult result = new LocalPushService(registry, new LocalPushPolicy(Duration.ofSeconds(1)))
                .push(new LocalPushCommand("42", payload, List.of(firstId, missingId, thirdId)));

        assertEquals(
                List.of(
                        new LocalPushResult.TargetResult(firstId, LocalPushResult.Outcome.ACCEPTED),
                        new LocalPushResult.TargetResult(missingId, LocalPushResult.Outcome.MISSING),
                        new LocalPushResult.TargetResult(thirdId, LocalPushResult.Outcome.MISSING)),
                result.results());
    }

    @Test
    void timeoutUsesOneBoundedWaitInsteadOfWaitingPerTarget() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        List<Connection> connections = new ArrayList<>();
        List<UUID> ids = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            Connection connection = mock(Connection.class);
            UUID id = UUID.randomUUID();
            when(registry.find(id)).thenReturn(Optional.of(connection));
            when(connection.push(any(), any())).thenReturn(new CompletableFuture<>());
            connections.add(connection);
            ids.add(id);
        }

        long started = System.nanoTime();
        LocalPushResult result = new LocalPushService(registry, new LocalPushPolicy(Duration.ofMillis(100)))
                .push(new LocalPushCommand("42", new byte[] {1}, ids));
        long elapsedMillis = (System.nanoTime() - started) / 1_000_000;

        assertTrue(elapsedMillis < 350, "expected one bounded wait, took " + elapsedMillis + "ms");
        assertEquals(
                ids,
                result.results().stream()
                        .map(LocalPushResult.TargetResult::connectionId)
                        .toList());
        assertTrue(result.results().stream().allMatch(target -> target.outcome() == LocalPushResult.Outcome.MISSING));
        connections.forEach(connection -> verify(connection).close());
    }

    @Test
    void batchAggregatesTargetsAcrossCommandsAndClosesOnlyIncompleteWrites() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        Connection accepted = mock(Connection.class);
        Connection hung = mock(Connection.class);
        UUID acceptedId = UUID.randomUUID();
        UUID hungId = UUID.randomUUID();
        byte[] payload = new byte[] {1};
        when(registry.find(acceptedId)).thenReturn(Optional.of(accepted));
        when(registry.find(hungId)).thenReturn(Optional.of(hung));
        when(accepted.push("42", payload)).thenReturn(CompletableFuture.completedFuture(true));
        when(hung.push("43", payload)).thenReturn(new CompletableFuture<>());

        LocalPushBatchResult result = new LocalPushService(registry, new LocalPushPolicy(Duration.ofMillis(50)))
                .pushBatch(List.of(
                        new LocalPushCommand("42", payload, List.of(acceptedId)),
                        new LocalPushCommand("43", payload, List.of(hungId))));

        assertEquals(new LocalPushBatchResult(1, 1), result);
        verify(accepted, never()).close();
        verify(hung).close();
    }

    @Test
    void missingConnectionIsMissingWithoutClosingAnything() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        UUID id = UUID.randomUUID();
        when(registry.find(id)).thenReturn(Optional.empty());

        LocalPushResult result = new LocalPushService(registry, new LocalPushPolicy(Duration.ofSeconds(1)))
                .push(new LocalPushCommand("42", new byte[] {1}, List.of(id)));

        assertEquals(List.of(new LocalPushResult.TargetResult(id, LocalPushResult.Outcome.MISSING)), result.results());
    }

    @Test
    void rejectedAccountDoesNotReachAnotherConnection() {
        ConnectionRegistry registry = mock(ConnectionRegistry.class);
        Connection connection = mock(Connection.class);
        UUID id = UUID.randomUUID();
        when(registry.find(id)).thenReturn(Optional.of(connection));
        when(connection.push("43", new byte[] {1})).thenReturn(new CompletableFuture<>());

        LocalPushResult result = new LocalPushService(registry, new LocalPushPolicy(Duration.ofMillis(20)))
                .push(new LocalPushCommand("43", new byte[] {1}, List.of(id)));

        assertEquals(LocalPushResult.Outcome.MISSING, result.results().get(0).outcome());
        verify(connection).close();
        verify(connection, never()).push("42", new byte[] {1});
    }
}
