/**
 * Resolves after `ms`. By default the timer does not keep the process alive; pass `keepAlive`
 * when nothing else does yet, such as during startup.
 */
export function sleep(ms: number, keepAlive = false): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (!keepAlive) timer.unref();
  });
}

/**
 * Schedules a cancellable unref'd timeout and returns a disposer.
 * Centralizes timeout ownership so runtime transports avoid scattered raw timers.
 */
export function scheduleUnrefTimeout(
  ms: number,
  onExpire: () => void,
): () => void {
  const timer = setTimeout(onExpire, ms);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
}
