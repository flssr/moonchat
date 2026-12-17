package im.mondchat.biz.service.dispatch;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushBatchRequest;
import im.mondchat.common.dispatch.PushBatchResponse;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.PushResponse;
import io.grpc.Server;
import io.grpc.ServerBuilder;
import io.grpc.stub.StreamObserver;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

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
            byte[] payload = new byte[] {0, (byte) 0xff, 7};
            when(frames.read(any())).thenReturn(payload);
            when(routes.routes(eq(42L), any()))
                    .thenReturn(List.of(
                            new DispatchRouteStore.Route(UUID.randomUUID().toString(), 42L, target),
                            new DispatchRouteStore.Route(UUID.randomUUID().toString(), 42L, target)));
            publisher = new DispatchPublisher(
                    new DispatchProperties(List.of(target), null, 2, 4, Duration.ofSeconds(2), 4), routes, frames);

            publisher.read(new MessageResponses.ConversationState("conversation", "0", "0", 0, null, "dm", "42"), 42);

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

    @Test
    void roomMessageEncodesOnlyDistinctPayloads() {
        DispatchRouteStore routes = mock(DispatchRouteStore.class);
        DispatchFrames frames = mock(DispatchFrames.class);
        when(frames.message(any(), anyInt())).thenReturn(new byte[] {1});
        when(routes.routes(anyCollection(), any())).thenReturn(Map.of());
        DispatchPublisher publisher = new DispatchPublisher(
                new DispatchProperties(List.of("localhost:1"), null, 2, 4, Duration.ofSeconds(2), 4), routes, frames);
        try {
            List<Long> recipients = LongStream.rangeClosed(1, 100).boxed().toList();
            publisher.message(
                    new MessageResponses.Message(
                            "91",
                            "42",
                            "7",
                            "1",
                            null,
                            "hello",
                            Instant.parse("2026-12-03T10:00:00Z"),
                            "room",
                            "77",
                            null),
                    "room",
                    77L,
                    recipients,
                    Set.of());

            verify(frames, timeout(2000).times(2)).message(any(), anyInt());
        } finally {
            publisher.destroy();
        }
    }

    @Test
    void dmMessageUsesEachAccountsConversationRef() {
        DispatchRouteStore routes = mock(DispatchRouteStore.class);
        DispatchFrames frames = mock(DispatchFrames.class);
        when(frames.message(any(), anyInt())).thenReturn(new byte[] {1});
        when(routes.routes(anyCollection(), any())).thenReturn(Map.of());
        DispatchPublisher publisher = new DispatchPublisher(
                new DispatchProperties(List.of("localhost:1"), null, 2, 4, Duration.ofSeconds(2), 4), routes, frames);
        try {
            publisher.message(
                    new MessageResponses.Message(
                            "91",
                            "42",
                            "7",
                            "1",
                            null,
                            "hello",
                            Instant.parse("2026-12-03T10:00:00Z"),
                            "dm",
                            "2",
                            null),
                    "dm",
                    2L,
                    List.of(1L, 2L),
                    Set.of());

            ArgumentCaptor<MessageResponses.Message> messages = ArgumentCaptor.forClass(MessageResponses.Message.class);
            ArgumentCaptor<Integer> deltas = ArgumentCaptor.forClass(Integer.class);
            verify(frames, timeout(2000).times(2)).message(messages.capture(), deltas.capture());

            Map<String, Integer> payloads = new HashMap<>();
            for (int i = 0; i < messages.getAllValues().size(); i++) {
                payloads.put(
                        messages.getAllValues().get(i).conversationRef(),
                        deltas.getAllValues().get(i));
            }
            assertEquals(Map.of("2", 0, "1", 1), payloads);
        } finally {
            publisher.destroy();
        }
    }

    @Test
    void 引用摘要只发给能看到被引用消息的账号() {
        DispatchRouteStore routes = mock(DispatchRouteStore.class);
        DispatchFrames frames = mock(DispatchFrames.class);
        when(frames.message(any(), anyInt())).thenReturn(new byte[] {1});
        when(routes.routes(anyCollection(), any())).thenReturn(Map.of());
        DispatchPublisher publisher = new DispatchPublisher(
                new DispatchProperties(List.of("localhost:1"), null, 2, 4, Duration.ofSeconds(2), 4), routes, frames);
        try {
            MessageResponses.Message message = new MessageResponses.Message(
                    "92",
                    "42",
                    "8",
                    "3",
                    null,
                    "回复正文",
                    Instant.parse("2026-12-03T10:01:00Z"),
                    "room",
                    "77",
                    new MessageResponses.Reply("91", "9", "被引用原文"));
            publisher.message(message, "room", 77L, List.of(1L, 2L), Set.of(1L));

            ArgumentCaptor<MessageResponses.Message> messages = ArgumentCaptor.forClass(MessageResponses.Message.class);
            verify(frames, timeout(2000).times(2)).message(messages.capture(), anyInt());
            Map<Boolean, MessageResponses.Message> byReply = new LinkedHashMap<>();
            for (MessageResponses.Message captured : messages.getAllValues()) {
                byReply.put(captured.replyTo() != null, captured);
            }
            assertEquals("被引用原文", byReply.get(true).replyTo().text());
            assertEquals(null, byReply.get(false).replyTo());
        } finally {
            publisher.destroy();
        }
    }

    @Test
    void messageChunksRecipientsIntoBatchesPerTarget() throws Exception {
        List<PushBatchRequest> requests = new CopyOnWriteArrayList<>();
        CountDownLatch received = new CountDownLatch(2);
        Server server = ServerBuilder.forPort(0)
                .addService(new DispatchGrpc.DispatchImplBase() {
                    @Override
                    public void pushBatch(PushBatchRequest request, StreamObserver<PushBatchResponse> observer) {
                        requests.add(request);
                        observer.onNext(PushBatchResponse.getDefaultInstance());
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
            byte[] payload = new byte[] {1};
            when(frames.message(any(), anyInt())).thenReturn(payload);
            Map<Long, List<DispatchRouteStore.Route>> found = new LinkedHashMap<>();
            for (long accountId = 1; accountId <= 65; accountId++) {
                found.put(
                        accountId, List.of(new DispatchRouteStore.Route("connection-" + accountId, accountId, target)));
            }
            when(routes.routes(anyCollection(), any())).thenReturn(found);
            publisher = new DispatchPublisher(
                    new DispatchProperties(List.of(target), null, 2, 4, Duration.ofSeconds(2), 4), routes, frames);

            publisher.message(
                    new MessageResponses.Message(
                            "91",
                            "42",
                            "7",
                            "1",
                            null,
                            "hello",
                            Instant.parse("2026-12-03T10:00:00Z"),
                            "room",
                            "77",
                            null),
                    "room",
                    77L,
                    LongStream.rangeClosed(1, 65).boxed().toList(),
                    Set.of());

            assertTrue(received.await(5, TimeUnit.SECONDS));
            assertEquals(2, requests.size());
            assertEquals(
                    65,
                    requests.stream()
                            .mapToInt(PushBatchRequest::getRequestsCount)
                            .sum());
            assertTrue(requests.stream().allMatch(request -> request.getRequestsCount() <= 64));
            assertEquals("1", requests.get(0).getRequests(0).getExpectedAccountId());
        } finally {
            if (publisher != null) {
                publisher.destroy();
            }
            server.shutdownNow();
        }
    }
}
