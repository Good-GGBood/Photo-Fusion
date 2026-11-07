import { cancelSync, waitForSyncIdle } from "@/sync/orchestrator";
import { openDb } from "./client";
import { runMigrations } from "./migrate";
import { bindThumbnailScope, databaseForConnection } from "./connection-scope";

async function open(key: string) {
  cancelSync(); await waitForSyncIdle();
  const legacy = openDb(); await runMigrations(legacy.db, legacy.sqlite);
  const name = databaseForConnection(legacy.db, key);
  if (name === "librephotos.db") { bindThumbnailScope(legacy.db, key); return legacy; }
  const handle = openDb(name); await runMigrations(handle.db, handle.sqlite);
  bindThumbnailScope(handle.db, key); return handle;
}
let opening: Promise<unknown> = Promise.resolve();
export function openConnectionDb(key: string) {
  const result = opening.then(() => open(key));
  opening = result.catch(() => {});
  return result;
}
