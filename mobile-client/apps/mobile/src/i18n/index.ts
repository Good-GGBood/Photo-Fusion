import { I18nManager } from "react-native";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "./locales/en";
import zh from "./locales/zh-Hans.json";
import fusionEn from "./locales/fusion-en.json";
import fusionZh from "./locales/fusion-zh-Hans.json";
import { DEFAULT_LOCALE, isRTL, normalizeAppLocale } from "./locales";

export { AVAILABLE_LOCALES, isRTL } from "./locales";

/**
 * Both languages are bundled for offline switching. Chinese is the default;
 * an explicitly saved English choice is restored before screens are mounted.
 */
export const defaultNS = "translation";

if (!i18n.isInitialized) {
  // eslint-disable-next-line import/no-named-as-default-member
  void i18n.use(initReactI18next).init({
    resources: { en: { translation: { ...en, fusion: fusionEn } }, "zh-Hans": { translation: { ...zh, fusion: fusionZh } } },
    lng: DEFAULT_LOCALE,
    supportedLngs: ["zh-Hans", "en"],
    load: "currentOnly",
    fallbackLng: "en",
    defaultNS,
    interpolation: { escapeValue: false },
    returnNull: false,
  });
}

/**
 * Switch the active UI language and align the RTL layout direction. RTL takes
 * effect fully after an app reload (I18nManager), but the flag is set eagerly so
 * new mounts lay out correctly.
 */
export async function changeAppLanguage(code: string): Promise<void> {
  // eslint-disable-next-line import/no-named-as-default-member
  await i18n.changeLanguage(normalizeAppLocale(code));
  const rtl = isRTL(code);
  if (I18nManager.isRTL !== rtl) {
    try {
      I18nManager.allowRTL(rtl);
      I18nManager.forceRTL(rtl);
    } catch {
      // no-op in environments without the native module (e.g. tests)
    }
  }
}

export default i18n;
