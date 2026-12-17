import { BCP47_LOCALE, SUPPORTED_LOCALES, type LocaleCode } from "./types.ts";

export function normalizeLocale(raw?: string | null): LocaleCode | null {
  const clean = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (!clean) return null;
  const primary = clean.split(/[-_]/)[0];
  if (
    primary === "zh" ||
    primary === "en" ||
    primary === "ja" ||
    primary === "de"
  ) {
    return primary;
  }
  return null;
}

export function detectSystemLocales(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  return navigator.language ? [navigator.language] : [];
}

/**
 * Resolves the effective UI locale with strict priority:
 * user explicit selection > system language list > English ('en') fallback.
 */
export function resolveLocale(options: {
  userChoice?: string | null;
  systemLocales?: readonly string[] | string | null;
}): LocaleCode {
  const fromUser = normalizeLocale(options.userChoice);
  if (fromUser) return fromUser;

  const sysList = Array.isArray(options.systemLocales)
    ? options.systemLocales
    : typeof options.systemLocales === "string"
      ? [options.systemLocales]
      : [];

  for (const candidate of sysList) {
    const matched = normalizeLocale(candidate);
    if (matched) return matched;
  }
  return "en";
}

export function getLanguageLabel(code: LocaleCode): string {
  return SUPPORTED_LOCALES.find((item) => item.code === code)?.label ?? code;
}

export function formatNumber(value: number, locale: LocaleCode): string {
  if (!Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat(BCP47_LOCALE[locale]).format(value);
  } catch {
    return String(value);
  }
}

export function formatDecimal(
  value: number,
  locale: LocaleCode,
  maxFractionDigits = 1,
): string {
  if (!Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat(BCP47_LOCALE[locale], {
      maximumFractionDigits: maxFractionDigits,
    }).format(value);
  } catch {
    return String(Math.round(value * 10) / 10);
  }
}

export function formatCurrencyUsd(
  value: number,
  locale: LocaleCode,
  fractionDigits = 2,
): string {
  if (!Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat(BCP47_LOCALE[locale], {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(value);
  } catch {
    return `$${value.toFixed(fractionDigits)}`;
  }
}

export function formatDateTime(
  ts: string | number | Date | null | undefined,
  locale: LocaleCode,
): string {
  if (ts === null || ts === undefined || ts === "") return "—";
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(BCP47_LOCALE[locale], {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(d);
  } catch {
    return d.toISOString();
  }
}

export function formatShortDate(
  ts: string | number | Date | null | undefined,
  locale: LocaleCode,
): string {
  if (ts === null || ts === undefined || ts === "") return "—";
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(BCP47_LOCALE[locale], {
      dateStyle: "medium",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

export function formatShortClock(
  ts: string | number | Date | null | undefined,
  locale: LocaleCode,
): string {
  if (ts === null || ts === undefined || ts === "") return "—";
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(BCP47_LOCALE[locale], {
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(11, 16);
  }
}

export function formatList(
  items: readonly string[],
  locale: LocaleCode,
): string {
  if (items.length === 0) return "";
  try {
    return new Intl.ListFormat(BCP47_LOCALE[locale], {
      style: "short",
      type: "conjunction",
    }).format(items);
  } catch {
    return items.join(", ");
  }
}

const DURATION_UNITS: Record<
  LocaleCode,
  { second: string; minute: string; hour: string; day: string }
> = {
  zh: { second: "秒", minute: "分钟", hour: "小时", day: "天" },
  en: { second: "s", minute: "min", hour: "h", day: "d" },
  ja: { second: "秒", minute: "分", hour: "時間", day: "日" },
  de: { second: "Sek.", minute: "Min.", hour: "Std.", day: "T." },
};

const JUST_NOW_LABEL: Record<LocaleCode, string> = {
  zh: "刚刚",
  en: "just now",
  ja: "たった今",
  de: "gerade eben",
};

export function formatRelativeTimeByLocale(
  ts: string | number | Date | null | undefined,
  locale: LocaleCode,
  now: number = Date.now(),
): string {
  if (ts === null || ts === undefined || ts === "") return "—";
  const date = ts instanceof Date ? ts : new Date(ts);
  const deltaMs = now - date.getTime();
  if (Number.isNaN(deltaMs) || deltaMs < 0) return "—";

  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 1) return JUST_NOW_LABEL[locale] ?? JUST_NOW_LABEL.en;

  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days >= 7) {
    return formatShortDate(date, locale);
  }

  try {
    const rtf = new Intl.RelativeTimeFormat(BCP47_LOCALE[locale], {
      numeric: "always",
    });
    if (minutes < 60) return rtf.format(-minutes, "minute");
    if (hours < 24) return rtf.format(-hours, "hour");
    return rtf.format(-days, "day");
  } catch {
    if (minutes < 60) return `${minutes} min ago`;
    if (hours < 24) return `${hours} h ago`;
    return `${days} d ago`;
  }
}

export function formatDurationByLocale(
  ms: number,
  locale: LocaleCode = "en",
): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const units = DURATION_UNITS[locale] ?? DURATION_UNITS.en;
  const join = (n: number, unit: string) =>
    `${formatDecimal(n, locale, 1)} ${unit}`;
  if (ms === 0) return join(0, units.second);
  if (ms < 60_000) return join(ms / 1000, units.second);
  if (ms < 3_600_000) return join(ms / 60_000, units.minute);
  if (ms < 86_400_000) return join(ms / 3_600_000, units.hour);
  return join(ms / 86_400_000, units.day);
}
