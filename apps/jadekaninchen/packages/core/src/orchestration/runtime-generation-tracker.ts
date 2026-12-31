import type { ConversationRuntime } from "../types.js";

export interface RuntimeSwapSummary {
  previousRuntime: ConversationRuntime;
  inFlightOnPrevious: number;
  deferredShutdown: boolean;
}

interface RetiredRuntimeEntry {
  onError?: (err: unknown) => void;
  shutdownPromise: Promise<void> | null;
}

/**
 * Tracks a coordinator's active ConversationRuntime across hot-swaps using a
 * monotonic generation counter so in-flight turns finish on their captured
 * runtime without polluting the next runtime's session state, and replaced
 * runtimes shut down once drained (or immediately on stop).
 */
export class RuntimeGenerationTracker {
  private currentRuntime: ConversationRuntime;
  private currentGeneration = 0;
  private readonly activeTurns = new Map<ConversationRuntime, number>();
  private readonly retired = new Map<
    ConversationRuntime,
    RetiredRuntimeEntry
  >();

  constructor(initialRuntime: ConversationRuntime) {
    this.currentRuntime = initialRuntime;
  }

  get current(): ConversationRuntime {
    return this.currentRuntime;
  }

  get generation(): number {
    return this.currentGeneration;
  }

  swap(
    nextRuntime: ConversationRuntime,
    onPreviousShutdownError?: (err: unknown) => void,
  ): RuntimeSwapSummary {
    const previousRuntime = this.currentRuntime;
    this.currentGeneration += 1;
    this.currentRuntime = nextRuntime;

    const inFlightOnPrevious = this.activeTurns.get(previousRuntime) ?? 0;
    const deferredShutdown = inFlightOnPrevious > 0;
    if (deferredShutdown) {
      this.retired.set(previousRuntime, {
        onError: onPreviousShutdownError,
        shutdownPromise: null,
      });
    }
    return { previousRuntime, inFlightOnPrevious, deferredShutdown };
  }

  async runTurn<T>(
    execute: (runtime: ConversationRuntime) => Promise<T>,
  ): Promise<{ value: T; generation: number }> {
    const runtime = this.currentRuntime;
    const generation = this.currentGeneration;
    this.activeTurns.set(runtime, (this.activeTurns.get(runtime) ?? 0) + 1);
    try {
      const value = await execute(runtime);
      return { value, generation };
    } finally {
      const remaining = (this.activeTurns.get(runtime) ?? 1) - 1;
      if (remaining <= 0) {
        this.activeTurns.delete(runtime);
        const retiredEntry = this.retired.get(runtime);
        if (retiredEntry) {
          void this.triggerShutdown(runtime, retiredEntry);
        }
      } else {
        this.activeTurns.set(runtime, remaining);
      }
    }
  }

  async shutdownRetired(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const [runtime, entry] of [...this.retired.entries()]) {
      pending.push(this.triggerShutdown(runtime, entry));
    }
    await Promise.all(pending);
  }

  private triggerShutdown(
    runtime: ConversationRuntime,
    entry: RetiredRuntimeEntry,
  ): Promise<void> {
    if (!entry.shutdownPromise) {
      entry.shutdownPromise = runtime
        .shutdown()
        .catch((err) => {
          entry.onError?.(err);
        })
        .finally(() => {
          this.retired.delete(runtime);
        });
    }
    return entry.shutdownPromise;
  }
}
