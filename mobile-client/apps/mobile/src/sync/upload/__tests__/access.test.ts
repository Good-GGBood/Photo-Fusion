/** @jest-environment node */
import { sql } from "drizzle-orm";
import { createTestDb, type TestDb } from "@/db/test-db";
import { setBackupConfig, getBackupConfig } from "@/db/queries/backup";
import { watchAccess } from "@/db/access-events";
import {
  rememberAccountPermissions,
  accountPermissionsSnapshot,
} from "@/features/albums/accountPermissions";
import {
  createUploadAccess,
  observeUploadAccess,
  UploadPausedError,
} from "../access";
import { runUploadItem, runUploadQueue } from "../worker";
import { enqueueBackups } from "../queue";
import { insertLocalAsset, insertLocalAlbum } from "@/db/__tests__/fixtures";
import type { UploadTransport } from "../transport";

const scope = JSON.stringify(["http://computer", 1]);
const permissions = { upload: true, edit: false, delete: false, share: false };
let t: TestDb,
  current: string | null,
  load: jest.Mock<
    ReturnType<ReturnType<typeof createUploadAccess>["refresh"]>,
    []
  >;
beforeEach(() => {
  t = createTestDb();
  current = scope;
  setBackupConfig(t.db, { enabled: true });
  load = jest.fn(async () => ({ id: 1, fusion_permissions: permissions }));
});
afterEach(() => t.close());
const access = () =>
  createUploadAccess({
    db: t.db,
    scope,
    userId: 1,
    currentScope: () => current,
    loadProfile: () => load(),
  });
function seed() {
  insertLocalAsset(t.db, { id: "a", hash: "hash1" });
  insertLocalAlbum(t.db, { id: "camera", backupSelection: 1, assetIds: ["a"] });
  enqueueBackups(t.db);
  t.db.run(sql`UPDATE upload_queue SET attempts=2 WHERE asset_id='a'`);
}
const queued = () =>
  t.db.get(
    sql`SELECT state,attempts,last_error,next_attempt_at FROM upload_queue WHERE asset_id='a'`,
  );

