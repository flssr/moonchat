package im.mondchat.biz.service.dispatch;

import im.mondchat.biz.config.DispatchProperties;
import im.mondchat.biz.dto.message.MessageResponses;
import im.mondchat.common.dispatch.DispatchGrpc;
import im.mondchat.common.dispatch.PushRequest;
import im.mondchat.common.dispatch.Target;
import io.grpc.ManagedChannel;
import io.grpc.ManagedChannelBuilder;
import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 提交后通知：有界队列、独立线程、按 target/account/payload 分组；失败只记日志。 */
@Slf4j
@Component
public class DispatchPublisher {

    private final DispatchProperties properties;
    private final DispatchRouteStore routes;
    private final DispatchFrames frames;
    private final ThreadPoolExecutor executor;
    private final Map<String, ManagedChannel> channels = new LinkedHashMap<>();

    public DispatchPublisher(DispatchProperties properties, DispatchRouteStore routes, DispatchFrames frames) {
        this.properties = properties;
        this.routes = routes;
        this.frames = frames;
        this.executor = new ThreadPoolExecutor(properties.poolSize(), properties.poolSize(), 0L,
                TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(properties.queueCapacity()),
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

    public void message(MessageResponses.Message message, String conversationType, long conversationRef,
            List<Long> recipients) {
        List<Long> snapshot = List.copyOf(recipients);
        long senderId = Long.parseLong(message.senderId());
        afterCommit(() -> {
            for (long accountId : snapshot) {
                try {
                    String ref = "dm".equals(conversationType)
                            ? Long.toString(accountId == senderId ? conversationRef : senderId)
                            : Long.toString(conversationRef);
                    byte[] payload = frames.message(message.withConversation(conversationType, ref),
                            accountId == senderId ? 0 : 1);
                    deliver(payload, accountId);
                } catch (RuntimeException e) {
                    log.warn("消息提交后通知失败：accountId={} messageId={}", accountId, message.messageId(), e);
                }
            }
        });
    }

    public void read(MessageResponses.ConversationState state, long accountId) {
        byte[] payload = frames.read(state);
        afterCommit(() -> {
            try {
                deliver(payload, accountId);
            } catch (RuntimeException e) {
                log.warn("已读提交后通知失败：accountId={} conversationId={}", accountId,
                        state.conversationId(), e);
            }
        });
    }

    private void deliver(byte[] payload, long accountId) {
        DispatchRouteStore.Deadline deadline = DispatchRouteStore.Deadline.after(properties.timeout());
        List<DispatchRouteStore.Route> found = routes.routes(accountId, deadline);
        Map<GroupKey, Group> groups = new LinkedHashMap<>();
        for (DispatchRouteStore.Route route : found) {
            deadline.check();
            String payloadKey = Base64.getEncoder().encodeToString(payload);
            GroupKey key = new GroupKey(route.grpcTarget(), accountId, payloadKey);
            groups.computeIfAbsent(key, ignored -> new Group(key, payload)).targets
                    .add(Target.newBuilder().setConnectionId(route.connectionId())
                            .setExpectedAccountId(Long.toString(accountId)).build());
        }
        for (Group group : groups.values()) {
            push(group.key().target(), accountId, group.payload(), group.targets());
        }
    }

    private void push(String target, long accountId, byte[] payload, List<Target> targets) {
        ManagedChannel channel = channel(target);
        try {
            PushRequest request = PushRequest.newBuilder()
                    .setServerFrame(com.google.protobuf.ByteString.copyFrom(payload))
                    .addAllTargets(targets)
                    .build();
            DispatchGrpc.DispatchBlockingStub stub = DispatchGrpc.newBlockingStub(channel)
                    .withDeadlineAfter(properties.timeout().toMillis(), TimeUnit.MILLISECONDS);
            stub.push(request);
        } catch (RuntimeException e) {
            log.warn("Dispatch Push 失败：target={} accountId={}", target, accountId, e);
        }
    }

    private synchronized ManagedChannel channel(String target) {
        ManagedChannel existing = channels.get(target);
        if (existing != null) {
            return existing;
        }
        if (channels.size() >= properties.maxChannels()) {
            throw new IllegalStateException("Dispatch ManagedChannel 数量已达上限");
        }
        ManagedChannel created = ManagedChannelBuilder.forTarget(normalize(target)).usePlaintext().build();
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

    private record GroupKey(String target, long accountId, String payload) {
    }

    private static final class Group {
        private final GroupKey key;
        private final byte[] payload;
        private final List<Target> targets = new ArrayList<>();

        private Group(GroupKey key, byte[] payload) {
            this.key = key;
            this.payload = payload;
        }

        private GroupKey key() {
            return key;
        }

        private byte[] payload() {
            return payload;
        }

        private List<Target> targets() {
            return targets;
        }
    }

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
