/** @jest-environment node */
import { sql } from "drizzle-orm";
import { createTestDb } from "@/db/test-db";
import { enqueueJob } from "../jobs/queue";
import { resumeQueuedSync } from "../orchestrator";
import { FakeSource, emptyStore } from "./fake-source";
it("resumes a persisted remote retry without creating a new scan, hashing pass or full feed sweep", async () => {
  const t = createTestDb();
  try {
    enqueueJob(t.db, {
      kind: "remote_delta",
      payload: { entity: "photo", page: 0 },
    });
    const result = await resumeQueuedSync(t.db, new FakeSource(emptyStore()), {
      yield: async () => {},
    });
    const rows = t.db.all(
      sql`SELECT DISTINCT kind FROM job_queue ORDER BY kind`,
    ) as { kind: string }[];
    expect(rows.map((r) => r.kind)).toEqual(["outbox_replay", "remote_delta"]);
    expect(result.jobs.processed).toBe(2);
  } finally {
    t.close();
  }
});
