import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOptimisticMood,
  clampMood,
  MOOD_BASELINE,
  MOOD_MAX,
  MOOD_MIN,
  moodLevelOf,
  runOptimisticMoodUpdate,
} from "../lib/mood-model.ts";
import { DICTS } from "../locale/index.ts";
import type { MoodResponse } from "../types.ts";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");

function moodAt(
  value: number,
  history: MoodResponse["history"] = [],
): MoodResponse {
  return {
    mood: {
      value,
      level: moodLevelOf(value),
      toneTag: null,
      reason: null,
      updatedAt: "2026-12-11T10:00:00.000Z",
    },
    history,
  };
}

test("clampMood keeps the backend 5–100 bounds and rounds finite values", () => {
  assert.equal(clampMood(1), MOOD_MIN);
  assert.equal(clampMood(1000), MOOD_MAX);
  assert.equal(clampMood(72.6), 73);
  assert.equal(clampMood(Number.NaN), MOOD_BASELINE);
  assert.equal(clampMood(Number.POSITIVE_INFINITY), MOOD_BASELINE);
});

test("moodLevelOf matches the companion thresholds 85/70/50/35", () => {
  assert.equal(moodLevelOf(100), "bright");
  assert.equal(moodLevelOf(85), "bright");
  assert.equal(moodLevelOf(84), "good");
  assert.equal(moodLevelOf(70), "good");
  assert.equal(moodLevelOf(69), "normal");
  assert.equal(moodLevelOf(50), "normal");
  assert.equal(moodLevelOf(49), "low");
  assert.equal(moodLevelOf(35), "low");
  assert.equal(moodLevelOf(34), "sad");
  assert.equal(moodLevelOf(5), "sad");
});

test("optimistic snapshot moves chip, level and history before the request resolves", () => {
  const previous = moodAt(60);
  const next = buildOptimisticMood(previous, 72, "manual adjustment", NOW);
  assert.equal(next.mood.value, 72);
  assert.equal(next.mood.level, "good");
  assert.equal(next.mood.reason, "manual adjustment");
  assert.equal(next.mood.updatedAt, new Date(NOW).toISOString());
  assert.equal(next.history.length, 1);
  assert.deepEqual(next.history[0], {
    at: NOW,
    delta: 12,
    value: 72,
    reason: "manual adjustment",
    source: "manual",
  });
  // The previous snapshot is not mutated.
  assert.equal(previous.mood.value, 60);
  assert.equal(previous.history.length, 0);
});

test("optimistic history keeps the newest 20 entries and starts from baseline when empty", () => {
  const history = Array.from({ length: 20 }, (_, index) => ({
    at: NOW - (20 - index) * 60_000,
    delta: 1,
    value: 60,
    reason: null,
    source: "manual",
  }));
  const next = buildOptimisticMood(moodAt(60, history), 61, null, NOW);
  assert.equal(next.history.length, 20);
  assert.equal(next.history.at(-1)?.value, 61);

  const fromNull = buildOptimisticMood(null, 90, null, NOW);
  assert.equal(fromNull.mood.value, 90);
  assert.equal(fromNull.history.length, 1);
  assert.equal(fromNull.history[0].delta, 30);
});

test("failed mood requests roll back to the previous snapshot exactly", async () => {
  const previous = moodAt(68, [
    {
      at: NOW - 60_000,
      delta: 8,
      value: 68,
      reason: "warm",
      source: "keyword",
    },
  ]);
  const seen: MoodResponse[] = [];
  let rolledBack: MoodResponse | null | undefined;

  await assert.rejects(
    runOptimisticMoodUpdate(previous, 78, "manual adjustment", {
      request: async () => {
        throw new Error("network down");
      },
      onOptimistic: (next) => {
        seen.push(next);
      },
      onRollback: (restored) => {
        rolledBack = restored;
      },
    }),
    /network down/,
  );

  assert.equal(seen.length, 1);
  assert.equal(seen[0].mood.value, 78);
  assert.equal(rolledBack, previous);
  assert.deepEqual(rolledBack, previous);
});

test("successful mood requests keep the optimistic snapshot", async () => {
  const previous = moodAt(60);
  const seen: MoodResponse[] = [];
  let rollbackCalled = false;
  let sent: { value: number; reason: string } | null = null;

  const result: MoodResponse = await runOptimisticMoodUpdate(
    previous,
    71,
    "coffee",
    {
      request: async (value, reason) => {
        sent = { value, reason };
      },
      onOptimistic: (next) => {
        seen.push(next);
      },
      onRollback: () => {
        rollbackCalled = true;
      },
    },
  );

  assert.deepEqual(sent, { value: 71, reason: "coffee" });
  assert.equal(rollbackCalled, false);
  assert.equal(seen.length, 1);
  assert.deepEqual(result, seen[0]);
  assert.equal(result.mood.value, 71);
});

test("zh and en dictionaries expose exactly the same key set", () => {
  const zh = Object.keys(DICTS.zh).sort();
  const en = Object.keys(DICTS.en).sort();
  assert.deepEqual(en, zh);
});
