package im.mondchat.dispatch.runtime;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.dispatch.access.grpc.DispatchGrpcServer;
import im.mondchat.dispatch.access.ws.DispatchWebSocketServer;
import im.mondchat.dispatch.repository.route.redis.RedisConnectionRouteRepository;
import im.mondchat.dispatch.service.connection.Connection;
import im.mondchat.dispatch.service.connection.ConnectionRegistry;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

class DispatchRuntimeTest {
    private final ConnectionRegistry registry = mock(ConnectionRegistry.class);
    private final DispatchGrpcServer grpcServer = mock(DispatchGrpcServer.class);
    private final DispatchWebSocketServer webSocketServer = mock(DispatchWebSocketServer.class);
    private final RedisConnectionRouteRepository routes = mock(RedisConnectionRouteRepository.class);

    @Test
    void stopDrainsConnectionsAndThenStopsServersAndRedis() {
        Connection connection = mock(Connection.class);
        when(registry.all()).thenReturn(List.of(connection));
        when(connection.closed()).thenReturn(CompletableFuture.completedFuture(null));
        DispatchRuntime runtime = runtime(Duration.ofSeconds(1));

        assertFalse(runtime.draining());
        runtime.start();
        runtime.stop();

        InOrder order = inOrder(grpcServer, webSocketServer, connection, routes);
        order.verify(grpcServer).start();
        order.verify(webSocketServer).start();
        order.verify(connection).close();
        order.verify(grpcServer).stop();
        order.verify(webSocketServer).stop();
        order.verify(routes).close();
        assertTrue(runtime.draining());
    }

    @Test
    void stopHasABoundedWaitForConnectionsThatNeverClose() {
        Connection connection = mock(Connection.class);
        when(registry.all()).thenReturn(List.of(connection));
        when(connection.closed()).thenReturn(new CompletableFuture<>());
        DispatchRuntime runtime = runtime(Duration.ofMillis(20));

        runtime.start();
        long started = System.nanoTime();
        runtime.stop();
        long elapsedMillis = (System.nanoTime() - started) / 1_000_000;

        assertTrue(elapsedMillis < 1_000, "stop should be bounded, took " + elapsedMillis + "ms");
        verify(connection).close();
        verify(grpcServer).stop();
        verify(webSocketServer).stop();
        verify(routes).close();
    }

    @Test
    void startFailureStopsEverythingAndIsNotRetried() {
        doThrow(new IllegalStateException("bind failed")).when(grpcServer).start();
        DispatchRuntime runtime = runtime(Duration.ofSeconds(1));

        assertThrows(IllegalStateException.class, runtime::start);

        verify(webSocketServer, never()).start();
        verify(grpcServer).stop();
        verify(webSocketServer).stop();
        verify(routes).close();
        assertTrue(runtime.draining());

        runtime.stop();
        verify(grpcServer, times(1)).stop();
        verify(webSocketServer, times(1)).stop();
        verify(routes, times(1)).close();
    }

    private DispatchRuntime runtime(Duration cleanupTimeout) {
        return new DispatchRuntime(registry, grpcServer, webSocketServer, routes, null, cleanupTimeout);
    }
}
