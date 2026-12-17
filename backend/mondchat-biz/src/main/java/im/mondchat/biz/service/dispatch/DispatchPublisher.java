package im.mondchat.biz.service.dispatch;

import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushBatchRequest;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.Target;
import io.grpc.ManagedChannel;
import io.grpc.ManagedChannelBuilder;
import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 提交后通知：有界队列、独立线程、按 target 批量 Push；失败只记日志。 */
@Slf4j
@Component
public class DispatchPublisher {

    private static final int BATCH_REQUESTS = 64;
    private static final int BATCH_BYTES = 1024 * 1024;
    private static final int BATCH_TARGETS = 512;

    private final DispatchProperties properties;
    private final DispatchRouteStore routes;
    private final DispatchFrames frames;
    private final ThreadPoolExecutor executor;
    private final Map<String, ManagedChannel> channels = new LinkedHashMap<>();

    public DispatchPublisher(DispatchProperties properties, DispatchRouteStore routes, DispatchFrames frames) {
        this.properties = properties;
        this.routes = routes;
        this.frames = frames;
        this.executor = new ThreadPoolExecutor(
                properties.poolSize(),
                properties.poolSize(),
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(properties.queueCapacity()),
                new ThreadFactory());
    }

    public void afterCommit(Runnable task) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    submit(task);
                }
            });
        } else {
            submit(task);
        }
    }

    public void message(
            MessageResponses.Message message,
            String conversationType,
            long conversationRef,
            List<Long> recipients,
            Set<Long> replyVisible) {
        List<Long> snapshot = List.copyOf(recipients);
        Set<Long> replyAudience = Set.copyOf(replyVisible);
        long senderId = Long.parseLong(message.senderId());
        afterCommit(() -> {
            DispatchRouteStore.Deadline deadline = DispatchRouteStore.Deadline.after(properties.timeout());
            Map<Long, List<DispatchRouteStore.Route>> foundByAccount;
            try {
                foundByAccount = routes.routes(snapshot, deadline);
            } catch (RuntimeException e) {
                log.warn("消息提交后路由查询失败：messageId={}", message.messageId(), e);
                return;
            }
            Map<PayloadKey, byte[]> payloads = new LinkedHashMap<>();
            Map<String, List<PushRequest>> requestsByTarget = new LinkedHashMap<>();
            for (long accountId : snapshot) {
                try {
                    String ref = "dm".equals(conversationType)
                            ? Long.toString(accountId == senderId ? conversationRef : senderId)
                            : Long.toString(conversationRef);
                    int unreadDelta = accountId == senderId ? 0 : 1;
                    boolean includeReply = message.replyTo() != null && replyAudience.contains(accountId);
                    // 看不到被引用消息的接收人只拿不带 summary 的同一事件，不能借引用越权读取。
                    MessageResponses.Message payloadMessage = includeReply ? message : message.withoutReply();
                    PayloadKey key = new PayloadKey(ref, unreadDelta, includeReply);
                    byte[] payload = payloads.computeIfAbsent(
                            key,
                            ignored -> frames.message(
                                    payloadMessage.withConversation(conversationType, ref), unreadDelta));
                    List<DispatchRouteStore.Route> found = foundByAccount.getOrDefault(accountId, List.of());
                    if (found.isEmpty()) {
                        continue;
                    }
                    Map<String, List<Target>> targetsByNode = new LinkedHashMap<>();
                    for (DispatchRouteStore.Route route : found) {
                        deadline.check();
                        targetsByNode
                                .computeIfAbsent(route.grpcTarget(), ignored -> new ArrayList<>())
                                .add(Target.newBuilder()
                                        .setConnectionId(route.connectionId())
                                        .build());
                    }
                    for (Map.Entry<String, List<Target>> entry : targetsByNode.entrySet()) {
                        requestsByTarget
                                .computeIfAbsent(entry.getKey(), ignored -> new ArrayList<>())
                                .add(pushRequest(accountId, payload, entry.getValue()));
                    }
                } catch (RuntimeException e) {
                    log.warn("消息提交后通知失败：accountId={} messageId={}", accountId, message.messageId(), e);
                }
            }
            for (Map.Entry<String, List<PushRequest>> entry : requestsByTarget.entrySet()) {
                pushBatches(entry.getKey(), entry.getValue());
            }
        });
    }

    public void read(MessageResponses.ConversationState state, long accountId) {
        byte[] payload = frames.read(state);
        afterCommit(() -> {
            try {
                DispatchRouteStore.Deadline deadline = DispatchRouteStore.Deadline.after(properties.timeout());
                deliver(payload, accountId, routes.routes(accountId, deadline), deadline);
            } catch (RuntimeException e) {
                log.warn("已读提交后通知失败：accountId={} conversationId={}", accountId, state.conversationId(), e);
            }
        });
    }

    private void deliver(
            byte[] payload,
            long accountId,
            List<DispatchRouteStore.Route> found,
            DispatchRouteStore.Deadline deadline) {
        Map<String, List<Target>> targetsByNode = new LinkedHashMap<>();
        for (DispatchRouteStore.Route route : found) {
            deadline.check();
            targetsByNode
                    .computeIfAbsent(route.grpcTarget(), ignored -> new ArrayList<>())
                    .add(Target.newBuilder()
                            .setConnectionId(route.connectionId())
                            .build());
        }
        for (Map.Entry<String, List<Target>> entry : targetsByNode.entrySet()) {
            push(entry.getKey(), accountId, payload, entry.getValue());
        }
    }

    private void push(String target, long accountId, byte[] payload, List<Target> targets) {
        ManagedChannel channel = channel(target);
        try {
            DispatchGrpc.DispatchBlockingStub stub = DispatchGrpc.newBlockingStub(channel)
                    .withDeadlineAfter(properties.timeout().toMillis(), TimeUnit.MILLISECONDS);
            stub.push(pushRequest(accountId, payload, targets));
        } catch (RuntimeException e) {
            log.warn("Dispatch Push 失败：target={} accountId={}", target, accountId, e);
        }
    }

    private void pushBatches(String target, List<PushRequest> requests) {
        List<PushRequest> batch = new ArrayList<>();
        int bytes = 0;
        int targets = 0;
        for (PushRequest request : requests) {
            int requestBytes = request.getSerializedSize();
            int requestTargets = request.getTargetsCount();
            if (!batch.isEmpty()
                    && (batch.size() >= BATCH_REQUESTS
                            || bytes + requestBytes > BATCH_BYTES
                            || targets + requestTargets > BATCH_TARGETS)) {
                pushBatch(target, List.copyOf(batch));
                batch.clear();
                bytes = 0;
                targets = 0;
            }
            batch.add(request);
            bytes += requestBytes;
            targets += requestTargets;
        }
        if (!batch.isEmpty()) {
            pushBatch(target, List.copyOf(batch));
        }
    }

    private void pushBatch(String target, List<PushRequest> requests) {
        ManagedChannel channel = channel(target);
        try {
            PushBatchRequest request =
                    PushBatchRequest.newBuilder().addAllRequests(requests).build();
            DispatchGrpc.DispatchBlockingStub stub = DispatchGrpc.newBlockingStub(channel)
                    .withDeadlineAfter(properties.timeout().toMillis(), TimeUnit.MILLISECONDS);
            stub.pushBatch(request);
        } catch (RuntimeException e) {
            log.warn("Dispatch PushBatch 失败：target={} requests={}", target, requests.size(), e);
        }
    }

    private static PushRequest pushRequest(long accountId, byte[] payload, List<Target> targets) {
        return PushRequest.newBuilder()
                .setServerFrame(com.google.protobuf.ByteString.copyFrom(payload))
                .addAllTargets(targets)
                .setExpectedAccountId(Long.toString(accountId))
                .build();
    }

    private synchronized ManagedChannel channel(String target) {
        ManagedChannel existing = channels.get(target);
        if (existing != null) {
            return existing;
        }
        if (channels.size() >= properties.maxChannels()) {
            throw new IllegalStateException("Dispatch ManagedChannel 数量已达上限");
        }
        ManagedChannel created = ManagedChannelBuilder.forTarget(normalize(target))
                .usePlaintext()
                .build();
        channels.put(target, created);
        return created;
    }

    private static String normalize(String target) {
        return target.startsWith("http://") ? "dns:///" + target.substring("http://".length()) : target;
    }

    private void submit(Runnable task) {
        try {
            executor.execute(task);
        } catch (RejectedExecutionException e) {
            log.warn("Dispatch 通知队列已满或执行器已关闭，丢弃提交后通知", e);
        }
    }

    @PreDestroy
    void destroy() {
        executor.shutdownNow();
        channels.values().forEach(channel -> channel.shutdownNow());
        channels.clear();
    }

    private record PayloadKey(String ref, int unreadDelta, boolean includeReply) {}

    private static final class ThreadFactory implements java.util.concurrent.ThreadFactory {
        private final AtomicInteger sequence = new AtomicInteger();

        @Override
        public Thread newThread(Runnable task) {
            Thread thread = new Thread(task, "dispatch-notify-" + sequence.incrementAndGet());
            thread.setDaemon(true);
            return thread;
        }
    }
}
