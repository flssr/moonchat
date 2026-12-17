import path from "node:path";
import {
  getAccountPaths,
  readJsonSafe,
  writeJsonAtomic,
} from "@jadekaninchen/core";

export interface CostGuardConfig {
  /** Hard daily USD cap per account for background LLM calls (default $0.50). */
  dailyBudgetUsd: number;
  /** Hard daily background LLM call count cap (default 200). */
  dailyCallCap: number;
  /** Estimated USD per 1M input tokens (default $0.27 DeepSeek-chat scale). */
  inputUsdPerMillion: number;
  /** Estimated USD per 1M output tokens (default $1.10 DeepSeek-chat scale). */
  outputUsdPerMillion: number;
  /** Local UTC offset hours for daily rollover (default +8 Asia/Shanghai). */
  utcOffsetHours: number;
}

export const DEFAULT_COST_GUARD_CONFIG: CostGuardConfig = {
  dailyBudgetUsd: 0.5,
  dailyCallCap: 200,
  inputUsdPerMillion: 0.27,
  outputUsdPerMillion: 1.1,
  utcOffsetHours: 8,
};

export interface DailyCostRecord {
  date: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  spentUsd: number;
  byScope: Record<string, { calls: number; spentUsd: number }>;
}

export interface CostReservation {
  accountId: string;
  estimatedUsd: number;
  released: boolean;
}

function safeNonNegative(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function normalizeRecord(raw: unknown, today: string): DailyCostRecord {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      date: today,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      spentUsd: 0,
      byScope: {},
    };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.date !== today) {
    return {
      date: today,
      calls: 0,
      promptTokens: 0,
      completionTokens: 0,
      spentUsd: 0,
      byScope: {},
    };
  }
  const byScope: Record<string, { calls: number; spentUsd: number }> = {};
  if (
    obj.byScope &&
    typeof obj.byScope === "object" &&
    !Array.isArray(obj.byScope)
  ) {
    for (const [k, v] of Object.entries(
      obj.byScope as Record<string, unknown>,
    )) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const sv = v as Record<string, unknown>;
        byScope[k] = {
          calls: Math.floor(safeNonNegative(sv.calls)),
          spentUsd: Number(safeNonNegative(sv.spentUsd).toFixed(6)),
        };
      }
    }
  }
  return {
    date: today,
    calls: Math.floor(safeNonNegative(obj.calls)),
    promptTokens: Math.floor(safeNonNegative(obj.promptTokens)),
    completionTokens: Math.floor(safeNonNegative(obj.completionTokens)),
    spentUsd: Number(safeNonNegative(obj.spentUsd).toFixed(6)),
    byScope,
  };
}

/**
 * Per-account daily budget cap for background LLM operations (memory extraction & mood judge).
 * - Uses configured local timezone offset (default UTC+8) for daily rollover
 * - Validates & sanitizes persisted JSON shape to prevent NaN / corrupt state crashes
 * - Tracks in-flight reservations (`tryReserve` / `releaseReservation`) so concurrent async
 *   calls cannot race past `dailyCallCap` or `dailyBudgetUsd`
 */
export class CostGuard {
  private readonly homeDir: string;
  private readonly config: CostGuardConfig;
  private readonly now: () => number;
  private readonly inFlight = new Map<
    string,
    { calls: number; estimatedUsd: number }
  >();

  constructor(options: {
    homeDir: string;
    config?: Partial<CostGuardConfig>;
    now?: () => number;
  }) {
    this.homeDir = options.homeDir;
    this.config = { ...DEFAULT_COST_GUARD_CONFIG, ...(options.config ?? {}) };
    this.now = options.now ?? (() => Date.now());
  }

  private todayStr(): string {
    const localMs = this.now() + this.config.utcOffsetHours * 3_600_000;
    return new Date(localMs).toISOString().slice(0, 10);
  }

  private filePath(accountId: string): string {
    return path.join(
      getAccountPaths(this.homeDir, accountId).root,
      "cost-usage.json",
    );
  }

  getDailyUsage(accountId: string): DailyCostRecord {
    const today = this.todayStr();
    const loaded = readJsonSafe<unknown>(this.filePath(accountId), null);
    return normalizeRecord(loaded, today);
  }

