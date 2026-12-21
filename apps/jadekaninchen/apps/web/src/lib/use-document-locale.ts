import { useEffect } from "react";
import { BCP47_LOCALE, type LocaleCode } from "../locale/index.ts";

/** Mirrors the active UI locale and localized title onto the root document. */
export function useDocumentLocale(locale: LocaleCode, title: string): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = BCP47_LOCALE[locale];
    document.title = title;
  }, [locale, title]);
}
