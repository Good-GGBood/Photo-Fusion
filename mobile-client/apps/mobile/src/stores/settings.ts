import { create } from "zustand";
import { serverStorage } from "@/lib/tokenStorage";
import { changeAppLanguage } from "@/i18n";
import { DEFAULT_LOCALE, normalizeAppLocale, type AppLocale } from "@/i18n/locales";
import { readAppLocale, writeAppLocale } from "@/i18n/preferences";

import * as SecureStore from "expo-secure-store";
import { readThemeChoice, type ThemePreference } from "@/theme/palettes";
export type { ThemePreference } from "@/theme/palettes";

const themeKey = "photo-fusion.theme";
let themeWrite = Promise.resolve();

/**
 * App settings (client state, not synced). The self-hosted server URL lives
 * here so the login screen can set it before any authenticated request. Kept
 * deliberately small. Server address and UI language persist independently of
 * account tokens. The theme is also device-local.
 */
/** Default thumbnail-cache byte cap (2 GB), mirrored from sync/thumbs. */
export const DEFAULT_THUMB_CAP_BYTES = 2 * 1024 * 1024 * 1024;

type SettingsState = {
  /** Bare server origin, no trailing slash, no `/api` (e.g. https://demo.librephotos.com). */
  serverUrl: string | null;
  theme: ThemePreference;
  /** One of the two bundled UI languages. */
  locale: AppLocale;
  /** LRU cap for the on-device thumbnail cache (doc 01 / thumb_cache). */
  thumbCapBytes: number;
  setServerUrl: (url: string) => void;
  /** Restore the persisted server URL. Must complete before any sync runs. */
  hydrateServerUrl: () => Promise<string | null>;
  setTheme: (theme: ThemePreference) => void;
  hydrateTheme: () => Promise<void>;
  themeReady: boolean;
  setLocale: (locale: string) => Promise<void>;
  hydrateLocale: () => Promise<void>;
  setThumbCapBytes: (bytes: number) => void;
};

/** Normalize a user-typed server URL: trim, add https:// if missing, drop trailing slashes. */
export function normalizeServerUrl(raw: string): string {
  let url = raw.trim();
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url.replace(/\/+$/, "");
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  serverUrl: null,
  theme: "system",
  locale: DEFAULT_LOCALE,
  thumbCapBytes: DEFAULT_THUMB_CAP_BYTES,
  setServerUrl: url => {
    const normalized = normalizeServerUrl(url);
    set({ serverUrl: normalized });
    // Fire-and-forget: the in-memory value is what this session uses; the write
    // only has to win before the next cold start.
    void serverStorage.set(normalized);
  },
  async hydrateServerUrl() {
    const stored = await serverStorage.get();
    if (stored) set({ serverUrl: stored });
    return stored;
  },
  themeReady: false,
  setTheme(theme) {
    set({ theme, themeReady: true });
    themeWrite = themeWrite.then(() => SecureStore.setItemAsync(themeKey, theme)).catch(() => undefined);
  },
  async hydrateTheme() {
    if (get().themeReady) return;
    const saved = await SecureStore.getItemAsync(themeKey).catch(() => null);
    if (!get().themeReady) set({ theme: readThemeChoice(saved), themeReady: true });
  },
  async setLocale(code) {
    const locale = normalizeAppLocale(code);
    set({ locale });
    const write = writeAppLocale(locale);
    await changeAppLanguage(locale);
    await write;
  },
  async hydrateLocale() {
    const locale = await readAppLocale();
    set({ locale });
    await changeAppLanguage(locale);
  },
  setThumbCapBytes: bytes => set({ thumbCapBytes: bytes }),
}));
