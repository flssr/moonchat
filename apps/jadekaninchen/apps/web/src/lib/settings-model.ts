/**
 * Pure model for the settings view: draft <-> server config comparison, the
 * common IANA timezone list, human-readable duration formatting and validation.
 * No DOM, no React, so every rule is testable without a renderer.
 */

import { formatDurationByLocale, normalizeLocale } from "../locale/format.ts";
import type { DictKey, LocaleCode } from "../locale/types.ts";
import type { GlobalConfig } from "../types.ts";

export type SettingsTab = "general" | "desktop" | "runtime" | "cost";
export type SettingsField =
  | "timezone"
  | "language"
  | "defaultApiBase"
  | "workspaceRoot"
  | "debounceMs"
  | "chunkPauseMs"
  | "backlogThresholdMs";

export interface SettingsDraft {
  timezone: string;
  language: string;
  defaultApiBase: string;
  workspaceRoot: string;
  debounceMs: number;
  chunkPauseMs: number;
  backlogThresholdMs: number;
}

export interface SettingsPayload {
  timezone: string;
  language: string;
  defaultApiBase: string;
  workspaceRoot: string;
  debounceMs: number;
  chunkPauseMs: number;
  backlogThresholdMs: number;
}

export interface SettingsFieldError {
  field: SettingsField;
  messageKey: DictKey;
}

/** The four tabs in display order; also the roving-tabindex order. */
export const SETTINGS_TABS: readonly SettingsTab[] = [
  "general",
  "desktop",
  "runtime",
  "cost",
];

export const TIMEZONE_PRESETS = [
  "Asia/Shanghai",
  "UTC",
  "America/New_York",
  "Europe/London",
  "Asia/Tokyo",
] as const;

/** Select value that reveals the free-form timezone input. */
export const CUSTOM_TIMEZONE = "__custom__";

export const BACKLOG_MIN_MS = 60_000;

const DEFAULTS: SettingsDraft = {
  timezone: "Asia/Shanghai",
  language: "en",
  defaultApiBase: "https://api.mondchat.com",
  workspaceRoot: "",
  debounceMs: 3000,
  chunkPauseMs: 400,
  backlogThresholdMs: 30 * 60 * 1000,
};

export function draftFromConfig(
  config: GlobalConfig | null | undefined,
  fallbackLocale: LocaleCode = "en",
): SettingsDraft {
  const normalizedLanguage =
    normalizeLocale(config?.language) ?? fallbackLocale;
  return {
    timezone: config?.timezone || DEFAULTS.timezone,
    language: normalizedLanguage,
    defaultApiBase: config?.defaultApiBase || DEFAULTS.defaultApiBase,
    workspaceRoot: config?.workspaceRoot ?? "",
    debounceMs: config?.debounceMs ?? DEFAULTS.debounceMs,
    chunkPauseMs: config?.chunkPauseMs ?? DEFAULTS.chunkPauseMs,
    backlogThresholdMs:
      config?.backlogThresholdMs ?? DEFAULTS.backlogThresholdMs,
  };
}

function text(value: string | undefined | null): string {
  return (value ?? "").trim();
}

function sameNumber(left: number, right: number): boolean {
  return Number(left) === Number(right);
}

function generalDirty(draft: SettingsDraft, base: SettingsDraft): boolean {
  return (
    text(draft.timezone) !== text(base.timezone) ||
    draft.language !== base.language ||
    text(draft.defaultApiBase) !== text(base.defaultApiBase) ||
    text(draft.workspaceRoot) !== text(base.workspaceRoot)
  );
}

function runtimeDirty(draft: SettingsDraft, base: SettingsDraft): boolean {
  return (
    !sameNumber(draft.debounceMs, base.debounceMs) ||
    !sameNumber(draft.chunkPauseMs, base.chunkPauseMs) ||
    !sameNumber(draft.backlogThresholdMs, base.backlogThresholdMs)
  );
}

/**
 * A draft is dirty only against known server truth. While the first config is
 * still loading there is nothing to compare, so the sticky bar stays hidden.
 */
export function isSettingsDirty(
  draft: SettingsDraft,
  config: GlobalConfig | null | undefined,
  fallbackLocale: LocaleCode = "en",
): boolean {
  if (!config) return false;
  const base = draftFromConfig(config, fallbackLocale);
  return generalDirty(draft, base) || runtimeDirty(draft, base);
}

/** Per-tab dirty marker: desktop and cost tabs never edit the saved config. */
export function isSettingsTabDirty(
  draft: SettingsDraft,
  config: GlobalConfig | null | undefined,
  tab: SettingsTab,
  fallbackLocale: LocaleCode = "en",
): boolean {
  if (!config) return false;
  const base = draftFromConfig(config, fallbackLocale);
  if (tab === "general") return generalDirty(draft, base);
  if (tab === "runtime") return runtimeDirty(draft, base);
  return false;
}

export function buildConfigPayload(draft: SettingsDraft): SettingsPayload {
  return {
    timezone: text(draft.timezone),
    language: normalizeLocale(draft.language) ?? "en",
    defaultApiBase: text(draft.defaultApiBase),
    workspaceRoot: text(draft.workspaceRoot),
    debounceMs: Number(draft.debounceMs),
    chunkPauseMs: Number(draft.chunkPauseMs),
    backlogThresholdMs: Number(draft.backlogThresholdMs),
  };
}

export function isValidTimezone(value: string): boolean {
  const zone = text(value);
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function isPresetTimezone(value: string): boolean {
  return (TIMEZONE_PRESETS as readonly string[]).includes(text(value));
}

/** Select value for the current timezone, falling back to the custom option. */
export function timezoneSelectValue(value: string): string {
  const zone = text(value);
  return isPresetTimezone(zone) ? zone : CUSTOM_TIMEZONE;
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    return new URL(value).host.length > 0;
  } catch {
    return false;
  }
}

/** Ordered by visual order so the view can focus the first invalid field. */
export function settingsErrors(draft: SettingsDraft): SettingsFieldError[] {
  const errors: SettingsFieldError[] = [];
  if (!isValidTimezone(draft.timezone)) {
    errors.push({ field: "timezone", messageKey: "settingsErrTimezone" });
  }
  if (!isHttpUrl(text(draft.defaultApiBase))) {
    errors.push({ field: "defaultApiBase", messageKey: "settingsErrApiBase" });
  }
  if (!Number.isFinite(draft.debounceMs) || draft.debounceMs < 0) {
    errors.push({ field: "debounceMs", messageKey: "settingsErrDuration" });
  }
  if (!Number.isFinite(draft.chunkPauseMs) || draft.chunkPauseMs < 0) {
    errors.push({ field: "chunkPauseMs", messageKey: "settingsErrDuration" });
  }
  if (
    !Number.isFinite(draft.backlogThresholdMs) ||
    draft.backlogThresholdMs < BACKLOG_MIN_MS
  ) {
    errors.push({
      field: "backlogThresholdMs",
      messageKey: "settingsErrBacklog",
    });
  }
  return errors;
}

/**
 * Formats millisecond durations into concise locale-aware units across zh/en/ja/de.
 * Example (en): 3000 -> "3 s", 400 -> "0.4 s", 1800000 -> "30 min".
 */
export function formatDurationHuman(
  ms: number,
  locale: LocaleCode = "en",
): string {
  return formatDurationByLocale(ms, locale);
}

/** 0–100 percentage, clamped; used by the read-only cost bars. */
export function usagePercent(used: number, cap: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(cap) || cap <= 0) return 0;
  return Math.max(0, Math.min(100, (used / cap) * 100));
}
