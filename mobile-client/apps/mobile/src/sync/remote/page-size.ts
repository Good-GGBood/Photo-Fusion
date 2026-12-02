import type { SyncEntity } from "@/db/queries/sync-state";

// The physical phone took 18s to fetch/apply 1000 rows. Start small so it can
// paint useful photos early, and learn separately for each feed's row shape.
export const DEFAULT_PAGE_SIZE = 100;
const MIN_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 250;
const TARGET_MS = 1_500;

export function createRemotePageSizer() {
  const sizes = new Map<SyncEntity, number>();
  return {
    sizeFor(entity: SyncEntity): number {
      return sizes.get(entity) ?? DEFAULT_PAGE_SIZE;
    },
    observe(entity: SyncEntity, durationMs: number): void {
      if (!Number.isFinite(durationMs) || durationMs <= 0) return;
      const current = this.sizeFor(entity);
      const factor = Math.min(2, Math.max(0.5, TARGET_MS / durationMs));
      sizes.set(
        entity,
        Math.max(
          MIN_PAGE_SIZE,
          Math.min(MAX_PAGE_SIZE, Math.round(current * factor)),
        ),
      );
    },
  };
}

export type RemotePageSizer = ReturnType<typeof createRemotePageSizer>;
export const remotePageSizer = createRemotePageSizer();
