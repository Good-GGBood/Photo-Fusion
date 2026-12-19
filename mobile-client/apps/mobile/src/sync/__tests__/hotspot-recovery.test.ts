/** @jest-environment node */
import { sql } from "drizzle-orm";
import { createTestDb } from "@/db/test-db";
import { getSyncState } from "@/db/queries/sync-state";
import { NetworkTransportError } from "../network-requests";
import { enqueueJob, enqueueJobs, getJob, failJob, deferPendingNetworkJobs } from "../jobs/queue";
import { syncAll, repairSync } from "../orchestrator";
import { jobQueueSnapshot, remoteCounts } from "../jobs/status";
import { createJobHandlers } from "../jobs/handlers";
import { resetBootReclaimForTests, runWorker } from "../jobs/worker";
import { createRemotePageSizer } from "../remote/page-size";
import { pullEntity, pullEntityStep } from "../remote/delta";
import { FakeSource, emptyStore, photoItem } from "./fake-source";

it("keeps the first photos and cursor through six hotspot failures, then automatically finishes 3006 photos", async () => {
  const t = createTestDb();
  resetBootReclaimForTests();
  try {
    const store = emptyStore();
    store.photo = Array.from({ length: 3006 }, (_, i) =>
      photoItem(`p${i}`, { last_modified: i + 1000 }),
    );
    const source = new FakeSource(store);
    const fetchPhotos = source.photos.bind(source);
    let broken = false;
    const cursors: (string | null | undefined)[] = [];
    source.photos = async (params) => {
      cursors.push(params.cursor);
      if (broken) throw new NetworkTransportError();
      return fetchPhotos(params);
    };
    let now = 1000;
    let localRuns = 0;
    const handlers = {
      ...createJobHandlers({
        source,
        pull: { pageSizer: createRemotePageSizer() },
      }),
      hash_batch: async () => {
        localRuns += 1;
      },
    };
    enqueueJobs(
      t.db,
      [
        { kind: "remote_delta", payload: { entity: "person", page: 0 } },
        { kind: "remote_delta", payload: { entity: "photo", page: 0 } },
        { kind: "hash_batch" },
      ],
      now,
    );
    await runWorker(t.db, {
      handlers,
      now: () => now,
      maxJobs: 1,
      yield: async () => {},
    });
    expect(getSyncState(t.db, "photo")?.progress_current).toBe(100);
    const cursor = getSyncState(t.db, "photo")?.cursor_id;
    expect(cursor).toBeTruthy();
    broken = true;
    for (let i = 0; i < 6; i += 1) {
      await runWorker(t.db, {
        handlers,
        now: () => now,
        yield: async () => {},
      });
      const snapshot = jobQueueSnapshot(t.db);
      expect(snapshot.failures[0]?.terminal).toBe(false);
      expect(snapshot.totals.failed).toBe(0);
      expect(source.calls.person ?? 0).toBe(0);
      expect(getSyncState(t.db, "photo")?.cursor_id).toBe(cursor);
      now = snapshot.nextDueAt ?? now + 300_000;
    }
    expect(localRuns).toBe(1);
    expect(
      (t.db.get(sql`SELECT COUNT(*) AS c FROM remote_photo`) as { c: number })
        .c,
    ).toBe(100);
    broken = false;
    // A fresh controller simulates a process restart; the cursor and progress
    // survive in SQLite, independent of the in-memory page budget.
    await runWorker(t.db, {
      handlers: createJobHandlers({
        source,
        pull: { pageSizer: createRemotePageSizer() },
      }),
      now: () => now,
      yield: async () => {},
    });
    expect(getSyncState(t.db, "photo")).toMatchObject({
      status: "done",
      progress_current: 3006,
      progress_total: 3006,
    });
    expect(
      (t.db.get(sql`SELECT COUNT(*) AS c FROM remote_photo`) as { c: number })
        .c,
    ).toBe(3006);
    expect(cursors.filter((v) => v == null)).toHaveLength(1);
    expect(jobQueueSnapshot(t.db).failures).toHaveLength(0);
    // Old builds persisted the empty delta's change count after a cold start.
    t.db.run(sql`UPDATE sync_state SET progress_current = 0 WHERE entity = 'photo'`);
    t.db.run(sql`UPDATE sync_state SET progress_current = 12, progress_total = 12 WHERE entity = 'person'`);
    expect(remoteCounts(t.db)).toEqual({ applied: 3006, total: 3006 });
    const update = await pullEntity(t.db, source, "photo");
    expect(update.applied).toBe(0);
    expect(getSyncState(t.db, "photo")).toMatchObject({ progress_current: 3006, progress_total: 3006 });
    store.photo[1] = photoItem("p1", { last_modified: 9000 });
    await pullEntity(t.db, new FakeSource(store, { tombstones: { photo: ["p2"] } }), "photo");
    expect(getSyncState(t.db, "photo")).toMatchObject({ progress_current: 3005, progress_total: 3005 });
    expect(remoteCounts(t.db)).toEqual({ applied: 3005, total: 3005 });
  } finally {
    t.close();
  }
});

