import { useMemo } from "react";
import { useTableVersion } from "@/db/provider";
import type { DeviceItem } from "@/features/local/useDeviceGallery";
import { createHashLookup } from "./combine";

// Subscribe to the account index, but match the current permission snapshot
// synchronously. A page change must never paint a frame with stale matches.
export function useVerifiedHashes(items: readonly DeviceItem[], enabled = true) {
  const index = useTableVersion("local_asset");
  const lookup = useMemo(() => createHashLookup(index.db), [index]);
  return useMemo(() => lookup(enabled ? items : []), [items, enabled, lookup]);
}