it("requires fresh computer verification even with a cached upload grant", async () => {
  rememberAccountPermissions(t.db, scope, permissions);
  const gate = access();
  expect(() => gate.check()).toThrow(UploadPausedError);
  await gate.refresh();
  expect(() => gate.check()).not.toThrow();
  expect(load).toHaveBeenCalledTimes(1);
});
it("does not retain cached upload authority after a fresh read-only profile", async () => {
  rememberAccountPermissions(t.db, scope, permissions);
  load.mockResolvedValueOnce({
    id: 1,
    fusion_permissions: { ...permissions, upload: false },
  });
  const gate = access();
  await gate.refresh();
  expect(() => gate.check()).toThrow("upload_permission");
});
it("keeps the cache and queue when verification is unavailable, while refusing upload", async () => {
  seed();
  rememberAccountPermissions(t.db, scope, permissions);
  const before = accountPermissionsSnapshot(t.db),
    queue = queued();
  load.mockRejectedValueOnce(new Error("offline"));
  const gate = access();
  await expect(gate.refresh()).rejects.toThrow("upload_verification");
  expect(() => gate.check()).toThrow("upload_verification");
  expect(accountPermissionsSnapshot(t.db)).toBe(before);
  expect(queued()).toEqual(queue);
});
it("rejects a late profile after changing computers without writing it into the old DB", async () => {
  rememberAccountPermissions(t.db, scope, permissions);
  const before = accountPermissionsSnapshot(t.db);
  let resolve: (value: {
    id: number;
    fusion_permissions: typeof permissions;
  }) => void = () => {};
  load.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const gate = access();
  const pending = gate.refresh();
  current = JSON.stringify(["http://other", 1]);
  resolve({ id: 1, fusion_permissions: permissions });
  await expect(pending).rejects.toThrow("connection_changed");
  expect(accountPermissionsSnapshot(t.db)).toBe(before);
});
it("does not grant uploads to a profile lacking explicit Fusion permissions", async () => {
  load.mockResolvedValueOnce({ id: 1 });
  const gate = access();
  await gate.refresh();
  expect(() => gate.check()).toThrow("upload_permission");
});
it("cancels only the affected upload on permission loss and releases its listener", async () => {
  const gate = access();
  await gate.refresh();
  const other = createTestDb();
  try {
    const lease = observeUploadAccess(gate.check, (l) => watchAccess(t.db, l));
    rememberAccountPermissions(other.db, scope, {
      ...permissions,
      upload: false,
    });
    expect(lease.signal.aborted).toBe(false);
    rememberAccountPermissions(t.db, scope, { ...permissions, upload: false });
    expect(lease.signal.aborted).toBe(true);
    lease.dispose();
    await gate.refresh();
    const released = observeUploadAccess(gate.check, (l) =>
      watchAccess(t.db, l),
    );
    released.dispose();
    setBackupConfig(t.db, { enabled: false });
    expect(released.signal.aborted).toBe(false);
  } finally {
    other.close();
  }
});
it("cancels when backup is turned off without changing chosen albums or queued content", async () => {
  seed();
  const gate = access();
  await gate.refresh();
  const before = queued();
  const lease = observeUploadAccess(gate.check, (l) => watchAccess(t.db, l));
  setBackupConfig(t.db, { enabled: false });
  expect(lease.signal.aborted).toBe(true);
  expect(queued()).toEqual(before);
  expect(
    t.db.get(sql`SELECT backup_selection FROM local_album WHERE id='camera'`),
  ).toEqual({ backup_selection: 1 });
  lease.dispose();
});
it("parks an in-flight item without charging an attempt or applying late progress, then resumes after permission returns", async () => {
  seed();
  const gate = access();
  await gate.refresh();
  let finish: () => void = () => {};
  let progress: ((p: { sent: number; total: number }) => void) | undefined;
  const complete = jest.fn(async () => {}),
    uploaded = jest.fn();
  const transport: UploadTransport = {
    exists: async () => false,
    uploadFile: async (_input, onProgress) => {
      progress = onProgress;
      await new Promise<void>((done) => {
        finish = done;
      });
      return { uploadId: "same-confirmed-session" };
    },
    complete,
  };
  const lease = observeUploadAccess(gate.check, (l) => watchAccess(t.db, l));
  const pending = runUploadItem(t.db, "a", {
    userId: 1,
    transport,
    assertAllowed: gate.check,
    signal: lease.signal,
    onUploaded: uploaded,
  });
  await Promise.resolve();
  await Promise.resolve();
  rememberAccountPermissions(t.db, scope, { ...permissions, upload: false });
  progress?.({ sent: 900, total: 1000 });
  finish();
  expect(await pending).toMatchObject({
    uploaded: false,
    failed: false,
    gated: "upload_permission",
  });
  lease.dispose();
  expect(queued()).toEqual({
    state: "pending",
    attempts: 2,
    last_error: null,
    next_attempt_at: null,
  });
  expect(complete).not.toHaveBeenCalled();
  expect(uploaded).not.toHaveBeenCalled();
  await gate.refresh();
  transport.uploadFile = async () => ({ uploadId: "same-confirmed-session" });
  expect(
    await runUploadItem(t.db, "a", {
      userId: 1,
      transport,
      assertAllowed: gate.check,
    }),
  ).toMatchObject({ uploaded: true, failed: false });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(queued()).toMatchObject({ state: "done", attempts: 2 });
  expect(getBackupConfig(t.db).enabled).toBe(true);
});
it("stops the queue drain on an authorization gate rather than looping or failing its item", async () => {
  seed();
  const gate = access();
  await gate.refresh();
  rememberAccountPermissions(t.db, scope, { ...permissions, upload: false });
  const send = jest.fn();
  const result = await runUploadQueue(t.db, {
    userId: 1,
    transport: { exists: send, uploadFile: send, complete: send },
    assertAllowed: gate.check,
  });
  expect(result).toMatchObject({
    uploaded: 0,
    failed: 0,
    stoppedReason: "gated",
    gateReason: "upload_permission",
  });
  expect(send).not.toHaveBeenCalled();
  expect(queued()).toMatchObject({ state: "pending", attempts: 2 });
});

it("does not store another session's late original materialization or send it to the computer", async () => {
  seed();
  t.db.run(sql`UPDATE local_asset SET hash=NULL WHERE id='a'`);
  const gate = access();
  await gate.refresh();
  let finish: (value: { uri: string; md5: string }) => void = () => {};
  const materialize = jest.fn(
    () =>
      new Promise<{ uri: string; md5: string }>((done) => {
        finish = done;
      }),
  );
  const send = jest.fn();
  const pending = runUploadItem(t.db, "a", {
    userId: 1,
    transport: { exists: send, uploadFile: send, complete: send },
    materialize,
    assertAllowed: gate.check,
  });
  await Promise.resolve();
  expect(materialize).toHaveBeenCalledTimes(1);
  current = null;
  finish({ uri: "file:///original", md5: "a".repeat(32) });
  expect(await pending).toMatchObject({
    uploaded: false,
    failed: false,
    gated: "connection_changed",
  });
  expect(send).not.toHaveBeenCalled();
  expect(t.db.get(sql`SELECT hash FROM local_asset WHERE id='a'`)).toEqual({
    hash: null,
  });
  expect(queued()).toMatchObject({ state: "pending", attempts: 2 });
});
