import type { AppDatabase } from "./types";

// Access changes must stop native transfers immediately, independently of the
// throttled visual live-query hub. The listeners own their cleanup per upload.
const listeners = new WeakMap<AppDatabase, Set<() => void>>();
export function watchAccess(db: AppDatabase, listener: () => void): () => void {
  let set = listeners.get(db);
  if (!set) {
    set = new Set();
    listeners.set(db, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}
export function accessChanged(db: AppDatabase): void {
  for (const listener of listeners.get(db) ?? []) listener();
}
