package im.mondchat.biz.service.dispatch;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import io.grpc.Server;
import io.grpc.ServerBuilder;
import io.grpc.stub.StreamObserver;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

class DispatchPublisherTest {
    @Test
    void groupsTargetsAndSendsTheAccountAtRequestLevel() throws Exception {
        List<PushRequest> requests = new CopyOnWriteArrayList<>();
        CountDownLatch received = new CountDownLatch(1);
        Server server = ServerBuilder.forPort(0)
                .addService(new DispatchGrpc.DispatchImplBase() {
                    @Override
                    public void push(PushRequest request, StreamObserver<PushResponse> observer) {
                        requests.add(request);
                        observer.onNext(PushResponse.getDefaultInstance());
                        observer.onCompleted();
                        received.countDown();
                    }
                })
                .build()
                .start();
        DispatchPublisher publisher = null;
        try {
            String target = "localhost:" + server.getPort();
            DispatchRouteStore routes = mock(DispatchRouteStore.class);
            DispatchFrames frames = mock(DispatchFrames.class);
            byte[] payload = new byte[]{0, (byte) 0xff, 7};
            when(frames.read(any())).thenReturn(payload);
            when(routes.routes(eq(42L), any())).thenReturn(List.of(
                    new DispatchRouteStore.Route(UUID.randomUUID().toString(), 42L, target),
                    new DispatchRouteStore.Route(UUID.randomUUID().toString(), 42L, target)));
            publisher = new DispatchPublisher(new DispatchProperties(List.of(target), null, 2, 4,
                    Duration.ofSeconds(2), 4), routes, frames);

            publisher.read(new MessageResponses.ConversationState("conversation", "0", "0", 0, null,
                    "dm", "42"), 42);

            assertTrue(received.await(5, TimeUnit.SECONDS));
            assertEquals(1, requests.size());
            PushRequest request = requests.get(0);
            assertEquals("42", request.getExpectedAccountId());
            assertEquals(2, request.getTargetsCount());
            assertArrayEquals(payload, request.getServerFrame().toByteArray());
        } finally {
            if (publisher != null) {
                publisher.destroy();
            }
            server.shutdownNow();
        }
    }
}
