import type { ConversationKey, OutboundPriority } from "../types.js";

export interface RateLimiterOptions {
  /** Conservative account cap (default 45/min under MondChat's 60/min). */
  accountPerMinute?: number;
  /** Conservative per-conversation cap (default 14/min under MondChat's 20/min). */
  conversationPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

/**
 * Dual-tier token bucket (account 45/min, conversation 14/min) with priority support (P0/P1/P2)
 * and 429 low-priority freeze for coordination with MondChat's 60/20 limits.
 */
export class OutboundRateLimiter {
  private readonly accountCap: number;
  private readonly convCap: number;
  private readonly accountRatePerMs: number;
  private readonly convRatePerMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly accountBuckets = new Map<string, BucketState>();
  private readonly convBuckets = new Map<string, BucketState>();
  private readonly lowPriorityFrozenUntil = new Map<string, number>();

  constructor(options: RateLimiterOptions = {}) {
    this.accountCap = options.accountPerMinute ?? 45;
    this.convCap = options.conversationPerMinute ?? 14;
    this.accountRatePerMs = this.accountCap / 60_000;
    this.convRatePerMs = this.convCap / 60_000;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
  }

  private getBucket(
    map: Map<string, BucketState>,
    key: string,
    cap: number,
    ratePerMs: number,
  ): BucketState {
    const currentMs = this.now();
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { tokens: cap, lastRefillMs: currentMs };
      map.set(key, bucket);
      return bucket;
    }
    const elapsed = Math.max(0, currentMs - bucket.lastRefillMs);
    if (elapsed > 0) {
      bucket.tokens = Math.min(cap, bucket.tokens + elapsed * ratePerMs);
      bucket.lastRefillMs = currentMs;
    }
    return bucket;
  }

  /**
   * Freezes P2 proactive traffic for an account after receiving a 429 response (default 5 min).
   */
  freezeLowPriority(accountId: string, durationMs = 5 * 60 * 1000): void {
    const until = this.now() + durationMs;
    const prev = this.lowPriorityFrozenUntil.get(accountId) ?? 0;
    if (until > prev) {
      this.lowPriorityFrozenUntil.set(accountId, until);
    }
  }

  /**
   * Non-blocking check & consume. Returns `{ allowed: true, waitMs: 0 }` if consumed,
   * or `{ allowed: false, waitMs, reason }` if throttled.
   */
  tryConsume(
    accountId: string,
    convKey: ConversationKey,
    priority: OutboundPriority = "P0",
  ): { allowed: boolean; waitMs: number; reason?: string } {
    const currentMs = this.now();

    if (priority === "P2") {
      const frozenUntil = this.lowPriorityFrozenUntil.get(accountId) ?? 0;
      if (currentMs < frozenUntil) {
        return {
          allowed: false,
          waitMs: frozenUntil - currentMs,
          reason: "low_priority_frozen_after_429",
        };
      }
    }

    const acc = this.getBucket(
      this.accountBuckets,
      accountId,
      this.accountCap,
      this.accountRatePerMs,
    );
    const convBucketKey = `${accountId}::${convKey}`;
    const conv = this.getBucket(
      this.convBuckets,
      convBucketKey,
      this.convCap,
      this.convRatePerMs,
    );

    // Phase 1 fairness rule: defer P2 if account headroom < 30% or conversation used >= 8/min.
    if (priority === "P2") {
      if (
        acc.tokens < this.accountCap * 0.3 ||
        conv.tokens <= this.convCap - 8
      ) {
        return {
          allowed: false,
          waitMs: 10_000,
          reason: "p2_headroom_guard",
        };
      }
    }

    if (acc.tokens >= 1 && conv.tokens >= 1) {
      acc.tokens -= 1;
      conv.tokens -= 1;
      return { allowed: true, waitMs: 0 };
    }

    const accWait =
      acc.tokens < 1 ? Math.ceil((1 - acc.tokens) / this.accountRatePerMs) : 0;
    const convWait =
      conv.tokens < 1 ? Math.ceil((1 - conv.tokens) / this.convRatePerMs) : 0;
    return {
      allowed: false,
      waitMs: Math.max(accWait, convWait, 50),
      reason:
        accWait >= convWait ? "account_rate_limit" : "conversation_rate_limit",
    };
  }

  /**
   * Waits until a token is available (for P0/P1) or throws/returns false if P2 is deferred.
   */
  async acquire(
    accountId: string,
    convKey: ConversationKey,
    priority: OutboundPriority = "P0",
    maxWaitMs = 30_000,
  ): Promise<boolean> {
    const started = this.now();
    for (;;) {
      const res = this.tryConsume(accountId, convKey, priority);
      if (res.allowed) return true;
      if (priority === "P2") return false;
      const elapsed = this.now() - started;
      if (elapsed + res.waitMs > maxWaitMs) {
        return false;
      }
      await this.sleep(res.waitMs);
    }
  }

  getRemaining(
    accountId: string,
    convKey: ConversationKey,
  ): { account: number; conversation: number } {
    const acc = this.getBucket(
      this.accountBuckets,
      accountId,
      this.accountCap,
      this.accountRatePerMs,
    );
    const conv = this.getBucket(
      this.convBuckets,
      `${accountId}::${convKey}`,
      this.convCap,
      this.convRatePerMs,
    );
    return {
      account: Math.floor(acc.tokens),
      conversation: Math.floor(conv.tokens),
    };
  }
}
