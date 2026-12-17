package im.mondchat.dispatch.repository.route.redis;

import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;

import im.mondchat.dispatch.repository.route.ConnectionRoute;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Test;

class RedisConnectionRouteRepositoryTest {
    @Test
    void registrationAndCleanupFuturesHaveTheirOwnBound() throws Exception {
        ExecutorService executor = Executors.newSingleThreadExecutor();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        executor.execute(() -> {
            started.countDown();
            try {
                release.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        try {
            assertTrue(started.await(1, TimeUnit.SECONDS));
            RedisConnectionRouteRepository routes =
                    new RedisConnectionRouteRepository(null, executor, Duration.ofSeconds(1));
            UUID id = UUID.randomUUID();
            ExecutionException registration = assertThrows(
                    ExecutionException.class,
                    () -> routes.register(new ConnectionRoute(id, "42", "node", "target"), 60, Duration.ofMillis(20))
                            .get(1, TimeUnit.SECONDS));
            assertInstanceOf(TimeoutException.class, registration.getCause());
            ExecutionException cleanup = assertThrows(
                    ExecutionException.class,
                    () -> routes.cleanup(id, "42", Duration.ofMillis(20)).get(1, TimeUnit.SECONDS));
            assertInstanceOf(TimeoutException.class, cleanup.getCause());
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }

    @Test
    void rejectedOffloadFailsInsteadOfBlocking() {
        Executor executor = mock(Executor.class);
        doThrow(new RejectedExecutionException("full")).when(executor).execute(any(Runnable.class));
        RedisConnectionRouteRepository routes =
                new RedisConnectionRouteRepository(null, executor, Duration.ofSeconds(1));
        ExecutionException error = assertThrows(
                ExecutionException.class,
                () -> routes.register(
                                new ConnectionRoute(UUID.randomUUID(), "42", "node", "target"),
                                60,
                                Duration.ofSeconds(1))
                        .get(1, TimeUnit.SECONDS));
        assertInstanceOf(RejectedExecutionException.class, error.getCause());
    }
}
