import * as SecureStore from "expo-secure-store";
import { fireEvent, waitFor } from "@testing-library/react-native";
import i18n, { changeAppLanguage, AVAILABLE_LOCALES } from "./index";
import { DEFAULT_LOCALE, normalizeAppLocale } from "./locales";
import { LOCALE_STORAGE_KEY, readAppLocale, writeAppLocale } from "./preferences";
import { useSettingsStore } from "@/stores/settings";
import { renderWithDb } from "@/test/test-utils";
import { createTestDb } from "@/db/test-db";
import { WelcomeScreen } from "@/features/fusion/WelcomeScreen";
import { SettingsScreen } from "@/features/settings/SettingsScreen";

function leaves(value: unknown, prefix = "", result: Record<string, string> = {}): Record<string, string> {
  if (!value || typeof value !== "object") return result;
  for (const [key, item] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof item === "string") result[name] = item;
    else leaves(item, name, result);
  }
  return result;
}

describe("bundled Chinese and English", () => {
  beforeEach(async () => { await SecureStore.deleteItemAsync(LOCALE_STORAGE_KEY); });
  afterEach(() => jest.restoreAllMocks());

  it("has complete matching keys and interpolation tokens in both resources", () => {
    const en = leaves(i18n.getResourceBundle("en", "translation"));
    const zh = leaves(i18n.getResourceBundle("zh-Hans", "translation"));
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en)) {
      expect(zh[key].trim()).not.toBe("");
      expect([...zh[key].matchAll(/{{(.*?)}}/g)].map(m => m[1]).sort()).toEqual([...en[key].matchAll(/{{(.*?)}}/g)].map(m => m[1]).sort());
    }
    expect(AVAILABLE_LOCALES.map(l => l.code)).toEqual(["zh-Hans", "en"]);
  });

  it("defaults an existing installation without a saved choice to Chinese", async () => {
    expect(DEFAULT_LOCALE).toBe("zh-Hans");
    useSettingsStore.setState({ locale: "en" });
    await useSettingsStore.getState().hydrateLocale();
    expect(i18n.language).toBe("zh-Hans");
    expect(i18n.t("tabs.photos")).toBe("照片");
    expect(i18n.t("backup.statusWaiting", { count: 2 })).toBe("2 项已准备上传");
  });

  it("restores an explicit English choice across hydration", async () => {
    await useSettingsStore.getState().setLocale("en");
    await changeAppLanguage("zh-Hans");
    useSettingsStore.setState({ locale: "zh-Hans" });
    await useSettingsStore.getState().hydrateLocale();
    expect(i18n.language).toBe("en");
    expect(i18n.t("settings.title")).toBe("Settings");
    expect(await SecureStore.getItemAsync(LOCALE_STORAGE_KEY)).toBe("en");
  });

  it("normalizes old/unsupported values and tolerates unreadable storage", async () => {
    expect(normalizeAppLocale("zh_Hans")).toBe("zh-Hans");
    expect(normalizeAppLocale("en-US")).toBe("en");
    expect(normalizeAppLocale("de")).toBe("zh-Hans");
    jest.mocked(SecureStore.getItemAsync).mockRejectedValueOnce(new Error("unavailable"));
    await expect(readAppLocale()).resolves.toBe("zh-Hans");
  });

  it("keeps rapid writes ordered and recovers after a failed save", async () => {
    jest.mocked(SecureStore.setItemAsync).mockRejectedValueOnce(new Error("unavailable"));
    await expect(writeAppLocale("en")).rejects.toThrow("unavailable");
    await Promise.all([writeAppLocale("en"), writeAppLocale("zh-Hans"), writeAppLocale("en")]);
    expect(await readAppLocale()).toBe("en");
  });

  it("switches the unauthenticated welcome page and persists the choice", async () => {
    const db = createTestDb();
    await useSettingsStore.getState().hydrateLocale();
    const screen = renderWithDb(<WelcomeScreen />, db.db);
    try {
      expect(screen.getByText("连接电脑相册")).toBeTruthy();
      fireEvent.press(screen.getByTestId("welcome-language-en"));
      await waitFor(() => expect(screen.getByText("Connect to your computer album")).toBeTruthy());
      await waitFor(async () => expect(await readAppLocale()).toBe("en"));
      fireEvent.press(screen.getByTestId("welcome-language-zh-Hans"));
      await waitFor(() => expect(screen.getByText("连接电脑相册")).toBeTruthy());
    } finally { screen.unmount(); db.close(); }
  });

  it("switches the settings screen in both directions without a restart", async () => {
    const db = createTestDb();
    await useSettingsStore.getState().setLocale("zh-Hans");
    const screen = renderWithDb(<SettingsScreen />, db.db);
    try {
      expect(screen.getAllByText("设置").length).toBeGreaterThan(0);
      fireEvent.press(screen.getByTestId("settings-language"));
      fireEvent.press(screen.getByTestId("language-en"));
      await waitFor(() => expect(screen.getAllByText("Settings").length).toBeGreaterThan(0));
      fireEvent.press(screen.getByTestId("settings-language"));
      fireEvent.press(screen.getByTestId("language-zh-Hans"));
      await waitFor(() => expect(screen.getAllByText("设置").length).toBeGreaterThan(0));
    } finally { screen.unmount(); db.close(); }
  });
});
