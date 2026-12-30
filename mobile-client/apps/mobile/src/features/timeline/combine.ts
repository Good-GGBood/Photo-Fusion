import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";
import type { GridItem } from "@/components/PhotoTile";
import type { DeviceItem } from "@/features/local/useDeviceGallery";

type Identity = { id: string; hash: string; uri: string; created_at: number; modified_at: number; width: number; height: number };

// The account index can contain deleted or no-longer-authorized assets.
// Only use its hashes for current MediaLibrary rows with the same revision.
export function verifiedHashes(db: AppDatabase, phone: readonly DeviceItem[]) {
  const matches = new Map<string, string>();
  for (let i = 0; i < phone.length; i += 400) {
    const batch = phone.slice(i, i + 400);
    const keys = new Map(batch.map(item => [item.key.slice(7), item]));
    const rows = db.all(sql`SELECT id,hash,uri,created_at,modified_at,width,height FROM local_asset
      WHERE hash IS NOT NULL AND id IN (${sql.join([...keys.keys()].map(id => sql`${id}`), sql`,`)})`) as Identity[];
    for (const row of rows) {
      const item = keys.get(row.id);
      if (item && item.localUri === row.uri && item.revision ===
          [row.created_at, row.modified_at, row.width, row.height].join("-") && row.hash) {
        matches.set(item.key, row.hash);
      }
    }
  }
  return matches;
}

export function createHashLookup(db: AppDatabase) {
  // A fresh OS page supplies fresh item objects. A new DB revision drops
  // the entire cache, including misses when hashing had not yet finished.
  const known = new WeakMap<DeviceItem, string | null>();
  return (rows: readonly DeviceItem[]) => {
    const fresh = rows.filter(row => !known.has(row));
    if (fresh.length) {
      const added = verifiedHashes(db, fresh);
      for (const row of fresh) known.set(row, added.get(row.key) ?? null);
    }
    const matches = new Map<string, string>();
    for (const row of rows) {
      const hash = known.get(row);
      if (hash) matches.set(row.key, hash);
    }
    return matches;
  };
}

export const clock = (item: GridItem) => item.sortTime ?? item.timestamp ?? null;
function compare(a: GridItem, b: GridItem, ascending: boolean) {
  const x = clock(a), y = clock(b);
  if (x == null || y == null) return Number(x == null) - Number(y == null);
  return ascending ? x - y : y - x;
}

// Advance only the reader that currently limits the visible timeline.
// Equal timestamps can span several pages, so advance both readers on ties.
export function nextReaders(remote: GridItem | undefined, phone: GridItem | undefined, ascending: boolean) {
  if (!remote || !phone) return { remote: !!remote, phone: !!phone };
  const order = compare(remote, phone, ascending);
  return { remote: order <= 0, phone: order >= 0 };
}

// Keep the computer identity for actions and the phone URI for rendering.
// Never pass an unmatched device hash to server actions. A missing hash
// is not proof of equality, even for identical names and dates.
export function combine<T extends GridItem>(computer: readonly T[], phone: readonly DeviceItem[],
  hashes: ReadonlyMap<string, string>, options?: { ascending: boolean; remoteMore: boolean; phoneMore: boolean }) {
  const byHash = new Map<string, DeviceItem>();
  const unique: (T | DeviceItem)[] = [];
  for (const item of phone) {
    const hash = hashes.get(item.key);
    if (hash) byHash.set(hash, item);
  }
  const seen = new Set<string>();
  for (const item of computer) {
    const hash = item.imageHash;
    if (hash && seen.has(hash)) continue;
    if (hash) seen.add(hash);
    const match = hash && byHash.get(hash);
    unique.push(match ? {
      ...item, localUri: match.localUri, deviceId: match.deviceId, revision: match.revision,
      live: item.live || match.live, durationMs: item.durationMs || match.durationMs,
    } : item);
  }
  for (const item of phone) {
    const hash = hashes.get(item.key);
    if (hash && seen.has(hash)) continue;
    if (hash) seen.add(hash);
    unique.push(item);
  }
  // Only expose the ordered prefix shared by both paged readers. A fast
  // source must not let old rows jump behind the next page of the other.
  if (!options) return unique;
  const { ascending, remoteMore, phoneMore } = options;
  const edge = [remoteMore && computer.at(-1), phoneMore && phone.at(-1)]
    .filter((v): v is T | DeviceItem => !!v).sort((a,b) => compare(a,b,ascending))[0];
  return unique.filter(item => !edge || compare(item, edge, ascending) <= 0)
    .sort((a, b) => compare(a,b,ascending));
}
