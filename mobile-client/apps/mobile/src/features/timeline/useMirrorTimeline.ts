import { useCallback, useEffect, useMemo, useState } from "react";
import { browseKey, initialBrowse } from "@/features/layout/browse";
import { useDeviceGallery } from "@/features/local/useDeviceGallery";
import { useSource } from "@/features/local/SourceSwitch";
import { combine, nextReaders } from "./combine";
import { useVerifiedHashes } from "./useVerifiedHashes";
import { useTableVersion } from "@/db/provider";
import { computerPage, PAGE, type ComputerPage } from "./computerPage";
export { rowToItem } from "./computerPage";

type Snapshot = { version: ReturnType<typeof useTableVersion>; key: string; page: ComputerPage };

export function useMirrorTimeline(browse = initialBrowse, reset: () => void, holding = false) {
  const key = browseKey(browse);
  const source = useSource();
  const scope = source?.scope ?? "library";
  const version = useTableVersion("remote_photo");
  const [window, saveWindow] = useState<Snapshot>();
  const device = useDeviceGallery(undefined, false, false, reset, browse, !!source && browse.filter !== "favorite", holding);
  // Appending is a single keyset read. A changed mirror or sort invalidates
  // the cursor, so rebuild the visible prefix only on those changes.
  const page = useMemo(() => {
    if (window?.key === key && window.version === version) return window.page;
    const limit = window?.key === key ? Math.max(PAGE, window.page.items.length) : PAGE;
    return computerPage(version.db, browse, undefined, limit);
  }, [version, window, key, browse]);
  const computer = page.items;
  const phone = device.items;
  const together = scope === "both" && browse.filter !== "favorite";
  const hashes = useVerifiedHashes(phone, together);
  const remoteMore = !!page.cursor;
  const combined = useMemo(() => together
    ? combine(computer, phone, hashes, { ascending: browse.ascending, remoteMore, phoneMore: device.more })
    : computer, [together, computer, phone, hashes, browse.ascending, remoteMore, device.more]);
  const items = scope === "phone" ? phone : combined;
  const { next, more } = device;
  const loadMore = useCallback(() => {
    const readers = nextReaders(
      scope !== "phone" && page.cursor ? computer.at(-1) : undefined,
      scope !== "library" && more ? phone.at(-1) : undefined,
      browse.ascending,
    );
    if (readers.phone || (scope !== "library" && more && !phone.length)) next();
    if (readers.remote) {
      saveWindow({ key, version, page: computerPage(version.db, browse, page) });
    }
  }, [scope, more, next, page, version, browse, key, computer, phone]);
  const hasMore = (scope !== "library" && more) || (scope !== "phone" && remoteMore);
  useEffect(() => {
    // Filtering or merging may consume an entire page without producing a
    // visible row. In that case there is no list to signal onEndReached.
    if (!hasMore || items.length || device.busy) return;
    const timer = setTimeout(loadMore, 60);
    return () => clearTimeout(timer);
  }, [hasMore, items.length, device.busy, loadMore]);
  return { items, device, loadMore, scope, more: hasMore };
}
