import { DE_DICT } from "./de.ts";
import { EN_DICT } from "./en.ts";
import { JA_DICT } from "./ja.ts";
import type { DictKey, LocaleCode, LocaleDict } from "./types.ts";
import { ZH_DICT } from "./zh.ts";

export * from "./types.ts";
export * from "./format.ts";

export const DICTS: Record<LocaleCode, LocaleDict> = {
  zh: ZH_DICT,
  en: EN_DICT,
  ja: JA_DICT,
  de: DE_DICT,
};

export interface TranslatorOptions {
  isDev?: boolean;
  onMissingKey?: (key: string, locale: LocaleCode) => void;
}

function detectDevMode(): boolean {
  const metaEnv = (import.meta as { env?: { DEV?: boolean } }).env;
  if (typeof metaEnv?.DEV === "boolean") return metaEnv.DEV;
  if (typeof process !== "undefined" && process.env?.NODE_ENV) {
    return process.env.NODE_ENV !== "production";
  }
  return false;
}

export function createTranslator(
  locale: LocaleCode,
  options: TranslatorOptions = {},
) {
  const dict = DICTS[locale] ?? DICTS.en;
  const isDev = options.isDev ?? detectDevMode();
  const warned = new Set<string>();

  return (key: DictKey, values?: Record<string, string | number>): string => {
    const keyStr = String(key);
    let raw: string | undefined = dict[key];

    if (raw === undefined) {
      if (isDev && !warned.has(keyStr)) {
        warned.add(keyStr);
        options.onMissingKey?.(keyStr, locale);
        console.warn(
          `[i18n] Missing translation key "${keyStr}" for locale "${locale}"`,
        );
      }
      raw = DICTS.en[key] ?? keyStr;
    }

    if (!values) return raw;
    return raw.replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ""));
  };
}
