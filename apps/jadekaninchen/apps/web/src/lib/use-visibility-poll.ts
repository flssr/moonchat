import { useEffect, useRef } from "react";

export interface VisibilityPollOptions {
  /** When false the interval is not started (e.g. locked panel or no account). */
  enabled?: boolean;
  /** Guards the focus + visibilitychange double fire against a just-finished run. */
  minGapMs?: number;
}

/**
 * Interval polling that stops while the window is hidden or blurred and fires
 * one immediate refresh when it comes back. The caller keeps its own initial
 * fetch so mounting does not duplicate requests.
 */
export function useVisibilityPoll(
  task: () => void | Promise<void>,
  intervalMs: number,
  { enabled = true, minGapMs = 500 }: VisibilityPollOptions = {},
): void {
  const taskRef = useRef(task);
  taskRef.current = task;
  const lastRunRef = useRef(0);

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return;
    if (typeof window === "undefined") return;

    let timer: number | undefined;
    let stopped = false;

    const run = () => {
      if (stopped) return;
      const now = Date.now();
      if (now - lastRunRef.current < minGapMs) return;
      lastRunRef.current = now;
      void taskRef.current();
    };

    const start = () => {
      if (stopped || timer !== undefined) return;
      timer = window.setInterval(run, intervalMs);
    };

    const stop = () => {
      if (timer === undefined) return;
      window.clearInterval(timer);
      timer = undefined;
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else {
        run();
        start();
      }
    };

    const onFocus = () => {
      if (document.hidden) return;
      run();
      start();
    };

    const onBlur = () => stop();

    start();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);

    return () => {
      stopped = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [enabled, intervalMs, minGapMs]);
}