it("preserves seed progress when a new pass resumes an unfinished durable cursor", async () => {
  const t = createTestDb();
  try {
    const store = emptyStore();
    store.photo = Array.from({ length: 17 }, (_, i) =>
      photoItem(`p${i}`, { last_modified: 1000 + i }),
    );
    const source = new FakeSource(store);
    const original = source.photos.bind(source);
    let calls = 0;
    source.photos = async (p) => {
      if (++calls === 2) throw new NetworkTransportError();
      return original(p);
    };
    await expect(
      pullEntity(t.db, source, "photo", { pageSize: 5 }),
    ).rejects.toThrow();
    expect(getSyncState(t.db, "photo")?.progress_current).toBe(5);
    expect(remoteCounts(t.db)).toEqual({ applied: 5, total: 17 });
    const onProgress = jest.fn();
    await pullEntity(t.db, new FakeSource(store), "photo", { pageSize: 4, onProgress });
    expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ phase: "seed", current: 9, total: 17 }));
    expect(getSyncState(t.db, "photo")).toMatchObject({
      progress_current: 17,
      progress_total: 17,
    });
  } finally {
    t.close();
  }
});

it("shrinks slow photo pages independently and bounds fast-device growth", () => {
  const sizer = createRemotePageSizer();
  expect(sizer.sizeFor("photo")).toBe(100);
  sizer.observe("photo", 18_084);
  expect(sizer.sizeFor("photo")).toBe(50);
  expect(sizer.sizeFor("person")).toBe(100);
  for (let i = 0; i < 20; i += 1) sizer.observe("photo", 30_000);
  expect(sizer.sizeFor("photo")).toBe(25);
  for (let i = 0; i < 20; i += 1) sizer.observe("photo", 10);
  expect(sizer.sizeFor("photo")).toBe(250);
});

it("resolves a pre-upgrade terminal photo error after recovery without hiding other failed feeds", async () => {
  const t = createTestDb();
  resetBootReclaimForTests();
  try {
    const oldPhoto = enqueueJob(t.db, { kind: "remote_delta", payload: { entity: "photo", page: 1 } });
    const oldPerson = enqueueJob(t.db, { kind: "remote_delta", payload: { entity: "person", page: 0 } });
    if (oldPhoto == null || oldPerson == null) throw new Error("Missing legacy jobs");
    failJob(t.db, { id: oldPhoto, attempts: 5 }, "legacy transport cap exhausted", 1000);
    failJob(t.db, { id: oldPerson, attempts: 5 }, "person access denied", 1000);
    enqueueJob(t.db, { kind: "remote_delta", payload: { entity: "photo", page: 0 } });
    const store = emptyStore();
    store.photo = [photoItem("p1")];
    await runWorker(t.db, { handlers: createJobHandlers({ source: new FakeSource(store) }), yield: async () => {} });
    expect(getSyncState(t.db, "photo")?.status).toBe("done");
    expect(getJob(t.db, oldPhoto)).toMatchObject({ state: "done", last_error: null });
    expect(getJob(t.db, oldPerson)).toMatchObject({ state: "failed", last_error: "person access denied" });
    expect(jobQueueSnapshot(t.db).failures.map((f) => f.id)).toEqual([oldPerson]);
  } finally { t.close(); }
});

it.each(["manual", "repair"])("allows an explicit %s action to bypass cooldown while automatic triggers keep it", async (action) => {
  const t = createTestDb();
  resetBootReclaimForTests();
  try {
    const store = emptyStore();
    store.photo = [photoItem("p1")];
    const source = new FakeSource(store);
    const opts = { skipIntegrity: true, yield: async () => {} };
    deferPendingNetworkJobs(t.db, Date.now() + 300_000);
    await syncAll(t.db, source, { ...opts, reason: "foreground" });
    expect(source.calls.photo ?? 0).toBe(0);
    if (action === "repair") await repairSync(t.db, source, opts);
    else await syncAll(t.db, source, { ...opts, reason: "manual" });
    expect(getSyncState(t.db, "photo")?.status).toBe("done");
    expect(source.calls.photo).toBeGreaterThan(0);
  } finally { t.close(); }
});

it("does not collapse page size because of fixed server latency when local application is fast", async () => {
  const t = createTestDb();
  let clock = 1000;
  const time = jest.spyOn(Date, "now").mockImplementation(() => clock);
  try {
    const store = emptyStore();
    store.photo = [photoItem("p1")];
    const source = new FakeSource(store);
    const fetchPage = source.photos.bind(source);
    source.photos = async (params) => {
      clock += 5000;
      return fetchPage(params);
    };
    const pageSizer = createRemotePageSizer();
    await pullEntityStep(t.db, source, "photo", { pageSizer });
    expect(pageSizer.sizeFor("photo")).toBe(100);
    expect(getSyncState(t.db, "photo")?.progress_current).toBe(1);
  } finally {
    time.mockRestore();
    t.close();
  }
});

it("upgrades old pending metadata priority while preserving its page, backoff and attempts", () => {
  const t = createTestDb();
  try {
    const id = enqueueJob(
      t.db,
      {
        kind: "remote_delta",
        priority: 20,
        payload: { entity: "person", page: 4 },
        notBefore: 42_000,
      },
      1000,
    );
    if (id == null) throw new Error("Missing fixture");
    t.db.run(
      sql`UPDATE job_queue SET attempts=3,last_error='previous connection loss' WHERE id=${id}`,
    );
    expect(
      enqueueJob(t.db, {
        kind: "remote_delta",
        payload: { entity: "person", page: 0 },
      }),
    ).toBeNull();
    expect(getJob(t.db, id)).toMatchObject({
      priority: 25,
      attempts: 3,
      next_attempt_at: 42_000,
      payload: JSON.stringify({ entity: "person", page: 4 }),
      last_error: "previous connection loss",
    });
  } finally {
    t.close();
  }
});
