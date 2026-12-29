import { useMemo } from "react";
import { useReactiveQuery } from "@/db/provider";
import type { DeviceItem } from "@/features/local/useDeviceGallery";
import { verifiedHashes } from "./combine";

// Subscribe to the account index, but match the current permission snapshot
// synchronously. A page change must never paint a frame with stale matches.
export function useVerifiedHashes(items: readonly DeviceItem[], enabled = true) {
  const index = useReactiveQuery(db => ({ db }), [], ["local_asset"]);
  return useMemo(() => verifiedHashes(index.db, enabled ? items : []), [items, enabled, index]);
}
