import assert from "node:assert/strict";
import test from "node:test";
import {
  conversationTypeOf,
  ellipsizeKey,
  isMemoryDirty,
  mergeConversations,
  relativeTime,
} from "../lib/memory-model.ts";
import type { ConversationItem } from "../types.ts";

function conversation(
  key: string,
  overrides: Partial<ConversationItem> = {},
): ConversationItem {
  return {
    conversationKey: key,
    conversationType: key.startsWith("room:") ? "room" : "dm",
    conversationRef: key.split(":")[1] ?? "",
    unreadCount: 0,
    pendingCount: 0,
    latestSeq: "0",
    lastReadSeq: "0",
    lastActivityAt: null,
    isBacklog: false,
    inFlight: false,
    acpSessionId: null,
    rawCount: 0,
    ...overrides,
  };
}

test("runtime conversations and disk-only keys merge without duplicates", () => {
  const rows = mergeConversations(
    [
      conversation("dm:1004", {
        unreadCount: 2,
        latestSeq: "30",
        lastReadSeq: "28",
        lastActivityAt: "2026-12-11T10:00:00.000Z",
        rawCount: 12,
      }),
      conversation("room:77", {
        conversationType: "room",
        isBacklog: true,
        inFlight: true,
        lastActivityAt: "2026-12-11T12:00:00.000Z",
      }),
    ],
    ["dm:1004", "room:77", "dm:0999", "dm:1000"],
  );

  assert.deepEqual(
    rows.map((row) => row.key),
    ["room:77", "dm:1004", "dm:0999", "dm:1000"],
  );

  const runtimeRow = rows.find((row) => row.key === "dm:1004");
  assert.equal(runtimeRow?.memoryOnly, false);
  assert.equal(runtimeRow?.unreadCount, 2);
  assert.equal(runtimeRow?.rawCount, 12);

  const diskOnly = rows.find((row) => row.key === "dm:0999");
  assert.equal(diskOnly?.memoryOnly, true);
  assert.equal(diskOnly?.type, "dm");
  assert.equal(diskOnly?.unreadCount, 0);
  assert.equal(conversationTypeOf("room:88"), "room");
  assert.equal(conversationTypeOf("dm:88"), "dm");
});

test("runtime rows sort by activity and fall back to seq for missing dates", () => {
  const rows = mergeConversations(
    [
      conversation("dm:1", { lastActivityAt: "2026-12-11T08:00:00.000Z" }),
      conversation("dm:2", { latestSeq: "900" }),
      conversation("dm:3", { lastActivityAt: "2026-12-11T09:00:00.000Z" }),
    ],
    [],
  );
  assert.deepEqual(
    rows.map((row) => row.key),
    ["dm:3", "dm:1", "dm:2"],
  );
});

test("long conversation keys shorten in the middle and short keys stay intact", () => {
  assert.equal(ellipsizeKey("dm:100000004"), "dm:100000004");
  assert.equal(ellipsizeKey("dm:100000000004"), "dm:1000…0004");
  assert.equal(ellipsizeKey("room:987654321098"), "room:98…1098");
  assert.equal(ellipsizeKey("dm:100000000004", 10), "dm:100…004");
  assert.equal(ellipsizeKey("  dm:100000004  "), "dm:100000004");
});

test("relative time buckets seconds, minutes, hours, days and dates", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  assert.deepEqual(relativeTime("2026-12-11T11:59:30.000Z", now), {
    unit: "justNow",
  });
  assert.deepEqual(relativeTime("2026-12-11T11:57:00.000Z", now), {
    unit: "minute",
    value: 3,
  });
  assert.deepEqual(relativeTime("2026-12-11T09:00:00.000Z", now), {
    unit: "hour",
    value: 3,
  });
  assert.deepEqual(relativeTime("2026-12-08T12:00:00.000Z", now), {
    unit: "day",
    value: 3,
  });
  assert.deepEqual(relativeTime("2026-11-01T12:00:00.000Z", now), {
    unit: "date",
    at: Date.parse("2026-11-01T12:00:00.000Z"),
  });
  assert.deepEqual(relativeTime(null, now), { unit: "date", at: 0 });
  assert.deepEqual(relativeTime("not-a-date", now), { unit: "date", at: 0 });
  // A clock that runs slightly ahead must not produce a negative bucket.
  assert.deepEqual(relativeTime("2026-12-11T12:00:30.000Z", now), {
    unit: "justNow",
  });
});

test("dirty checks compare both memory files exactly", () => {
  const baseline = { memoryMd: "# Memory\n- latte", summaryMd: "summary" };
  assert.equal(isMemoryDirty(baseline, { ...baseline }), false);
  assert.equal(
    isMemoryDirty({ ...baseline, memoryMd: "# Memory" }, baseline),
    true,
  );
  assert.equal(
    isMemoryDirty({ ...baseline, summaryMd: "summary " }, baseline),
    true,
  );
});
