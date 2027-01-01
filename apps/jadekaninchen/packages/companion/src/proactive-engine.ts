import {
  getAccountPaths,
  parseConversationKey,
  readJsonSafe,
  writeJsonAtomic,
  type ConversationKey,
  type OutboundPriority,
} from "@jadekaninchen/core";
import type { MoodService } from "./mood-service.js";

export interface ProactiveReminder {
  id: string;
  text: string;
  dueAt: string;
  firedAt?: string;
}

export interface ConversationProactiveState {
  hourlyLog: number[];
  dailyDate: string;
  dailyCount: number;
  unansweredStreak: number;
  silentStreak: number;
  backoffUntil: number;
  failureCount: number;
  lastActivityAt: number;
  lastProactiveAt: number;
  reminders: ProactiveReminder[];
}

export interface PersistedProactiveFile {
  accountHourlyLog: number[];
  conversations: Record<string, ConversationProactiveState>;
  /** May still hold a `utcOffsetHours` from older versions, which is ignored. */
  config?: Partial<ProactiveConfig>;
}

export interface ProactiveConfig {
  enabled: boolean;
  /** Quiet hours in "HH:MM-HH:MM" (default "23:00-08:00", supports midnight wrap). */
  quietHours: string;
  /** Base DM silence threshold in minutes (default 120). */
  idleMinutes: number;
  /** Group silence proactive is OFF by default to prevent cold-group chatter. */
  allowGroupSilence: boolean;
  /** Group proactive (including reminders) is OFF by default to respect group gating (N13). */
  allowGroupProactive: boolean;
  maxPerHourPerConv: number;
  maxPerDayPerConv: number;
  accountMaxPerHour: number;
  /** Consecutive unanswered proactive turns before pausing silence triggers (default 2). */
  maxUnansweredStreak: number;
  /** Consecutive silent proactive evaluations before pausing until user speaks again (default 3). */
  maxSilentStreak: number;
  /** Offset the quiet hours and days are counted in: the computer's current one. Never saved, because summer time changes it. */
  utcOffsetHours: number;
}

export const DEFAULT_PROACTIVE_CONFIG: Omit<ProactiveConfig, "utcOffsetHours"> =
  {
    enabled: true,
    quietHours: "23:00-08:00",
    idleMinutes: 120,
    allowGroupSilence: false,
    allowGroupProactive: false,
    maxPerHourPerConv: 1,
    maxPerDayPerConv: 3,
    accountMaxPerHour: 6,
    maxUnansweredStreak: 2,
    maxSilentStreak: 3,
  };

/** The computer's offset at that moment, including summer time. */
export function localOffsetHours(ms: number): number {
  return -new Date(ms).getTimezoneOffset() / 60;
}

export interface ProactiveTrigger {
  accountId: string;
  conversationKey: ConversationKey;
  kind: "silence" | "reminder";
  priority: OutboundPriority;
  promptHint: string;
  reminderId?: string;
}

