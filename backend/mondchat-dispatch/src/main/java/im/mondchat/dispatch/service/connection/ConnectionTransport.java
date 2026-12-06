package im.mondchat.dispatch.service.connection;

import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

public interface ConnectionTransport {
    void onWritabilityChanged(Consumer<Boolean> listener);

    CompletableFuture<Boolean> sendReady(String connectionId, int heartbeatIntervalMs);

    CompletableFuture<Boolean> sendHeartbeatAck();

    CompletableFuture<Boolean> sendServerFrame(byte[] serverFrame);

    boolean isWritable();

    long pendingWriteBytes();

    void close();
}
