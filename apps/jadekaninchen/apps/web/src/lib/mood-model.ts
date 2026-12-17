import type { MoodLevel, MoodResponse } from "../types.js";

/** Mirrors packages/companion/src/mood-service.ts. */
export const MOOD_BASELINE = 60;
export const MOOD_MIN = 5;
export const MOOD_MAX = 100;
export const MOOD_HISTORY_LIMIT = 20;

export function clampMood(value: number): number {
  if (!Number.isFinite(value)) return MOOD_BASELINE;
  return Math.max(MOOD_MIN, Math.min(MOOD_MAX, Math.round(value)));
}

export function moodLevelOf(value: number): MoodLevel {
  const clamped = clampMood(value);
  if (clamped >= 85) return "bright";
  if (clamped >= 70) return "good";
  if (clamped >= 50) return "normal";
  if (clamped >= 35) return "low";
  return "sad";
}

/** The chip's fallback until the account's first mood response arrives. */
export function defaultMoodResponse(now: number = Date.now()): MoodResponse {
  return {
    mood: {
      value: MOOD_BASELINE,
      level: "normal",
      toneTag: null,
      reason: null,
      updatedAt: new Date(now).toISOString(),
    },
    history: [],
  };
}

/**
 * Snapshot used while POST /mood is in flight: chip, value and history move at
 * 0 ms, then the server response replaces this snapshot on success.
 */
export function buildOptimisticMood(
  previous: MoodResponse | null,
  nextValue: number,
  reason: string | null,
  now: number = Date.now(),
): MoodResponse {
  const base = previous ?? defaultMoodResponse(now);
  const value = clampMood(nextValue);
  const entry = {
    at: now,
    delta: value - base.mood.value,
    value,
    reason,
    source: "manual",
  };
  return {
    mood: {
      value,
      level: moodLevelOf(value),
      toneTag: null,
      reason,
      updatedAt: new Date(now).toISOString(),
    },
    history: [...base.history, entry].slice(-MOOD_HISTORY_LIMIT),
  };
}

export interface MoodUpdateHooks {
  request: (value: number, reason: string) => Promise<unknown>;
  onOptimistic: (next: MoodResponse) => void;
  onRollback: (previous: MoodResponse | null) => void;
}

/**
 * Optimistic save with a single rollback point. The caller owns the network
 * request and state setters; this keeps the failure path identical everywhere.
 */
export async function runOptimisticMoodUpdate(
  previous: MoodResponse | null,
  nextValue: number,
  reason: string,
  hooks: MoodUpdateHooks,
): Promise<MoodResponse> {
  const optimistic = buildOptimisticMood(previous, nextValue, reason);
  hooks.onOptimistic(optimistic);
  try {
    await hooks.request(optimistic.mood.value, reason);
    return optimistic;
  } catch (error) {
    hooks.onRollback(previous);
    throw error;
  }
}
