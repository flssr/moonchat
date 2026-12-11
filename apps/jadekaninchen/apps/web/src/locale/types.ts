import type { EN_DICT } from './en.js';

export type LocaleCode = 'zh' | 'en' | 'ja' | 'de';

export type DictKey = keyof typeof EN_DICT;

export type LocaleDict = Record<DictKey, string>;

export interface LanguageOption {
  code: LocaleCode;
  label: string;
  bcp47: string;
}

/**
 * Matches MondChat desktop client's `kMoonLanguages` list exactly.
 */
export const SUPPORTED_LOCALES: readonly LanguageOption[] = [
  { code: 'zh', label: '中文', bcp47: 'zh-CN' },
  { code: 'en', label: 'English', bcp47: 'en-US' },
  { code: 'ja', label: '日本語', bcp47: 'ja-JP' },
  { code: 'de', label: 'Deutsch', bcp47: 'de-DE' },
] as const;

export const BCP47_LOCALE: Record<LocaleCode, string> = {
  zh: 'zh-CN',
  en: 'en-US',
  ja: 'ja-JP',
  de: 'de-DE',
};
