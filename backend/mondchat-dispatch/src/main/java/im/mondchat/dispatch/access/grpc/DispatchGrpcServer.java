package im.mondchat.dispatch.access.grpc;

import io.grpc.BindableService;
import io.grpc.Server;
import io.grpc.netty.shaded.io.grpc.netty.NettyServerBuilder;
import java.time.Duration;
import java.util.concurrent.TimeUnit;

public final class DispatchGrpcServer {
    private final int port;
    private final BindableService service;
    private final Duration shutdownTimeout;
    private volatile Server server;

    public DispatchGrpcServer(int port, BindableService service, Duration shutdownTimeout) {
        this.port = port;
        this.service = service;
        this.shutdownTimeout = shutdownTimeout;
    }

    public void start() {
        try {
            server = NettyServerBuilder.forPort(port)
                    .addService(service)
                    .build()
                    .start();
        } catch (java.io.IOException e) {
            throw new IllegalStateException("gRPC server failed to start", e);
        }
    }

    public void stop() {
        Server current = server;
        server = null;
        if (current == null) {
            return;
        }
        current.shutdown();
        try {
            if (!current.awaitTermination(shutdownTimeout.toMillis(), TimeUnit.MILLISECONDS)) {
                current.shutdownNow();
                current.awaitTermination(shutdownTimeout.toMillis(), TimeUnit.MILLISECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            current.shutdownNow();
        }
    }
}
