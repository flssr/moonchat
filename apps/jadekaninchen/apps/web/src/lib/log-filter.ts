/**
 * Pure helpers behind the S4 logs drawer: level counts, keyword filtering, a
 * content fingerprint used as the React key (the daemon returns no row id),
 * secret redaction, line formatting and `.log` export text.
 */

import type { LogEntry } from "../types.js";

export type LogLevelFilter = "all" | "debug" | "info" | "warn" | "error";

/** Segmented-filter order shown in the drawer toolbar. */
export const LOG_FILTER_LEVELS: readonly LogLevelFilter[] = [
  "all",
  "error",
  "warn",
  "info",
  "debug",
];

export type LogLevelCounts = Record<LogLevelFilter, number>;

export function countLogLevels(entries: readonly LogEntry[]): LogLevelCounts {
  const counts: LogLevelCounts = {
    all: entries.length,
    error: 0,
    warn: 0,
    info: 0,
    debug: 0,
  };
  for (const entry of entries) counts[entry.level] += 1;
  return counts;
}

export interface KeyedLogEntry {
  /** Stable React key for this snapshot row. */
  key: string;
  entry: LogEntry;
}

/**
 * `/api/logs` has no incrementing id. The fingerprint covers every rendered
 * field; identical entries (same millisecond, scope and text) get a `#n`
 * occurrence suffix so React keys stay unique without any randomness.
 */
export function logFingerprint(entry: LogEntry): string {
  return [
    entry.ts,
    entry.level,
    entry.scope,
    entry.accountId ?? "",
    entry.message,
  ].join("|");
}

export function assignLogKeys(entries: readonly LogEntry[]): KeyedLogEntry[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const base = logFingerprint(entry);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return { key: occurrence === 0 ? base : `${base}#${occurrence}`, entry };
  });
}

export interface LogFilter {
  level?: LogLevelFilter;
  keyword?: string;
}

export function matchesLogEntry(entry: LogEntry, filter: LogFilter): boolean {
  const level = filter.level ?? "all";
  if (level !== "all" && entry.level !== level) return false;
  const query = (filter.keyword ?? "").trim().toLowerCase();
  if (!query) return true;
  const haystack =
    `${entry.level} ${entry.scope} ${entry.accountId ?? ""} ${entry.message}`.toLowerCase();
  return haystack.includes(query);
}

export function filterKeyedLogs(
  entries: readonly KeyedLogEntry[],
  filter: LogFilter,
): KeyedLogEntry[] {
  return entries.filter((item) => matchesLogEntry(item.entry, filter));
}

const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replacement: string }> =
  [
    { pattern: /(\bbearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, replacement: "$1***" },
    { pattern: /\bsk-[A-Za-z0-9_-]{6,}/g, replacement: "sk-***" },
    {
      pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      replacement: "eyJ***",
    },
    // key=value / "key": "value" pairs for credentials and auth headers
    {
      pattern:
        /(\b(?:account[_-]?key|llm[a-z]*[_-]?key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|passwd|password|authorization|x-jk-token)\b["']?\s*[:=]\s*["']?)[^\s"',;}\]]+/gi,
      replacement: "$1***",
    },
  ];

/** Masks credential-looking values before anything reaches the DOM or export. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function formatLogTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return ts;
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(
    date.getMilliseconds(),
    3,
  )}`;
}

export function formatLogLine(entry: LogEntry): string {
  const scope = entry.accountId
    ? `${entry.scope}:${entry.accountId}`
    : entry.scope;
  return redactSecrets(
    `[${entry.ts}] [${entry.level.toUpperCase()}] [${scope}] ${entry.message}`,
  );
}

/** Export text for exactly the rows currently visible in the drawer. */
export function buildLogExport(entries: readonly LogEntry[]): string {
  if (entries.length === 0) return "";
  return `${entries.map(formatLogLine).join("\n")}\n`;
}

/** Client-side page size: keeps at most this many rows mounted at once. */
export const LOG_PAGE_SIZE = 80;

export interface LogPage<T> {
  /** Newest `limit` rows, ascending, i.e. what the DOM renders. */
  shown: T[];
  /** Older rows behind the “show earlier” control. */
  hidden: number;
}

/**
 * The API caps a response at 200 rows; paging the newest slice keeps the row
 * count (and layout cost) bounded even when every row is expanded.
 */
export function pageLogEntries<T>(
  entries: readonly T[],
  limit: number,
): LogPage<T> {
  const size = Math.max(1, Math.floor(limit));
  const start = Math.max(0, entries.length - size);
  return { shown: entries.slice(start), hidden: start };
}

export interface LogsDrawerState {
  open: boolean;
  /** Level applied when `presetSeq` changes (deep links from the error surfaces). */
  levelPreset: LogLevelFilter;
  presetSeq: number;
  accountFilter: string;
}

export const INITIAL_LOGS_DRAWER_STATE: LogsDrawerState = {
  open: false,
  levelPreset: "all",
  presetSeq: 0,
  accountFilter: "",
};

/** `Ctrl/⌘J` and the rail entry toggle without touching the last filters. */
export function toggleLogsDrawer(state: LogsDrawerState): LogsDrawerState {
  return { ...state, open: !state.open };
}

export function closeLogsDrawer(state: LogsDrawerState): LogsDrawerState {
  return { ...state, open: false };
}

/** Every "View logs" entry opens with the error level and the current account. */
export function openLogsDrawerForError(
  state: LogsDrawerState,
  accountId: string,
): LogsDrawerState {
  return {
    open: true,
    levelPreset: "error",
    presetSeq: state.presetSeq + 1,
    accountFilter: accountId,
  };
}
