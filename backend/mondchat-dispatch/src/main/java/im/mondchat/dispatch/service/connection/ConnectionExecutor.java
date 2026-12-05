package im.mondchat.dispatch.service.connection;

public interface ConnectionExecutor {
    boolean isShuttingDown();

    void execute(Runnable task);

    ScheduledTask schedule(Runnable task, long delayNanos);

    interface ScheduledTask {
        void cancel();
    }
}
