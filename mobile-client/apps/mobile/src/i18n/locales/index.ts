/** Only languages with bundled, complete UI resources are offered. */
export type AppLocale = "zh-Hans" | "en";
export type LocaleMeta = { code: AppLocale; label: string };
export const DEFAULT_LOCALE: AppLocale = "zh-Hans";
export const AVAILABLE_LOCALES: LocaleMeta[] = [
  { code: "zh-Hans", label: "简体中文" },
  { code: "en", label: "English" },
];
export function normalizeAppLocale(code: string | null | undefined): AppLocale {
  return /^en(?:[-_]|$)/i.test(code ?? "") ? "en" : DEFAULT_LOCALE;
}
/** Both bundled languages use left-to-right layout. */
export function isRTL(_code: string): boolean { return false; }
