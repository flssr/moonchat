import assert from "node:assert/strict";
import test from "node:test";
import {
  formatClockTime,
  formatRelativeTime,
  isViewKey,
  parseViewFromHash,
  RAIL_STORAGE_KEY,
  readRailCollapsed,
  readStoredView,
  resolveInitialView,
  VIEW_STORAGE_KEY,
  viewToHash,
  writeRailCollapsed,
  writeStoredView,
  type StorageLike,
} from "../lib/navigation.ts";

function memoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const throwingStorage: StorageLike = {
  getItem() {
    throw new Error("storage disabled");
  },
  setItem() {
    throw new Error("storage disabled");
  },
};

test("isViewKey accepts only the four shell views", () => {
  assert.equal(isViewKey("overview"), true);
  assert.equal(isViewKey("conversations"), true);
  assert.equal(isViewKey("presets"), true);
  assert.equal(isViewKey("settings"), true);
  assert.equal(isViewKey("logs"), false);
  assert.equal(isViewKey(""), false);
  assert.equal(isViewKey(null), false);
});

test("parseViewFromHash accepts hash and slash forms", () => {
  assert.equal(parseViewFromHash("#/presets"), "presets");
  assert.equal(parseViewFromHash("#presets"), "presets");
  assert.equal(parseViewFromHash("/conversations"), "conversations");
  assert.equal(parseViewFromHash("settings"), "settings");
  assert.equal(parseViewFromHash("#/SETTINGS"), "settings");
  assert.equal(parseViewFromHash("#/presets?tab=env"), "presets");
});

test("parseViewFromHash rejects unknown or empty values", () => {
  assert.equal(parseViewFromHash(""), null);
  assert.equal(parseViewFromHash(null), null);
  assert.equal(parseViewFromHash(undefined), null);
  assert.equal(parseViewFromHash("#/logs"), null);
  assert.equal(parseViewFromHash("#/overview/extra"), "overview");
  assert.equal(parseViewFromHash("#"), null);
});

test("viewToHash round-trips through parseViewFromHash", () => {
  for (const view of [
    "overview",
    "conversations",
    "presets",
    "settings",
  ] as const) {
    assert.equal(parseViewFromHash(viewToHash(view)), view);
  }
});

test("resolveInitialView prefers a valid hash in browser mode", () => {
  assert.equal(
    resolveInitialView({
      hash: "#/presets",
      stored: "conversations",
      allowHash: true,
    }),
    "presets",
  );
});

test("resolveInitialView ignores hash outside browser mode", () => {
  assert.equal(
    resolveInitialView({
      hash: "#/presets",
      stored: "conversations",
      allowHash: false,
    }),
    "conversations",
  );
});

test("resolveInitialView falls back from invalid hash to storage then overview", () => {
  assert.equal(
    resolveInitialView({ hash: "#/nope", stored: "settings", allowHash: true }),
    "settings",
  );
  assert.equal(
    resolveInitialView({ hash: "#/nope", stored: null, allowHash: true }),
    "overview",
  );
  assert.equal(
    resolveInitialView({ hash: null, stored: "bogus", allowHash: true }),
    "overview",
  );
});

test("stored view reads, writes and tolerates broken storage", () => {
  const storage = memoryStorage();
  assert.equal(readStoredView(storage), "overview");
  writeStoredView(storage, "presets");
  assert.equal(storage.data.get(VIEW_STORAGE_KEY), "presets");
  assert.equal(readStoredView(storage), "presets");

  storage.data.set(VIEW_STORAGE_KEY, "trash");
  assert.equal(readStoredView(storage), "overview");

  assert.equal(readStoredView(throwingStorage), "overview");
  assert.doesNotThrow(() => writeStoredView(throwingStorage, "settings"));
  assert.equal(readStoredView(null), "overview");
});

test("rail collapsed flag only trusts an explicit 1", () => {
  const storage = memoryStorage();
  assert.equal(readRailCollapsed(storage), false);
  writeRailCollapsed(storage, true);
  assert.equal(storage.data.get(RAIL_STORAGE_KEY), "1");
  assert.equal(readRailCollapsed(storage), true);
  writeRailCollapsed(storage, false);
  assert.equal(readRailCollapsed(storage), false);

  storage.data.set(RAIL_STORAGE_KEY, "true");
  assert.equal(readRailCollapsed(storage), false);
  assert.equal(readRailCollapsed(throwingStorage), false);
});

test("formatClockTime renders zero-padded local HH:MM:SS", () => {
  assert.equal(formatClockTime(new Date(2026, 11, 11, 12, 3, 11)), "12:03:11");
  assert.equal(
    formatClockTime(new Date(2026, 0, 2, 4, 5, 6).getTime()),
    "04:05:06",
  );
});

test("formatClockTime degrades on empty or invalid input", () => {
  assert.equal(formatClockTime(null), "--:--:--");
  assert.equal(formatClockTime(undefined), "--:--:--");
  assert.equal(formatClockTime(Number.NaN), "--:--:--");
  assert.equal(formatClockTime("not-a-date"), "--:--:--");
});

test("formatRelativeTime labels recent deltas across locales and refuses future times", () => {
  const now = new Date(2026, 11, 11, 12, 0, 0).getTime();
  assert.equal(formatRelativeTime(now - 30_000, now, "zh"), "刚刚");
  assert.ok(formatRelativeTime(now - 3 * 60_000, now, "zh").includes("3"));
  assert.ok(formatRelativeTime(now - 2 * 3_600_000, now, "zh").includes("2"));
  assert.ok(
    formatRelativeTime(now - 3 * 24 * 3_600_000, now, "zh").includes("3"),
  );
  assert.equal(formatRelativeTime(now - 30_000, now, "en"), "just now");
  assert.equal(formatRelativeTime(now - 30_000, now, "ja"), "たった今");
  assert.equal(formatRelativeTime(now - 30_000, now, "de"), "gerade eben");
  assert.equal(formatRelativeTime(now + 60_000, now, "en"), "—");
  assert.equal(formatRelativeTime(null, now, "en"), "—");
});
