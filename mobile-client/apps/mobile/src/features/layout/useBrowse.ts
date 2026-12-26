import { useEffect, useState } from "react";
import * as SecureStore from "expo-secure-store";
import { browseKey, initialBrowse, parseBrowse, type Browse, type SortField } from "./browse";

let pending = Promise.resolve();

// Remember chronology, never silently hide media after reopening the app.
export function useBrowse(scope?: "timeline" | "device", field: SortField = "taken") {
  const [browse, set] = useState<Browse>({ ...initialBrowse, field });
  const [edited, setEdited] = useState(false);
  const key = scope ? "photo-fusion.browse." + scope : undefined;
  useEffect(() => {
    if (!key || edited) return;
    let live = true;
    void pending.then(() => SecureStore.getItemAsync(key)).then(value => {
      if (live && value) set({ ...parseBrowse(value), filter: "all" });
    }).catch(() => undefined);
    return () => { live = false; };
  }, [key, edited]);
  const change = (next: Browse) => {
    setEdited(true);
    set(next);
    if (key) {
      const value = browseKey({ ...next, filter: "all" });
      pending = pending.then(() => SecureStore.setItemAsync(key, value)).catch(() => undefined);
    }
  };
  return { browse, change };
}