function parseHmMinutes(hm: string): number {
  const [h, m] = hm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/**
 * Evaluates quiet hours (e.g. "23:00-08:00") handling midnight wrap accurately.
 */
export function isInQuietHours(
  quietHours: string,
  nowMs: number,
  utcOffsetHours = localOffsetHours(nowMs),
): boolean {
  const match = String(quietHours ?? "")
    .trim()
    .match(/^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
  if (!match) return false;
  const startMin = parseHmMinutes(match[1]);
  const endMin = parseHmMinutes(match[2]);
  if (startMin === endMin) return false;

  const localMs = nowMs + utcOffsetHours * 3_600_000;
  const d = new Date(localMs);
  const currentMin = d.getUTCHours() * 60 + d.getUTCMinutes();

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Wraps across midnight (e.g. 23:00 - 08:00)
  return currentMin >= startMin || currentMin < endMin;
}

const FAILURE_BACKOFFS_MS = [15 * 60_000, 30 * 60_000, 60 * 60_000];
const SILENCE_BACKOFFS_MS = [30 * 60_000, 60 * 60_000, 120 * 60_000];

/**
 * Anti-spam Proactive Engine:
 * - Quiet hours (wrap-safe)
 * - 3-level quotas (1/hr/conv, 3/day/conv, 6/hr/account)
 * - `unansweredStreak` exponential backoff + hard pause at 2 unanswered proactives (persisted!)
 * - Open-loop reminder follow-ups (`P1`) & DM silence check-ins (`P2`)
 * - Mood-modulated silence threshold without ever bypassing quiet hours or hard quotas
 */
export class ProactiveEngine {
  private readonly homeDir: string;
  private readonly defaults: Partial<ProactiveConfig>;
  private readonly moodService?: MoodService;
  private readonly now: () => number;

  constructor(options: {
    homeDir: string;
    config?: Partial<ProactiveConfig>;
    moodService?: MoodService;
    now?: () => number;
  }) {
    this.homeDir = options.homeDir;
    this.defaults = options.config ?? {};
    this.moodService = options.moodService;
    this.now = options.now ?? (() => Date.now());
  }

  private filePath(accountId: string): string {
    return getAccountPaths(this.homeDir, accountId).proactiveStateFile;
  }

  private load(accountId: string): PersistedProactiveFile {
    const loaded = readJsonSafe<PersistedProactiveFile | null>(
      this.filePath(accountId),
      null,
    );
    if (!loaded || typeof loaded !== "object") {
      return { accountHourlyLog: [], conversations: {} };
    }
    return {
      accountHourlyLog: Array.isArray(loaded.accountHourlyLog)
        ? loaded.accountHourlyLog
        : [],
      conversations: loaded.conversations ?? {},
      config:
        loaded.config && typeof loaded.config === "object"
          ? loaded.config
          : undefined,
    };
  }

  private resolve(saved?: Partial<ProactiveConfig>): ProactiveConfig {
    return {
      ...DEFAULT_PROACTIVE_CONFIG,
      ...this.defaults,
      ...saved,
      // Older versions saved a fixed UTC+8 along with every other change.
      utcOffsetHours:
        this.defaults.utcOffsetHours ?? localOffsetHours(this.now()),
    };
  }

  getAccountConfig(accountId: string): ProactiveConfig {
    return this.resolve(this.load(accountId).config);
  }

  updateAccountConfig(
    accountId: string,
    patch: Partial<ProactiveConfig>,
  ): ProactiveConfig {
    const state = this.load(accountId);
    const { utcOffsetHours: _, ...saved } = this.resolve({
      ...state.config,
      ...patch,
    });
    state.config = saved;
    this.save(accountId, state);
    return this.resolve(saved);
  }

  private save(accountId: string, state: PersistedProactiveFile): void {
    writeJsonAtomic(this.filePath(accountId), state);
  }

  private todayStr(nowMs: number): string {
    return new Date(nowMs + this.resolve().utcOffsetHours * 3_600_000)
      .toISOString()
      .slice(0, 10);
  }

  private ensureConv(
    state: PersistedProactiveFile,
    convKey: ConversationKey,
    nowMs: number,
  ): ConversationProactiveState {
    const today = this.todayStr(nowMs);
    let c = state.conversations[convKey];
    if (!c) {
      c = {
        hourlyLog: [],
        dailyDate: today,
        dailyCount: 0,
        unansweredStreak: 0,
        silentStreak: 0,
        backoffUntil: 0,
        failureCount: 0,
        lastActivityAt: nowMs,
        lastProactiveAt: 0,
        reminders: [],
      };
      state.conversations[convKey] = c;
    }
    if (typeof c.silentStreak !== "number") c.silentStreak = 0;
    if (c.dailyDate !== today) {
      c.dailyDate = today;
      c.dailyCount = 0;
    }
    c.hourlyLog = c.hourlyLog.filter((ts) => nowMs - ts < 3_600_000);
    return c;
  }

  /**
   * Call when the human sends an inbound message: resets `unansweredStreak` to 0 and updates lastActivityAt.
   */
  recordUserActivity(accountId: string, convKey: ConversationKey): void {
    const nowMs = this.now();
    const state = this.load(accountId);
    const c = this.ensureConv(state, convKey, nowMs);
    c.lastActivityAt = nowMs;
    c.unansweredStreak = 0;
    c.silentStreak = 0;
    c.failureCount = 0;
    this.save(accountId, state);
  }

  /** Defers proactive triggers for a conversation without resetting its backlog state. */
  deferConversation(
    accountId: string,
    convKey: ConversationKey,
    untilMs: number,
  ): void {
    const nowMs = this.now();
    const state = this.load(accountId);
    const c = this.ensureConv(state, convKey, nowMs);
    c.backoffUntil = Math.max(c.backoffUntil, untilMs);
    this.save(accountId, state);
  }

  addReminder(
    accountId: string,
    convKey: ConversationKey,
    reminder: { id?: string; text: string; dueAt: string },
  ): ProactiveReminder {
    const nowMs = this.now();
    const state = this.load(accountId);
    const c = this.ensureConv(state, convKey, nowMs);
    const item: ProactiveReminder = {
      id: reminder.id || `rem_${nowMs}_${Math.floor(Math.random() * 1000)}`,
      text: reminder.text.trim(),
      dueAt: reminder.dueAt,
    };
    c.reminders.push(item);
    this.save(accountId, state);
    return item;
  }

  /**
   * S2: Records EVERY completed proactive attempt (whether the agent sent a message OR chose silence).
   * - `sent: true`: counts against quotas, increments `unansweredStreak`, marks reminder fired.
   * - `sent: false`: marks reminder fired (never loops every 60s), increments `silentStreak`,
   *   and applies exponential backoff (`30m -> 60m -> 120m`) until user speaks again.
   */
  recordProactiveAttempt(
    accountId: string,
    convKey: ConversationKey,
    outcome: { sent: boolean; reminderId?: string },
  ): void {
    const nowMs = this.now();
    const state = this.load(accountId);
    const c = this.ensureConv(state, convKey, nowMs);

    if (outcome.reminderId) {
      const rem = c.reminders.find((r) => r.id === outcome.reminderId);
      if (rem) rem.firedAt = new Date(nowMs).toISOString();
    }

    c.lastProactiveAt = nowMs;
    c.failureCount = 0;

    if (outcome.sent) {
      state.accountHourlyLog = state.accountHourlyLog.filter(
        (ts) => nowMs - ts < 3_600_000,
      );
      state.accountHourlyLog.push(nowMs);
      c.hourlyLog.push(nowMs);
      c.dailyCount += 1;
      c.lastActivityAt = nowMs;
      c.unansweredStreak += 1;
      c.silentStreak = 0;
    } else {
      c.silentStreak += 1;
      const delay =
        SILENCE_BACKOFFS_MS[
          Math.min(c.silentStreak - 1, SILENCE_BACKOFFS_MS.length - 1)
        ];
      c.backoffUntil = nowMs + delay;
    }

    this.save(accountId, state);
  }

  /**
   * Call after a proactive message was actually delivered to increment quotas and unansweredStreak.
   */
  recordProactiveSent(
    accountId: string,
    convKey: ConversationKey,
    reminderId?: string,
  ): void {
    this.recordProactiveAttempt(accountId, convKey, { sent: true, reminderId });
  }

  /**
   * Records a failed proactive attempt with exponential backoff (15m -> 30m -> 60m).
   */
  recordProactiveFailure(accountId: string, convKey: ConversationKey): void {
    const nowMs = this.now();
    const state = this.load(accountId);
    const c = this.ensureConv(state, convKey, nowMs);
    const delay =
      FAILURE_BACKOFFS_MS[
        Math.min(c.failureCount, FAILURE_BACKOFFS_MS.length - 1)
      ];
    c.failureCount += 1;
    c.backoffUntil = nowMs + delay;
    this.save(accountId, state);
  }

  /**
   * Evaluates all tracked conversations for an account and returns eligible proactive triggers.
   * Respects quiet hours, 3-level quotas, unansweredStreak circuit breaker, and mood modulation.
   */
  evaluateAccount(
    accountId: string,
    isTransportLive: boolean,
  ): ProactiveTrigger[] {
    const state = this.load(accountId);
    const cfg = this.resolve(state.config);
    if (!cfg.enabled || !isTransportLive) return [];
    const nowMs = this.now();

    // Hard quiet hours guardrail: NEVER fires during quiet hours.
    if (isInQuietHours(cfg.quietHours, nowMs, cfg.utcOffsetHours)) {
      return [];
    }

    state.accountHourlyLog = state.accountHourlyLog.filter(
      (ts) => nowMs - ts < 3_600_000,
    );
    if (state.accountHourlyLog.length >= cfg.accountMaxPerHour) {
      return [];
    }

    const moodFactor = this.moodService
      ? this.moodService.proactiveIntervalFactor(accountId)
      : 1.0;
    const moodLevel = this.moodService
      ? this.moodService.getSnapshot(accountId).level
      : "normal";
    const triggers: ProactiveTrigger[] = [];

    for (const keyStr of Object.keys(state.conversations)) {
      const convKey = keyStr as ConversationKey;
      const { type } = parseConversationKey(convKey);
      const c = this.ensureConv(state, convKey, nowMs);

      if (c.backoffUntil > nowMs) continue;
      if (c.hourlyLog.length >= cfg.maxPerHourPerConv) continue;
      if (c.dailyCount >= cfg.maxPerDayPerConv) continue;

      // 1. Check due reminders (P1 priority, fires within 30 min ahead of dueAt).
      // N13: group reminders strictly require allowGroupProactive, independent of allowGroupSilence.
      const dueReminder = c.reminders.find((r) => {
        if (r.firedAt) return false;
        const dueMs = Date.parse(r.dueAt);
        return Number.isFinite(dueMs) && dueMs - nowMs <= 30 * 60_000;
      });
      if (dueReminder && !(type === "room" && !cfg.allowGroupProactive)) {
        triggers.push({
          accountId,
          conversationKey: convKey,
          kind: "reminder",
          priority: "P1",
          reminderId: dueReminder.id,
          promptHint: `Scheduled follow-up / open-loop reminder due (${dueReminder.dueAt}): ${dueReminder.text}. Check in naturally, or stay silent if no longer relevant.`,
        });
        continue;
      }

      // 2. Silence trigger (DM only by default; paused when sad in group; paused after unanswered/silent caps)
      if (type === "room" && (!cfg.allowGroupSilence || moodLevel === "sad")) {
        continue;
      }
      if (
        c.unansweredStreak >= cfg.maxUnansweredStreak ||
        c.silentStreak >= cfg.maxSilentStreak
      ) {
        continue;
      }

      // Exponential backoff per unanswered streak: idle * 2^streak * moodFactor
      const effectiveIdleMs =
        cfg.idleMinutes * 60_000 * Math.pow(2, c.unansweredStreak) * moodFactor;

      if (nowMs - c.lastActivityAt >= effectiveIdleMs) {
        triggers.push({
          accountId,
          conversationKey: convKey,
          kind: "silence",
          priority: "P2",
          promptHint:
            "The conversation has been quiet for a while. If you have a natural, light topic or follow-up from memory/summary, send a short message; otherwise remain silent without calling mondchat_send.",
        });
      }
    }

    return triggers;
  }

  getStateSnapshot(accountId: string): PersistedProactiveFile {
    return this.load(accountId);
  }
}
