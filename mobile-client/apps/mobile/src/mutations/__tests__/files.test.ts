/** @jest-environment node */
import { sql } from "drizzle-orm";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { schema } from "@/db/schema";
import { MIGRATION_STATEMENTS } from "@/db/migrations-sql";
import {
  ApiError,
  type FusionFileJob,
  type FusionFileSource,
} from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import {
  fileScope,
  fileSource,
  fileJobs,
  rememberFileSource,
  rememberFileFolders,
  fileFolders,
  newFileOperationId,
  queueFileOperation,
  resumeFileJob,
} from "../files";
import { FileOperationPayload, type OutboxRow } from "../types";
import { enqueueOutbox, nextOutboxAttemptAt, nextOutboxRow } from "../outbox";
import { resolveOutbox, reviewRecord } from "../conflicts";
import { drainOutbox, type OutboxExecutor } from "@/sync/outbox/replay";
import { parseJson } from "@/lib/guards";

const scope = { apiRoot: "http://computer:8000/api", ownerId: 1 };
const photoId = "afafafaf-1111-4111-8111-111111111111";
const source: FusionFileSource = {
  photo_id: photoId,
  position: {
    name: "原图.jpg",
    folder: "pf-folder:1",
    trashed: false,
    incarnation: "a".repeat(32),
    stat: {
      device: "4",
      inode: "90071992547409999",
      size: "100",
      mtime_ns: "1790000000000000000",
    },
  },
};
let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
  rememberFileSource(t.db, scope, source);
});
afterEach(() => t.close());
function queue() {
  return queueFileOperation(t.db, scope, "hashA", {
    operation: "rename",
    operation_id: newFileOperationId(t.db),
    photo_id: photoId,
    base: source.position,
    name: "中文新名.jpg",
  });
}
function row(id: number): OutboxRow {
  const result = t.db.get<OutboxRow>(sql`SELECT * FROM outbox WHERE id=${id}`);
  if (!result) throw new Error("Missing saved task");
  return result;
}
function payload(id: number) {
  return FileOperationPayload.parse(parseJson(row(id).payload ?? "null"));
}
function job(
  id: number,
  requestId: string,
  state: FusionFileJob["state"] = "queued",
): FusionFileJob {
  return {
    id,
    operation_id: requestId,
    operation: "rename",
    file_name: "原图.jpg",
    state,
    finished: ["done", "failed", "cancelled", "needs_attention"].includes(
      state,
    ),
    result:
      state === "done"
        ? {
            position: {
              name: "中文新名.jpg",
              folder: "pf-folder:1",
              trashed: false,
            },
          }
        : null,
    error: null,
  };
}
function executor(overrides: Partial<OutboxExecutor> = {}): OutboxExecutor {
  return {
    favorite: jest.fn(),
    hide: jest.fn(),
    trash: jest.fn(),
    rating: jest.fn(),
    caption: jest.fn(),
    albumAdd: jest.fn(),
    albumRemove: jest.fn(),
    albumCreate: jest.fn(),
    albumRename: jest.fn(),
    personRename: jest.fn(),
    fileScope: () => scope,
    ...overrides,
  };
}
it("isolates source and folder caches by canonical server, account and photo", () => {
  expect(fileScope("HTTP://COMPUTER:8000/api/", 1)).toEqual(scope);
  expect(fileScope("http://user:secret@computer/api", 1)).toBeNull();
  expect(fileScope("file:///C:/photos", 1)).toBeNull();
  expect(fileSource(t.db, { ...scope, ownerId: 2 }, photoId)).toBeNull();
  expect(
    fileSource(t.db, { ...scope, apiRoot: "http://other/api" }, photoId),
  ).toBeNull();
  rememberFileFolders(t.db, scope, photoId, {
    path: null,
    folders: [{ name: "授权目录", path: "pf-folder:2", has_subfolders: false }],
    truncated: false,
  });
  expect(fileFolders(t.db, scope, photoId, null)?.folders[0]?.name).toBe(
    "授权目录",
  );
  expect(fileFolders(t.db, scope, "other", null)).toBeNull();
});
it("persists the full physical signature without changing the mirror optimistically", () => {
  const id = queue();
  expect(payload(id).request.base.stat.inode).toBe("90071992547409999");
  expect(fileSource(t.db, scope, photoId)).toEqual(source);
  expect(() => queue()).toThrow("alreadyPending");
  rememberFileSource(t.db, scope, {
    ...source,
    position: { ...source.position, incarnation: "b".repeat(32) },
  });
  expect(() => queue()).toThrow("refreshSource");
});
it("requires confirmed trash and rejects outstanding trash changes before queueing", () => {
  expect(() =>
    queueFileOperation(t.db, scope, "hashA", {
      operation: "delete",
      operation_id: newFileOperationId(t.db),
      photo_id: photoId,
      base: source.position,
      permanent: true,
    }),
  ).toThrow("trashFirst");
  enqueueOutbox(t.db, "trash", { imageHashes: ["hashA"], deleted: true });
  expect(() => queue()).toThrow("alreadyPending");
});
it("waits without attempt penalty, persists the job id, and drains independent edits", async () => {
  const id = queue(),
    key = payload(id).request.operation_id;
  enqueueOutbox(t.db, "trash", { imageHashes: ["hashA"], deleted: true });
  enqueueOutbox(t.db, "caption", {
    imageHash: "hashA",
    caption: "independent",
  });
  const fileOperation = jest.fn(async () => job(9, key));
  const ex = executor({ fileOperation });
  expect(await drainOutbox(t.db, ex, { now: () => 1000 })).toMatchObject({
    replayed: 1,
    remaining: 2,
    conflicted: 0,
  });
  expect(fileOperation).toHaveBeenCalledTimes(1);
  expect(ex.caption).toHaveBeenCalledTimes(1);
  expect(ex.trash).not.toHaveBeenCalled();
  expect(row(id)).toMatchObject({
    attempts: 0,
    state: "pending",
    next_attempt_at: 3000,
  });
  expect(payload(id).serverJobId).toBe(9);
  expect(fileSource(t.db, scope, photoId)).toBeNull();
  expect(nextOutboxRow(t.db, 2999)).toBeNull();
  expect(nextOutboxAttemptAt(t.db, 1000)).toBe(3000);
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async (p) => {
        expect(p.serverJobId).toBe(9);
        return job(9, key, "done");
      },
    }),
    { now: () => 3000 },
  );
  expect(fileJobs(t.db, scope)[0]?.state).toBe("done");
  expect(nextOutboxRow(t.db, 3000)).toBeNull();
});
it("reuses the persisted operation id when the first server reply is lost", async () => {
  const id = queue(),
    original = payload(id);
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async () => {
        throw new Error("response lost after commit");
      },
    }),
    { now: () => 1000 },
  );
  expect(payload(id)).toEqual(original);
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async (p) => {
        expect(p).toEqual(original);
        return job(7, p.request.operation_id, "done");
      },
    }),
    { now: () => 40000 },
  );
  expect(t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`)).toBeUndefined();
});
it("refuses a changed connection before contacting the file endpoint", async () => {
  const id = queue(),
    fileOperation = jest.fn();
  await drainOutbox(
    t.db,
    executor({ fileOperation, fileScope: () => ({ ...scope, ownerId: 2 }) }),
  );
  expect(fileOperation).not.toHaveBeenCalled();
  expect(row(id).state).toBe("conflict");
  expect(reviewRecord(row(id).last_error)?.message).toContain(
    "connectionChanged",
  );
});
it("rejects a mismatched receipt and retains the original request", async () => {
  const id = queue(),
    before = payload(id);
  await drainOutbox(
    t.db,
    executor({ fileOperation: async () => job(6, "some-other-operation") }),
  );
  expect(row(id).state).toBe("conflict");
  expect(payload(id)).toEqual(before);
  expect(fileJobs(t.db, scope)).toEqual([]);
});
it("retains base/current conflict evidence and forbids metadata-style rebasing", async () => {
  const id = queue();
  const current = {
    ...source.position,
    name: "电脑改名.jpg",
    incarnation: "b".repeat(32),
  };
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async () => {
        throw new ApiError(
          409,
          "/file-operations/",
          "changed",
          {
            code: "fusion_file_conflict",
            context: { base: source.position, current },
          },
          "原片已改变",
        );
      },
    }),
  );
  expect(reviewRecord(row(id).last_error)?.file?.current).toEqual(current);
  expect(() => resolveOutbox(t.db, id, "phone")).toThrow("reconfirm");
  expect(payload(id).request.base).toEqual(source.position);
  resolveOutbox(t.db, id, "computer");
  expect(t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`)).toBeUndefined();
});
it("retains needs-attention receipts instead of submitting a new destructive instruction", async () => {
  const id = queue(),
    key = payload(id).request.operation_id;
  const attention = {
    ...job(5, key, "needs_attention"),
    error: { code: "fusion_cleanup", message: "原片已移动，等待清理旧副本" },
  };
  await drainOutbox(t.db, executor({ fileOperation: async () => attention }));
  expect(payload(id).serverJobId).toBe(5);
  expect(row(id).state).toBe("conflict");
  expect(fileJobs(t.db, scope)[0]).toEqual(attention);
  expect(() => resolveOutbox(t.db, id, "phone")).toThrow("reconfirm");
});
it("reclaims an interrupted task without replacing its saved server receipt", async () => {
  const id = queue(),
    p = payload(id);
  t.db.run(
    sql`UPDATE outbox SET state='inflight',inflight_at=1,payload=${JSON.stringify({ ...p, serverJobId: 77 })} WHERE id=${id}`,
  );
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async (saved) => {
        expect(saved.serverJobId).toBe(77);
        return job(77, saved.request.operation_id, "done");
      },
    }),
    { now: () => 61001 },
  );
  expect(t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`)).toBeUndefined();
});
it("restores the exact request and server job after closing and reopening a disk database", async () => {
  const directory = resolve(
    process.cwd(),
    "../../../work/integration-phase10/test-db",
  );
  mkdirSync(directory, { recursive: true });
  const path = resolve(directory, `reopen-${process.pid}-${Date.now()}.sqlite`);
  let sqlite = new Database(path);
  try {
    for (const statement of MIGRATION_STATEMENTS) sqlite.exec(statement);
    let db = drizzle(sqlite, { schema });
    seedRemotePhotos(db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
    rememberFileSource(db, scope, source);
    const request = {
      operation: "rename" as const,
      operation_id: newFileOperationId(db),
      photo_id: photoId,
      base: source.position,
      name: "reopen.jpg",
    };
    const id = queueFileOperation(db, scope, "hashA", request);
    await drainOutbox(
      db,
      executor({ fileOperation: async () => job(45, request.operation_id) }),
      { now: () => 1000 },
    );
    sqlite.close();
    sqlite = new Database(path);
    db = drizzle(sqlite, { schema });
    await drainOutbox(
      db,
      executor({
        fileOperation: async (saved) => {
          expect(saved.request).toEqual(request);
          expect(saved.serverJobId).toBe(45);
          return job(45, request.operation_id, "done");
        },
      }),
      { now: () => 3000 },
    );
    expect(db.get(sql`SELECT * FROM outbox WHERE id=${id}`)).toBeUndefined();
    expect(fileJobs(db, scope)[0]?.id).toBe(45);
  } finally {
    if (sqlite.open) sqlite.close();
    rmSync(path);
  }
});
it("only accepts move targets previously read for this photo and scope", () => {
  const request = {
    operation: "move" as const,
    operation_id: newFileOperationId(t.db),
    photo_id: photoId,
    base: source.position,
    target_folder: "pf-folder:9",
    on_conflict: "skip" as const,
  };
  expect(() => queueFileOperation(t.db, scope, "hashA", request)).toThrow(
    "refreshFolders",
  );
  rememberFileFolders(t.db, { ...scope, ownerId: 2 }, photoId, {
    path: null,
    folders: [{ name: "Private", path: "pf-folder:9", has_subfolders: false }],
    truncated: false,
  });
  expect(() => queueFileOperation(t.db, scope, "hashA", request)).toThrow(
    "refreshFolders",
  );
  rememberFileFolders(t.db, scope, photoId, {
    path: null,
    folders: [{ name: "Allowed", path: "pf-folder:9", has_subfolders: false }],
    truncated: false,
  });
  expect(queueFileOperation(t.db, scope, "hashA", request)).toBeGreaterThan(0);
});
it("recovery updates the existing row with the same job, scope and operation identity", async () => {
  const id = queue(),
    requestId = payload(id).request.operation_id;
  await drainOutbox(
    t.db,
    executor({
      fileOperation: async () => job(55, requestId, "needs_attention"),
    }),
  );
  resumeFileJob(
    t.db,
    { ...scope, ownerId: 2 },
    job(55, requestId, "recovering"),
  );
  expect(row(id).state).toBe("conflict");
  resumeFileJob(t.db, scope, job(55, requestId, "recovering"));
  expect(row(id)).toMatchObject({ state: "pending", attempts: 0 });
  expect(payload(id).serverJobId).toBe(55);
  expect(payload(id).request.operation_id).toBe(requestId);
});
