import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/db/types";
import { parseJson } from "@/lib/guards";
import { PersonRenamePayload, type OutboxRow } from "./types";

/** A background person delta must not erase an unsent name. Never resurrect a tombstone. */
export function reapplyQueuedPersonChanges(db: AppDatabase): void {
  const rows = db.all(sql`SELECT payload FROM outbox WHERE kind='person_rename' AND state IN ('pending','failed','inflight') ORDER BY id`) as Pick<OutboxRow, "payload">[];
  for (const row of rows) {
    try {
      const value = PersonRenamePayload.safeParse(row.payload ? parseJson(row.payload) : null);
      if (value.success) db.run(sql`UPDATE person SET name=${value.data.name} WHERE id=${value.data.personId}`);
    } catch { /* Preserve a malformed durable change for explicit review. */ }
  }
}