  canSpend(
    accountId: string,
    estimatedUsd = 0.001,
  ): { allowed: boolean; reason?: string; usage: DailyCostRecord } {
    const usage = this.getDailyUsage(accountId);
    const pending = this.inFlight.get(accountId) ?? {
      calls: 0,
      estimatedUsd: 0,
    };
    if (usage.calls + pending.calls >= this.config.dailyCallCap) {
      return { allowed: false, reason: "daily_call_cap_reached", usage };
    }
    if (
      usage.spentUsd + pending.estimatedUsd + safeNonNegative(estimatedUsd) >
      this.config.dailyBudgetUsd
    ) {
      return { allowed: false, reason: "daily_budget_usd_reached", usage };
    }
    return { allowed: true, usage };
  }

  /**
   * Atomically reserves budget for an in-flight async LLM call to prevent concurrent overshoot.
   */
  tryReserve(accountId: string, estimatedUsd = 0.001): CostReservation | null {
    const check = this.canSpend(accountId, estimatedUsd);
    if (!check.allowed) return null;
    const est = safeNonNegative(estimatedUsd);
    const prev = this.inFlight.get(accountId) ?? { calls: 0, estimatedUsd: 0 };
    this.inFlight.set(accountId, {
      calls: prev.calls + 1,
      estimatedUsd: Number((prev.estimatedUsd + est).toFixed(6)),
    });
    return { accountId, estimatedUsd: est, released: false };
  }

  releaseReservation(reservation: CostReservation | null | undefined): void {
    if (!reservation || reservation.released) return;
    reservation.released = true;
    const prev = this.inFlight.get(reservation.accountId);
    if (!prev) return;
    const nextCalls = Math.max(0, prev.calls - 1);
    const nextUsd = Math.max(
      0,
      Number((prev.estimatedUsd - reservation.estimatedUsd).toFixed(6)),
    );
    if (nextCalls === 0) {
      this.inFlight.delete(reservation.accountId);
    } else {
      this.inFlight.set(reservation.accountId, {
        calls: nextCalls,
        estimatedUsd: nextUsd,
      });
    }
  }

  recordUsage(
    accountId: string,
    scope: string,
    tokens: {
      promptTokens?: number;
      completionTokens?: number;
      fallbackChars?: number;
    },
    reservation?: CostReservation | null,
  ): DailyCostRecord {
    this.releaseReservation(reservation);
    const usage = this.getDailyUsage(accountId);
    const promptTokens = Math.floor(
      tokens.promptTokens !== undefined
        ? safeNonNegative(tokens.promptTokens)
        : Math.ceil(safeNonNegative(tokens.fallbackChars ?? 1000) / 2.5),
    );
    const completionTokens = Math.floor(
      tokens.completionTokens !== undefined
        ? safeNonNegative(tokens.completionTokens)
        : 200,
    );
    const cost =
      (promptTokens / 1_000_000) * this.config.inputUsdPerMillion +
      (completionTokens / 1_000_000) * this.config.outputUsdPerMillion;

    usage.calls += 1;
    usage.promptTokens += promptTokens;
    usage.completionTokens += completionTokens;
    usage.spentUsd = Number((usage.spentUsd + cost).toFixed(6));

    const prevScope = usage.byScope[scope] ?? { calls: 0, spentUsd: 0 };
    usage.byScope[scope] = {
      calls: prevScope.calls + 1,
      spentUsd: Number((prevScope.spentUsd + cost).toFixed(6)),
    };

    writeJsonAtomic(this.filePath(accountId), usage);
    return usage;
  }

  getSummary(accountId: string) {
    const usage = this.getDailyUsage(accountId);
    return {
      ...usage,
      dailyBudgetUsd: this.config.dailyBudgetUsd,
      dailyCallCap: this.config.dailyCallCap,
      remainingUsd: Math.max(
        0,
        Number((this.config.dailyBudgetUsd - usage.spentUsd).toFixed(6)),
      ),
      exhausted: !this.canSpend(accountId, 0).allowed,
    };
  }
}
