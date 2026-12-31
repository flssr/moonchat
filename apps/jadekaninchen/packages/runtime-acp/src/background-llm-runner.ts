import type {
  BackgroundLlmPort,
  HarnessProfileConfig,
  LogEntry,
} from "@jadekaninchen/core";
import type {
  BackgroundCompletionParams,
  BackgroundCompletionResult,
} from "./harness-adapter.js";
import { defaultHarnessRegistry, type HarnessRegistry } from "./registry.js";

export interface BackgroundLlmCoordinatorOptions {
  maxConcurrency?: number;
  perAccountConcurrency?: number;
  registry?: HarnessRegistry;
}

interface QueuedCompletion {
  accountId: string;
  priority: "manual" | "auto";
  params: BackgroundCompletionParams & {
    accountId: string;
    priority?: "manual" | "auto";
  };
  resolve: (result: BackgroundCompletionResult) => void;
  reject: (error: Error) => void;
}

/**
 * Bounded background completion scheduler: global concurrency slots, one per-account
 * slot by default, manual priority over automatic work, and abort-on-shutdown.
 */
export class BackgroundLlmCoordinator {
  readonly registry: HarnessRegistry;
  private readonly maxConcurrency: number;
  private readonly perAccountConcurrency: number;
  private readonly queue: QueuedCompletion[] = [];
  private readonly activeByAccount = new Map<string, number>();
  private active = 0;
  private shuttingDown = false;
  private readonly shutdownAbort = new AbortController();
  private shutdownPromise: Promise<void> | null = null;
  private readonly idleWaiters: Array<() => void> = [];

  constructor(options: BackgroundLlmCoordinatorOptions = {}) {
    this.registry = options.registry ?? defaultHarnessRegistry;
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? 2);
    this.perAccountConcurrency = Math.max(
      1,
      options.perAccountConcurrency ?? 1,
    );
  }

  run(
    params: BackgroundCompletionParams & {
      accountId: string;
      priority?: "manual" | "auto";
    },
  ): Promise<BackgroundCompletionResult> {
    if (this.shuttingDown) {
      return Promise.reject(new Error("Background LLM coordinator shut down"));
    }
    return new Promise<BackgroundCompletionResult>((resolve, reject) => {
      this.queue.push({
        accountId: params.accountId,
        priority: params.priority ?? "auto",
        params,
        resolve,
        reject,
      });
      this.drain();
    });
  }

  private pickNextIndex(): number {
    let bestIndex = -1;
    let bestPriority = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.queue.length; i += 1) {
      const job = this.queue[i];
      const inFlightForAccount = this.activeByAccount.get(job.accountId) ?? 0;
      if (inFlightForAccount >= this.perAccountConcurrency) continue;
      const rank = job.priority === "manual" ? 0 : 1;
      if (rank < bestPriority) {
        bestIndex = i;
        bestPriority = rank;
        if (rank === 0) break;
      }
    }
    return bestIndex;
  }

  private drain(): void {
    if (this.shuttingDown) return;
    while (this.active < this.maxConcurrency) {
      const index = this.pickNextIndex();
      if (index < 0) break;
      const [job] = this.queue.splice(index, 1);
      this.active += 1;
      this.activeByAccount.set(
        job.accountId,
        (this.activeByAccount.get(job.accountId) ?? 0) + 1,
      );
      const {
        priority: _priority,
        accountId: _accountId,
        ...completion
      } = job.params;
      Promise.resolve()
        .then(() =>
          this.registry.runBackgroundCompletion({
            ...(completion as BackgroundCompletionParams),
            signal: this.shutdownAbort.signal,
          }),
        )
        .then(
          (result) => job.resolve(result),
          (err) =>
            job.reject(err instanceof Error ? err : new Error(String(err))),
        )
        .finally(() => {
          this.active -= 1;
          const nextCount = (this.activeByAccount.get(job.accountId) ?? 1) - 1;
          if (nextCount <= 0) {
            this.activeByAccount.delete(job.accountId);
          } else {
            this.activeByAccount.set(job.accountId, nextCount);
          }
          this.drain();
          this.notifyIdle();
        });
    }
  }

  private notifyIdle(): void {
    if (this.active > 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    this.shutdownAbort.abort();
    const queued = this.queue.splice(0);
    for (const job of queued) {
      job.reject(new Error("Background LLM coordinator shut down"));
    }
    this.shutdownPromise =
      this.active === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            this.idleWaiters.push(resolve);
          });
    return this.shutdownPromise;
  }
}

let sharedCoordinator: BackgroundLlmCoordinator | null = null;

function getSharedCoordinator(): BackgroundLlmCoordinator {
  if (!sharedCoordinator) {
    sharedCoordinator = new BackgroundLlmCoordinator();
  }
  return sharedCoordinator;
}

export interface CreateAccountBackgroundLlmOptions {
  coordinator?: BackgroundLlmCoordinator;
  priority?: "manual" | "auto";
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

/**
 * Builds a BackgroundLlmPort whose profile is resolved on every call so hot-switching
 * a harness engine takes effect on the next background summary immediately.
 */
export function createAccountBackgroundLlm(
  accountId: string,
  resolveProfile: (accountId: string) => HarnessProfileConfig | null,
  options: CreateAccountBackgroundLlmOptions = {},
): BackgroundLlmPort {
  return {
    async complete(input) {
      const coordinator = options.coordinator ?? getSharedCoordinator();
      const profile = resolveProfile(accountId);
      if (!profile) {
        throw new Error(
          `No harness profile configured for account ${accountId}`,
        );
      }
      return coordinator.run({
        accountId,
        profile,
        messages: input.messages,
        maxTokens: input.maxTokens,
        temperature: input.temperature,
        jsonMode: input.jsonMode,
        priority: input.priority ?? options.priority ?? "auto",
        onLog: options.onLog,
      });
    },
  };
}
