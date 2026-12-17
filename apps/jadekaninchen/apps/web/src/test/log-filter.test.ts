import assert from "node:assert/strict";
import test from "node:test";
import {
  assignLogKeys,
  buildLogExport,
  closeLogsDrawer,
  countLogLevels,
  filterKeyedLogs,
  formatLogLine,
  INITIAL_LOGS_DRAWER_STATE,
  logFingerprint,
  matchesLogEntry,
  openLogsDrawerForError,
  pageLogEntries,
  redactSecrets,
  toggleLogsDrawer,
} from "../lib/log-filter.ts";
import type { LogEntry } from "../types.ts";

function entry(overrides: Partial<LogEntry> = {}): LogEntry {
  return {
    ts: "2026-12-11T03:04:05.678Z",
    level: "info",
    scope: "account-manager",
    message: "account started",
    ...overrides,
  };
}

test("countLogLevels counts every level plus the total", () => {
  const counts = countLogLevels([
    entry({ level: "error" }),
    entry({ level: "warn" }),
    entry({ level: "warn" }),
    entry({ level: "info" }),
    entry({ level: "debug" }),
  ]);
  assert.deepEqual(counts, { all: 5, error: 1, warn: 2, info: 1, debug: 1 });
  assert.deepEqual(countLogLevels([]), {
    all: 0,
    error: 0,
    warn: 0,
    info: 0,
    debug: 0,
  });
});

test("assignLogKeys keeps same-millisecond duplicates unique and deterministic", () => {
  const duplicate = entry({ ts: "2026-12-11T03:04:05.678Z", message: "tick" });
  const rows = assignLogKeys([
    duplicate,
    duplicate,
    duplicate,
    entry({ message: "other" }),
  ]);
  assert.equal(rows.length, 4);
  const keys = rows.map((row) => row.key);
  assert.equal(new Set(keys).size, 4);
  assert.equal(keys[0], logFingerprint(duplicate));
  assert.equal(keys[1], `${logFingerprint(duplicate)}#1`);
  assert.equal(keys[2], `${logFingerprint(duplicate)}#2`);
  // A repeated poll of the same payload produces the same keys (memo-friendly).
  assert.deepEqual(
    assignLogKeys([
      duplicate,
      duplicate,
      duplicate,
      entry({ message: "other" }),
    ]).map((r) => r.key),
    keys,
  );
});

test("logFingerprint changes when any rendered field changes", () => {
  const base = entry();
  const variants = [
    entry({ ts: "2026-12-11T03:04:05.679Z" }),
    entry({ level: "warn" }),
    entry({ scope: "transport" }),
    entry({ accountId: "acc-1" }),
    entry({ message: "account stopped" }),
  ];
  const seen = new Set([logFingerprint(base), ...variants.map(logFingerprint)]);
  assert.equal(seen.size, variants.length + 1);
});

test("level and keyword filters combine", () => {
  const rows = [
    entry({
      level: "error",
      scope: "transport",
      message: "dispatch websocket closed",
    }),
    entry({ level: "error", scope: "account-manager", message: "auth failed" }),
    entry({ level: "info", scope: "transport", message: "dispatch connected" }),
    entry({ accountId: "acc-9", level: "warn", message: "slow turn" }),
  ];
  assert.equal(
    rows.filter((row) => matchesLogEntry(row, { level: "error" })).length,
    2,
  );
  assert.equal(
    rows.filter((row) => matchesLogEntry(row, { keyword: "DISPATCH" })).length,
    2,
  );
  assert.equal(
    rows.filter((row) =>
      matchesLogEntry(row, { level: "error", keyword: "dispatch" }),
    ).length,
    1,
  );
  assert.equal(
    rows.filter((row) => matchesLogEntry(row, { keyword: "acc-9" })).length,
    1,
  );
  assert.equal(
    rows.filter((row) => matchesLogEntry(row, { level: "all" })).length,
    4,
  );
});

test("filterKeyedLogs keeps the stable keys of matching rows", () => {
  const rows = assignLogKeys([
    entry({ level: "error", message: "boom" }),
    entry({ level: "info", message: "ok" }),
  ]);
  const visible = filterKeyedLogs(rows, { level: "error" });
  assert.equal(visible.length, 1);
  assert.equal(visible[0].key, rows[0].key);
  assert.equal(visible[0].entry.message, "boom");
});

test("redactSecrets masks credential-like values", () => {
  assert.equal(
    redactSecrets("account_key=abc123 tail"),
    "account_key=*** tail",
  );
  assert.equal(
    redactSecrets('"llmApiKey": "sk-live-abcdef123456"'),
    '"llmApiKey": "***"',
  );
  assert.equal(
    redactSecrets("Authorization: Bearer header.payload.value"),
    "Authorization: *** ***",
  );
  assert.equal(
    redactSecrets("x-jk-token: super-secret-token"),
    "x-jk-token: ***",
  );
  assert.equal(
    redactSecrets("prefix sk-abcdef123456 suffix"),
    "prefix sk-*** suffix",
  );
  assert.equal(redactSecrets("no secrets here"), "no secrets here");
});

test("formatLogLine redacts and keeps scope/account layout", () => {
  const line = formatLogLine(
    entry({
      level: "warn",
      accountId: "acc-1",
      scope: "transport",
      message: "retrying with token=abcd1234",
    }),
  );
  assert.equal(
    line,
    "[2026-12-11T03:04:05.678Z] [WARN] [transport:acc-1] retrying with token=***",
  );
});

test("buildLogExport emits only the rows it is given", () => {
  const exported = buildLogExport([
    entry({ level: "error", message: "boom" }),
    entry({ level: "info", message: "ok" }),
  ]);
  assert.equal(exported.split("\n").length, 3);
  assert.match(exported, /\[ERROR\]/);
  assert.match(exported, /\[INFO\]/);
  assert.equal(buildLogExport([]), "");
});

test("drawer state toggles open and closed without losing filters", () => {
  const opened = toggleLogsDrawer(INITIAL_LOGS_DRAWER_STATE);
  assert.equal(opened.open, true);
  assert.equal(opened.levelPreset, "all");
  const filtered = {
    ...opened,
    accountFilter: "acc-1",
    levelPreset: "warn" as const,
  };
  const closed = toggleLogsDrawer(filtered);
  assert.equal(closed.open, false);
  assert.equal(closed.accountFilter, "acc-1");
  assert.equal(closeLogsDrawer(opened).open, false);
});

test("pageLogEntries keeps the newest page and reports hidden rows", () => {
  const rows = Array.from({ length: 200 }, (_, index) => `row-${index}`);
  const first = pageLogEntries(rows, 80);
  assert.equal(first.shown.length, 80);
  assert.equal(first.hidden, 120);
  assert.equal(first.shown[0], "row-120");
  assert.equal(first.shown[79], "row-199");
  assert.deepEqual(pageLogEntries(rows, 500), { shown: rows, hidden: 0 });
  assert.deepEqual(pageLogEntries([], 80), { shown: [], hidden: 0 });
  assert.equal(pageLogEntries(rows, 0).shown.length, 1);
});

test("error deep link opens with error level and the current account", () => {
  const first = openLogsDrawerForError(INITIAL_LOGS_DRAWER_STATE, "acc-7");
  assert.deepEqual(first, {
    open: true,
    levelPreset: "error",
    presetSeq: 1,
    accountFilter: "acc-7",
  });
  const second = openLogsDrawerForError({ ...first, open: false }, "acc-8");
  assert.equal(second.open, true);
  assert.equal(second.presetSeq, 2);
  assert.equal(second.accountFilter, "acc-8");
});
