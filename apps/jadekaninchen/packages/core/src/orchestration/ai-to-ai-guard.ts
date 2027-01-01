import type { GroupPolicyConfig } from "../types.js";

export interface AiToAiPolicyConfig {
  /** Allow replies to sibling managed accounts on the same daemon (default true). */
  enabled: boolean;
  /** Max consecutive auto-replies to a sibling AI in one conversation before entering cooldown (default 8). */
  maxConsecutiveTurns: number;
  /** Cooldown duration after hitting maxConsecutiveTurns (default 600_000 = 10 min). */
  cooldownMs: number;
  /** Hard daily cap per conversation with sibling AIs to prevent unattended burn (default 60 turns/day). */
  maxTurnsPerDay: number;
  /** Minimum debounce delay for sibling-AI inbound messages to prevent rapid ping-pong (default 5_000 ms). */
  minReplyDelayMs: number;
  /** Extra wait per sibling AI that a person named first, so they answer in turn (default 8_000 ms). */
  mentionStaggerMs: number;
}

export const DEFAULT_AI_TO_AI_POLICY: AiToAiPolicyConfig = {
  enabled: true,
  maxConsecutiveTurns: 8,
  cooldownMs: 600_000,
  maxTurnsPerDay: 60,
  minReplyDelayMs: 5_000,
  mentionStaggerMs: 8_000,
};

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

/** Limits the owner set for this account; broken values fall back to the defaults. */
export function aiToAiPolicyFromGroupPolicy(
  policy: GroupPolicyConfig,
): Partial<AiToAiPolicyConfig> {
  const d = DEFAULT_AI_TO_AI_POLICY;
  return {
    enabled: policy.aiChatEnabled !== false,
    maxConsecutiveTurns: positive(policy.aiChatMaxTurns, d.maxConsecutiveTurns),
    cooldownMs: positive(policy.aiChatCooldownMs, d.cooldownMs),
    maxTurnsPerDay: positive(policy.aiChatMaxPerDay, d.maxTurnsPerDay),
  };
}

export type AiToAiBlockReason =
  "disabled" | "max_consecutive_turns" | "cooldown" | "daily_cap";

export interface AiToAiGuardDecision {
  allow: boolean;
  reason?: AiToAiBlockReason;
  /** Timestamp when a paused conversation may resume; undefined when allowed. */
  retryAt?: number;
  consecutiveTurns: number;
  turnsToday: number;
}

interface ConversationGuardState {
  consecutiveTurns: number;
  cooldownUntil: number;
  dayKey: string;
  turnsToday: number;
}

function localDayKey(nowMs: number): string {
  const d = new Date(nowMs);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

function nextLocalMidnight(nowMs: number): number {
  const d = new Date(nowMs);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

/**
 * Pure-state AI-to-AI reply budget guard for DMs and rooms shared by sibling
 * managed accounts. Backoff lives in timestamps only so no timers can leak.
 */
export class AiToAiGuard {
  readonly policy: AiToAiPolicyConfig;
  private readonly states = new Map<string, ConversationGuardState>();

  constructor(policy: Partial<AiToAiPolicyConfig> = {}) {
    this.policy = { ...DEFAULT_AI_TO_AI_POLICY, ...policy };
  }

  isEnabled(): boolean {
    return this.policy.enabled;
  }

  /** Hot-applies owner settings while preserving per-conversation counts and cooldown state. */
  updatePolicy(policy: Partial<AiToAiPolicyConfig>): void {
    if (policy.enabled !== undefined) this.policy.enabled = policy.enabled;
    if (policy.maxConsecutiveTurns !== undefined) {
      this.policy.maxConsecutiveTurns = policy.maxConsecutiveTurns;
    }
    if (policy.cooldownMs !== undefined) {
      this.policy.cooldownMs = policy.cooldownMs;
    }
    if (policy.maxTurnsPerDay !== undefined) {
      this.policy.maxTurnsPerDay = policy.maxTurnsPerDay;
    }
    if (policy.minReplyDelayMs !== undefined) {
      this.policy.minReplyDelayMs = policy.minReplyDelayMs;
    }
    if (policy.mentionStaggerMs !== undefined) {
      this.policy.mentionStaggerMs = policy.mentionStaggerMs;
    }
  }

  private stateFor(convKey: string, nowMs: number): ConversationGuardState {
    const today = localDayKey(nowMs);
    let state = this.states.get(convKey);
    if (!state) {
      state = {
        consecutiveTurns: 0,
        cooldownUntil: 0,
        dayKey: today,
        turnsToday: 0,
      };
      this.states.set(convKey, state);
    }
    if (state.dayKey !== today) {
      state.dayKey = today;
      state.turnsToday = 0;
    }
    return state;
  }

  evaluate(convKey: string, nowMs: number): AiToAiGuardDecision {
    const state = this.stateFor(convKey, nowMs);
    if (!this.policy.enabled) {
      return {
        allow: false,
        reason: "disabled",
        consecutiveTurns: state.consecutiveTurns,
        turnsToday: state.turnsToday,
      };
    }

    if (state.cooldownUntil > 0) {
      if (nowMs < state.cooldownUntil) {
        return {
          allow: false,
          reason: "cooldown",
          retryAt: state.cooldownUntil,
          consecutiveTurns: state.consecutiveTurns,
          turnsToday: state.turnsToday,
        };
      }
      state.cooldownUntil = 0;
      state.consecutiveTurns = 0;
    }

    if (state.turnsToday >= this.policy.maxTurnsPerDay) {
      return {
        allow: false,
        reason: "daily_cap",
        retryAt: nextLocalMidnight(nowMs),
        consecutiveTurns: state.consecutiveTurns,
        turnsToday: state.turnsToday,
      };
    }

    if (state.consecutiveTurns >= this.policy.maxConsecutiveTurns) {
      state.cooldownUntil = nowMs + this.policy.cooldownMs;
      return {
        allow: false,
        reason: "max_consecutive_turns",
        retryAt: state.cooldownUntil,
        consecutiveTurns: state.consecutiveTurns,
        turnsToday: state.turnsToday,
      };
    }

    return {
      allow: true,
      consecutiveTurns: state.consecutiveTurns,
      turnsToday: state.turnsToday,
    };
  }

  /** Replies to sibling AIs still allowed in this conversation right now. */
  remainingTurns(convKey: string, nowMs: number): number {
    const state = this.stateFor(convKey, nowMs);
    if (!this.policy.enabled || nowMs < state.cooldownUntil) return 0;
    const used = state.cooldownUntil > 0 ? 0 : state.consecutiveTurns;
    return Math.max(
      0,
      Math.min(
        this.policy.maxConsecutiveTurns - used,
        this.policy.maxTurnsPerDay - state.turnsToday,
      ),
    );
  }

  recordReply(convKey: string, nowMs: number): void {
    const state = this.stateFor(convKey, nowMs);
    state.turnsToday += 1;
    state.consecutiveTurns += 1;
  }

  resetConversation(convKey: string): void {
    const state = this.states.get(convKey);
    if (!state) return;
    state.consecutiveTurns = 0;
    state.cooldownUntil = 0;
  }

  getConversationState(
    convKey: string,
    nowMs: number,
  ): {
    consecutiveTurns: number;
    cooldownUntil: number;
    turnsToday: number;
  } {
    const state = this.stateFor(convKey, nowMs);
    return {
      consecutiveTurns: state.consecutiveTurns,
      cooldownUntil: state.cooldownUntil,
      turnsToday: state.turnsToday,
    };
  }
}
