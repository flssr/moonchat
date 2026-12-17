import {
  getAccountPaths,
  readJsonSafe,
  writeJsonAtomic,
  type MoodLevel,
  type MoodSnapshot,
  type MoodToneTag,
} from "@jadekaninchen/core";

export const MOOD_BASELINE = 60;
export const MOOD_MIN = 5;
export const MOOD_MAX = 100;
export const DEFAULT_HALF_LIFE_HOURS = 3;

const UP_WORDS = [
  "喜欢你",
  "爱你",
  "想你",
  "可爱",
  "好看",
  "漂亮",
  "聪明",
  "真棒",
  "厉害",
  "谢谢",
  "辛苦",
  "晚安",
  "早安",
  "抱抱",
  "摸摸",
  "贴贴",
  "宝贝",
  "好棒",
  "好吃",
  "开心",
  "高兴",
  "love you",
  "love",
  "like you",
  "cute",
  "thanks",
  "thank you",
  "great",
  "awesome",
  "hug",
  "miss you",
];

const DOWN_WORDS = [
  "讨厌",
  "滚",
  "烦死",
  "闭嘴",
  "笨",
  "蠢",
  "傻",
  "丑",
  "垃圾",
  "废物",
  "恶心",
  "无聊",
  "走开",
  "别理我",
  "不理你",
  "别说话",
  "生气",
  "难过",
  "烦人",
  "hate",
  "stupid",
  "idiot",
  "shut up",
  "annoying",
  "ugly",
  "boring",
  "get lost",
  "leave me",
];

export const MOOD_STYLE: Record<MoodLevel, string> = {
  bright:
    "Chatty and upbeat: lively warmth, light humor, happy to expand on small details.",
  good: "Light and positive: warm, playful, responsive.",
  normal: "",
  low: "Quieter and shorter: fewer words, slightly low energy; do not force enthusiasm.",
  sad: "Short and a little hurt: clipped answers, gentle vulnerability (never cruel); comfort helps.",
};

export function clampMood(value: number): number {
  if (!Number.isFinite(value)) return MOOD_BASELINE;
  return Math.max(MOOD_MIN, Math.min(MOOD_MAX, Math.round(value)));
}

export function moodLevelOf(value: number): MoodLevel {
  const v = clampMood(value);
  if (v >= 85) return "bright";
  if (v >= 70) return "good";
  if (v >= 50) return "normal";
  if (v >= 35) return "low";
  return "sad";
}

export function decayedMoodValue(
  value: number,
  atMs: number,
  halfLifeHours = DEFAULT_HALF_LIFE_HOURS,
  nowMs = Date.now(),
): number {
  const elapsedHours = Math.max(0, nowMs - atMs) / 3_600_000;
  const hl = Math.max(0.25, halfLifeHours);
  return clampMood(
    MOOD_BASELINE + (value - MOOD_BASELINE) * Math.pow(0.5, elapsedHours / hl),
  );
}

export function scoreMoodKeywords(text: string): {
  delta: number;
  toneTag: MoodToneTag;
} {
  const lower = String(text ?? "").toLowerCase();
  let delta = 0;
  for (const w of UP_WORDS) {
    if (lower.includes(w)) delta += 6;
  }
  for (const w of DOWN_WORDS) {
    if (lower.includes(w)) delta -= 8;
  }
  const clamped = Math.max(-15, Math.min(15, delta));
  let toneTag: MoodToneTag = null;
  if (clamped >= 10) toneTag = "touched";
  else if (clamped >= 4) toneTag = "playful";
  else if (clamped <= -10) toneTag = "hurt";
  else if (clamped <= -4) toneTag = "annoyed";
  return { delta: clamped, toneTag };
}

export function formatMoodPromptBlock(snapshot: MoodSnapshot): string | null {
  if (snapshot.level === "normal") return null;
  const style = MOOD_STYLE[snapshot.level];
  if (!style) return null;
  const parts = [`level=${snapshot.level}`];
  if (snapshot.toneTag) parts.push(`tone=${snapshot.toneTag}`);
  if (snapshot.reason) parts.push(`reason="${snapshot.reason}"`);
  return [
    `<mood ${parts.join(" ")}>`,
    style,
    "Reflect this tone naturally in phrasing only; never mention or announce your numeric mood score.",
    "</mood>",
  ].join("\n");
}

export interface PersistedMoodFile {
  value: number;
  at: number;
  toneTag: MoodToneTag;
  reason: string | null;
  history: Array<{
    at: number;
    delta: number;
    value: number;
    reason: string | null;
    source: string;
  }>;
}

/**
 * Scalar mood service (0-100, baseline 60, 5 levels + transient toneTag + reason).
 * Atomic write on every update; decays purely by formula on read so restarts never lose accuracy.
 */
export class MoodService {
  private readonly homeDir: string;
  private readonly halfLifeHours: number;
  private readonly now: () => number;

  constructor(options: {
    homeDir: string;
    halfLifeHours?: number;
    now?: () => number;
  }) {
    this.homeDir = options.homeDir;
    this.halfLifeHours = options.halfLifeHours ?? DEFAULT_HALF_LIFE_HOURS;
    this.now = options.now ?? (() => Date.now());
  }

