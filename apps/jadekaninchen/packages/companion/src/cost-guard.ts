import path from 'node:path';
import { getAccountPaths, readJsonSafe, writeJsonAtomic } from '@jadekaninchen/core';

export interface CostGuardConfig {
  /** Hard daily USD cap per account for background LLM calls (default $0.50). */
  dailyBudgetUsd: number;
  /** Hard daily background LLM call count cap (default 200). */
  dailyCallCap: number;
  /** Estimated USD per 1M input tokens (default $0.27 DeepSeek-chat scale). */
  inputUsdPerMillion: number;
  /** Estimated USD per 1M output tokens (default $1.10 DeepSeek-chat scale). */
  outputUsdPerMillion: number;
}

export const DEFAULT_COST_GUARD_CONFIG: CostGuardConfig = {
  dailyBudgetUsd: 0.5,
  dailyCallCap: 200,
  inputUsdPerMillion: 0.27,
  outputUsdPerMillion: 1.1,
};

export interface DailyCostRecord {
  date: string;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  spentUsd: number;
  byScope: Record<string, { calls: number; spentUsd: number }>;
}

/**
 * Per-account daily budget cap for background LLM operations (memory extraction & mood judge).
 * When cap is reached, background tasks gracefully degrade to zero-cost local heuristics
 * while foreground chat continues uninterrupted.
 */
export class CostGuard {
  private readonly homeDir: string;
  private readonly config: CostGuardConfig;
  private readonly now: () => number;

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
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  private filePath(accountId: string): string {
    return path.join(getAccountPaths(this.homeDir, accountId).root, 'cost-usage.json');
  }

  getDailyUsage(accountId: string): DailyCostRecord {
    const today = this.todayStr();
    const loaded = readJsonSafe<DailyCostRecord | null>(this.filePath(accountId), null);
    if (!loaded || loaded.date !== today) {
      return {
        date: today,
        calls: 0,
        promptTokens: 0,
        completionTokens: 0,
        spentUsd: 0,
        byScope: {},
      };
    }
    return loaded;
  }

  canSpend(accountId: string, estimatedUsd = 0.001): { allowed: boolean; reason?: string; usage: DailyCostRecord } {
    const usage = this.getDailyUsage(accountId);
    if (usage.calls >= this.config.dailyCallCap) {
      return { allowed: false, reason: 'daily_call_cap_reached', usage };
    }
    if (usage.spentUsd + estimatedUsd > this.config.dailyBudgetUsd) {
      return { allowed: false, reason: 'daily_budget_usd_reached', usage };
    }
    return { allowed: true, usage };
  }

  recordUsage(
    accountId: string,
    scope: string,
    tokens: { promptTokens?: number; completionTokens?: number; fallbackChars?: number },
  ): DailyCostRecord {
    const usage = this.getDailyUsage(accountId);
    const promptTokens =
      tokens.promptTokens ?? Math.ceil((tokens.fallbackChars ?? 1000) / 2.5);
    const completionTokens = tokens.completionTokens ?? 200;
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
      remainingUsd: Math.max(0, Number((this.config.dailyBudgetUsd - usage.spentUsd).toFixed(6))),
      exhausted: !this.canSpend(accountId, 0).allowed,
    };
  }
}
