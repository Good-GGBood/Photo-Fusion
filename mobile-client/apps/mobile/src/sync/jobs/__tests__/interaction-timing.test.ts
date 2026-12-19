/** @jest-environment node */
import { createTestDb } from "@/db/test-db";
import type { SyncLogEntry } from "@/db/queries/sync-log";
import { FakeSource, emptyStore } from "@/sync/__tests__/fake-source";
import { createAdaptiveYield } from "@/sync/activity";
import { createJobHandlers } from "../handlers";
import { createJobSizer } from "../sizing";
import { enqueueJob } from "../queue";
import { runWorker, resetBootReclaimForTests } from "../worker";

it("reports interaction holds separately from an initial scheduling delay", async () => {
  let clock = 0;
  const holds: number[] = [];
  const yieldFn = createAdaptiveYield({
    now: () => clock,
    sleep: async ms => { clock += ms === 0 ? 700 : ms; },
    isInteracting: () => clock < 1050,
    onHold: ms => holds.push(ms),
  });
  await yieldFn();
  expect(clock).toBe(1100);
  expect(holds).toEqual([400]);
});

it("keeps a fast hash batch from shrinking because the user scrolled", async () => {
  const t = createTestDb();
  resetBootReclaimForTests();
  let clock = 1_000;
  const dates = jest.spyOn(Date, "now").mockImplementation(() => clock);
  try {
    const sizer = createJobSizer({ hash_batch: { initial: 10, min: 2, max: 50 } });
    const logs: SyncLogEntry[] = [];
    const handlers = createJobHandlers({
      source: new FakeSource(emptyStore()), sizer, backupEnabled: () => false,
      hashBatch: async () => {
        clock += 6_000;
        return { hashed: 1, failed: 0, more: false, workDurationMs: 100, interactionWaitMs: 5_900 };
      },
    });
    enqueueJob(t.db, { kind: "hash_batch" });
    const result = await runWorker(t.db, { handlers, now: () => clock,
      yield: async () => {}, log: entry => logs.push(entry) });
    expect(sizer.budgetFor("hash_batch")).toBeGreaterThanOrEqual(10);
    expect(result.slowestByKind.hash_batch).toBe(100);
    const log = logs.find(entry => entry.entity === "hash_batch");
    expect(log).toMatchObject({ level: "info", durationMs: 6_000 });
    expect(log?.message).toContain("interaction wait 5900ms");
    expect(log?.message).not.toContain("SLOW");
  } finally { dates.mockRestore(); t.close(); }
});
