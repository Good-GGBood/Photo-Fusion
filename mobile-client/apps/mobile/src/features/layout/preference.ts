import { useEffect } from "react";
import { useTheme } from "@/theme";
import { customThemes, studioFor, type Studio } from "@/theme/palettes";
import { create } from "zustand";
import * as SecureStore from "expo-secure-store";
import { layouts, type Density, type Layout } from "./geometry";

export type GridPreference = { layout: Layout; density: Density };
export const compositions: Record<Studio, GridPreference> = {
  celadon: { layout: "tiles", density: 3 },
  apricot: { layout: "cards", density: 3 },
  tide: { layout: "justified", density: 3 },
  wisteria: { layout: "masonry", density: 2 },
};
const initial: GridPreference = { layout: "tiles", density: 3 };
const storageKey = "photo-fusion.photo-layout";
let pending = Promise.resolve();
let loading: Promise<(string | null)[]> | undefined;

async function readLayouts() {
  await pending;
  const read = (key: string) => SecureStore.getItemAsync(key).catch(() => null);
  return Promise.all([read(storageKey), ...customThemes.map(k => read(storageKey + "." + k))]);
}

export function parsePreference(text: string | null, fallback = initial): GridPreference {
  if (!text) return fallback;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && "layout" in value && "density" in value) {
      const layout = layouts.find(option => option === value.layout);
      const density = value.density;
      if (layout && (density === 2 || density === 3 || density === 4)) return { layout, density };
    }
  } catch { /* Invalid device preference. */ }
  return fallback;
}

export const useLayoutStore = create<{
  preference: GridPreference;
  studios: Partial<Record<Studio, GridPreference>>;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  change: (next: GridPreference, studio?: Studio) => void;
}>( (set, get) => ({
  preference: initial,
  studios: {},
  hydrated: false,
  async hydrate() {
    if (get().hydrated) return;
    // The timeline and picker mount together and share a single read.
    loading ??= readLayouts().finally(() => { loading = undefined; });
    const [saved, ...styles] = await loading;
    const studios = { ...compositions };
    customThemes.forEach((k, i) => { studios[k] = parsePreference(styles[i], compositions[k]); });
    // A tap during cold start wins for that theme only.
    if (!get().hydrated) set(state => ({
      preference: state.preference === initial ? parsePreference(saved) : state.preference,
      studios: { ...studios, ...state.studios }, hydrated: true,
    }));
  },
  change(preference, studio) {
    const key = studio ? storageKey + "." + studio : storageKey;
    if (studio) set(state => ({ studios: { ...state.studios, [studio]: preference } }));
    else set({ preference });
    pending = pending.then(() => SecureStore.setItemAsync(key, JSON.stringify(preference)))
      .catch(() => undefined);
  },
}));

export function usePhotoLayout() {
  const studio = studioFor(useTheme());
  const preference = useLayoutStore(s => studio ? s.studios[studio] ?? compositions[studio] : s.preference);
  const hydrate = useLayoutStore(s => s.hydrate);
  useEffect(() => { void hydrate(); }, [hydrate]);
  return { ...preference, studio };
}
