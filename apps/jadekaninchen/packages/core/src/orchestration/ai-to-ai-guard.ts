export interface AiToAiPolicyConfig {
  /** Allow replies to sibling managed accounts on the same daemon (default true). */
  enabled: boolean;
  /** Max consecutive auto-replies to a sibling AI in a DM before entering cooldown (default 8). */
  dmMaxConsecutiveTurns: number;
  /** Cooldown duration after hitting dmMaxConsecutiveTurns (default 600_000 = 10 min). */
  dmCooldownMs: number;
  /** Hard daily cap per DM conversation with a sibling AI to prevent unattended burn (default 60 turns/day). */
  dmMaxTurnsPerDay: number;
  /** Minimum debounce delay for sibling-AI inbound messages to prevent rapid ping-pong (default 5_000 ms). */
  minReplyDelayMs: number;
}

export const DEFAULT_AI_TO_AI_POLICY: AiToAiPolicyConfig = {
  enabled: true,
  dmMaxConsecutiveTurns: 8,
  dmCooldownMs: 600_000,
  dmMaxTurnsPerDay: 60,
  minReplyDelayMs: 5_000,
};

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
 * Pure-state AI-to-AI reply budget guard for DM conversations between sibling
 * managed accounts. Backoff lives in timestamps only so no timers can leak.
 */
export class AiToAiGuard {
  readonly policy: AiToAiPolicyConfig;
  private readonly states = new Map<string, ConversationGuardState>();

  constructor(policy: Partial<AiToAiPolicyConfig> = {}) {
    this.policy = { ...DEFAULT_AI_TO_AI_POLICY, ...policy };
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

    if (state.turnsToday >= this.policy.dmMaxTurnsPerDay) {
      return {
        allow: false,
        reason: "daily_cap",
        retryAt: nextLocalMidnight(nowMs),
        consecutiveTurns: state.consecutiveTurns,
        turnsToday: state.turnsToday,
      };
    }

    if (state.consecutiveTurns >= this.policy.dmMaxConsecutiveTurns) {
      state.cooldownUntil = nowMs + this.policy.dmCooldownMs;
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