  private filePath(accountId: string): string {
    return getAccountPaths(this.homeDir, accountId).moodFile;
  }

  private readState(accountId: string): PersistedMoodFile {
    const loaded = readJsonSafe<PersistedMoodFile | null>(
      this.filePath(accountId),
      null,
    );
    if (!loaded || typeof loaded.value !== "number") {
      return {
        value: MOOD_BASELINE,
        at: this.now(),
        toneTag: null,
        reason: null,
        history: [],
      };
    }
    return loaded;
  }

  getSnapshot(accountId: string): MoodSnapshot {
    const state = this.readState(accountId);
    const currentMs = this.now();
    const decayed = decayedMoodValue(
      state.value,
      state.at,
      this.halfLifeHours,
      currentMs,
    );
    const level = moodLevelOf(decayed);
    // Transient toneTag & reason fade out once mood returns to normal.
    const expired =
      level === "normal" ||
      currentMs - state.at > this.halfLifeHours * 2 * 3_600_000;
    return {
      value: decayed,
      level,
      toneTag: expired ? null : state.toneTag,
      reason: expired ? null : state.reason,
      updatedAt: new Date(state.at).toISOString(),
    };
  }

  getHistory(accountId: string) {
    return this.readState(accountId).history;
  }

  /**
   * Fast-path zero-cost keyword mood update on inbound message.
   * Weight: DM = 1.0, group mention/reply = 0.5, group passive = 0.15.
   */
  applyInboundMessage(
    accountId: string,
    text: string,
    weight: 1.0 | 0.5 | 0.15 = 1.0,
  ): MoodSnapshot {
    const scored = scoreMoodKeywords(text);
    const weightedDelta = Math.round(scored.delta * weight);
    if (weightedDelta === 0) {
      return this.getSnapshot(accountId);
    }
    return this.applyDelta(accountId, {
      delta: weightedDelta,
      toneTag: scored.toneTag,
      reason: weightedDelta > 0 ? "warm interaction" : "unpleasant interaction",
      source: "keyword",
    });
  }

  /**
   * Slow-path LLM judge update (e.g. piggybacked on memory extraction).
   * Applies ONLY when `confidence >= 0.65 && Math.abs(delta) >= 2`.
   */
  applyJudgeDelta(
    accountId: string,
    input: {
      delta: number;
      confidence?: number;
      reason?: string;
      toneTag?: string | null;
    },
  ): MoodSnapshot | null {
    const confidence = Number(input.confidence ?? 0);
    const delta = Math.max(
      -15,
      Math.min(15, Math.round(Number(input.delta) || 0)),
    );
    if (confidence < 0.65 || Math.abs(delta) < 2) {
      return null;
    }
    const validTone: MoodToneTag =
      input.toneTag === "playful" ||
      input.toneTag === "touched" ||
      input.toneTag === "annoyed" ||
      input.toneTag === "hurt"
        ? input.toneTag
        : null;
    return this.applyDelta(accountId, {
      delta,
      toneTag: validTone,
      reason: input.reason?.slice(0, 60) || null,
      source: "judge",
    });
  }

  applyDelta(
    accountId: string,
    input: {
      delta: number;
      toneTag?: MoodToneTag;
      reason?: string | null;
      source: string;
    },
  ): MoodSnapshot {
    const currentMs = this.now();
    const state = this.readState(accountId);
    const base = decayedMoodValue(
      state.value,
      state.at,
      this.halfLifeHours,
      currentMs,
    );
    const nextValue = clampMood(base + input.delta);
    const nextHistory = [
      ...state.history,
      {
        at: currentMs,
        delta: input.delta,
        value: nextValue,
        reason: input.reason ?? null,
        source: input.source,
      },
    ].slice(-20);

    const nextState: PersistedMoodFile = {
      value: nextValue,
      at: currentMs,
      toneTag: input.toneTag ?? state.toneTag,
      reason: input.reason !== undefined ? input.reason : state.reason,
      history: nextHistory,
    };
    writeJsonAtomic(this.filePath(accountId), nextState);
    return this.getSnapshot(accountId);
  }

  /**
   * Manual set (for Control API / Desktop UI).
   */
  setMood(
    accountId: string,
    value: number,
    reason = "manual adjustment",
  ): MoodSnapshot {
    const currentMs = this.now();
    const state = this.readState(accountId);
    const nextValue = clampMood(value);
    const nextState: PersistedMoodFile = {
      value: nextValue,
      at: currentMs,
      toneTag: null,
      reason,
      history: [
        ...state.history,
        {
          at: currentMs,
          delta: nextValue - state.value,
          value: nextValue,
          reason,
          source: "manual",
        },
      ].slice(-20),
    };
    writeJsonAtomic(this.filePath(accountId), nextState);
    return this.getSnapshot(accountId);
  }

  /**
   * Proactive silence threshold multiplier driven gently by current mood:
   * bright/good -> 0.8x, normal -> 1.0x, low/sad -> 1.5x.
   */
  proactiveIntervalFactor(accountId: string): number {
    const level = this.getSnapshot(accountId).level;
    if (level === "bright" || level === "good") return 0.8;
    if (level === "low" || level === "sad") return 1.5;
    return 1.0;
  }
}
