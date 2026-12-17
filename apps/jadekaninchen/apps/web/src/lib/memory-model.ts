/**
 * Pure conversation/memory helpers for the S9 workbench. No DOM or React here:
 * the list merge, key shortening, relative time and dirty checks are all
 * unit-tested in `test/memory-model.test.ts`.
 */

import type { ConversationItem } from "../types.js";

export interface WorkbenchConversation {
  key: string;
  type: "dm" | "room";
  unreadCount: number;
  pendingCount: number;
  isBacklog: boolean;
  inFlight: boolean;
  rawCount: number;
  lastActivityAt: string | null;
  latestSeq: string;
  lastReadSeq: string;
  acpSessionId: string | null;
  /** Present only on disk (memory files exist, no runtime conversation). */
  memoryOnly: boolean;
}

export function conversationTypeOf(key: string): "dm" | "room" {
  return key.startsWith("room:") ? "room" : "dm";
}

function activityScore(item: WorkbenchConversation): number {
  if (item.lastActivityAt) {
    const parsed = Date.parse(item.lastActivityAt);
    if (!Number.isNaN(parsed)) return parsed;
  }
  const seq = Number(item.latestSeq);
  return Number.isNaN(seq) ? 0 : seq;
}

/**
 * Runtime conversations win over disk-only keys: runtime rows carry live
 * unread/backlog state, and every runtime key is also returned by the memory
 * list, so the union must de-duplicate by conversation key. Disk-only keys are
 * appended after the active list, alphabetically.
 */
export function mergeConversations(
  runtime: readonly ConversationItem[],
  memoryKeys: readonly string[],
): WorkbenchConversation[] {
  const seen = new Set<string>();
  const rows: WorkbenchConversation[] = [];

  for (const item of runtime) {
    const key = item.conversationKey?.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    rows.push({
      key,
      type: item.conversationType === "room" ? "room" : "dm",
      unreadCount: item.unreadCount ?? 0,
      pendingCount: item.pendingCount ?? 0,
      isBacklog: Boolean(item.isBacklog),
      inFlight: Boolean(item.inFlight),
      rawCount: item.rawCount ?? 0,
      lastActivityAt: item.lastActivityAt ?? null,
      latestSeq: item.latestSeq ?? "0",
      lastReadSeq: item.lastReadSeq ?? "0",
      acpSessionId: item.acpSessionId ?? null,
      memoryOnly: false,
    });
  }

  const active = rows
    .slice()
    .sort(
      (a, b) =>
        activityScore(b) - activityScore(a) || a.key.localeCompare(b.key),
    );

  const diskOnly = [
    ...new Set(
      memoryKeys
        .map((key) => key.trim())
        .filter((key) => key.length > 0 && !seen.has(key)),
    ),
  ].sort((a, b) => a.localeCompare(b));

  for (const key of diskOnly) {
    active.push({
      key,
      type: conversationTypeOf(key),
      unreadCount: 0,
      pendingCount: 0,
      isBacklog: false,
      inFlight: false,
      rawCount: 0,
      lastActivityAt: null,
      latestSeq: "0",
      lastReadSeq: "0",
      acpSessionId: null,
      memoryOnly: true,
    });
  }

  return active;
}

/**
 * Shorten a conversation key in the middle, e.g. `dm:100000000004` becomes
 * `dm:1000…0004` at the default width of 12 characters.
 */
export function ellipsizeKey(key: string, max = 12): string {
  const clean = key.trim();
  const width = Math.max(3, Math.floor(max));
  if (clean.length <= width) return clean;
  const head = Math.max(1, Math.ceil((width - 1) * 0.6));
  const tail = Math.max(1, width - 1 - head);
  return `${clean.slice(0, head)}…${clean.slice(clean.length - tail)}`;
}

export type RelativeTime =
  | { unit: "justNow" }
  | { unit: "minute" | "hour" | "day"; value: number }
  | { unit: "date"; at: number };

/** Coarse relative buckets: seconds, minutes, hours, days, then a date. */
export function relativeTime(
  ts?: string | number | null,
  now = Date.now(),
): RelativeTime {
  if (ts === null || ts === undefined || ts === "")
    return { unit: "date", at: 0 };
  const time = typeof ts === "number" ? ts : Date.parse(ts);
  if (Number.isNaN(time)) return { unit: "date", at: 0 };

  const diff = Math.max(0, now - time);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return { unit: "justNow" };
  if (diff < hour) return { unit: "minute", value: Math.floor(diff / minute) };
  if (diff < day) return { unit: "hour", value: Math.floor(diff / hour) };
  if (diff < 7 * day) return { unit: "day", value: Math.floor(diff / day) };
  return { unit: "date", at: time };
}

export interface MemoryDraft {
  memoryMd: string;
  summaryMd: string;
}

/** Exact text comparison: any edit, including whitespace, is a draft. */
export function isMemoryDirty(
  draft: MemoryDraft,
  baseline: MemoryDraft,
): boolean {
  return (
    draft.memoryMd !== baseline.memoryMd ||
    draft.summaryMd !== baseline.summaryMd
  );
}
