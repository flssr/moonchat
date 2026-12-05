package im.mondchat.dispatch.access.ws;

import im.mondchat.dispatch.service.connection.ConnectionExecutor;
import io.netty.channel.EventLoop;
import io.netty.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

final class NettyConnectionExecutor implements ConnectionExecutor {
    private final EventLoop eventLoop;

    NettyConnectionExecutor(EventLoop eventLoop) {
        this.eventLoop = eventLoop;
    }

    @Override
    public boolean isShuttingDown() {
        return eventLoop.isShuttingDown();
    }

    @Override
    public void execute(Runnable task) {
        eventLoop.execute(task);
    }

    @Override
    public ScheduledTask schedule(Runnable task, long delayNanos) {
        ScheduledFuture<?> scheduled = eventLoop.schedule(task, delayNanos, TimeUnit.NANOSECONDS);
        return () -> scheduled.cancel(false);
    }
}
