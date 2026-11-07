import * as SecureStore from "expo-secure-store";
import { DEFAULT_LOCALE, normalizeAppLocale, type AppLocale } from "./locales";

export const LOCALE_STORAGE_KEY = "photo-fusion.locale";
let pendingWrite: Promise<void> = Promise.resolve();

export async function readAppLocale(): Promise<AppLocale> {
  try { return normalizeAppLocale(await SecureStore.getItemAsync(LOCALE_STORAGE_KEY)); }
  catch { return DEFAULT_LOCALE; }
}

/** Serialize writes so quick language changes cannot persist in reverse order. */
export function writeAppLocale(locale: AppLocale): Promise<void> {
  const write = pendingWrite.catch(() => undefined).then(() => SecureStore.setItemAsync(LOCALE_STORAGE_KEY, locale));
  pendingWrite = write;
  return write;
}
