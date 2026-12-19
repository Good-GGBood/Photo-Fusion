import { useEffect } from "react";
import { create } from "zustand";
import * as SecureStore from "expo-secure-store";
import { layouts, type Density, type Layout } from "./geometry";

export type GridPreference = { layout: Layout; density: Density };
const initial: GridPreference = { layout: "tiles", density: 3 };
const storageKey = "photo-fusion.photo-layout";
let pending = Promise.resolve();

export function parsePreference(text: string | null): GridPreference {
  if (!text) return initial;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && "layout" in value && "density" in value) {
      const layout = layouts.find(option => option === value.layout);
      const density = value.density;
      if (layout && (density === 2 || density === 3 || density === 4)) return { layout, density };
    }
  } catch { /* Invalid device preference. */ }
  return initial;
}

export const useLayoutStore = create<{
  preference: GridPreference;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  change: (next: GridPreference) => void;
}>( (set, get) => ({
  preference: initial,
  hydrated: false,
  async hydrate() {
    if (get().hydrated) return;
    const saved = await SecureStore.getItemAsync(storageKey).catch(() => null);
    // A tap during cold start takes priority over a late read.
    if (!get().hydrated) set({ preference: parsePreference(saved), hydrated: true });
  },
  change(preference) {
    set({ preference, hydrated: true });
    pending = pending.then(() => SecureStore.setItemAsync(storageKey, JSON.stringify(preference)))
      .catch(() => undefined);
  },
}));

export function usePhotoLayout() {
  const preference = useLayoutStore(s => s.preference);
  const hydrate = useLayoutStore(s => s.hydrate);
  useEffect(() => { void hydrate(); }, [hydrate]);
  return preference;
}
