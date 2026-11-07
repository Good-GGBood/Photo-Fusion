/** @jest-environment node */
import { sql } from "drizzle-orm";
import { ApiError, type FusionPhotoTags } from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import {
  photoTagSnapshot,
  rememberPhotoTags,
  cachedTagChoices,
  rememberTagChoices,
  queuePhotoTags,
  pendingTagSet,
  canEditQueuedTags,
} from "../tags";
import { TagSetPayload, type OutboxRow, type OutboxPayload } from "../types";
import { parseJson } from "@/lib/guards";
import { reviewRecord, resolveOutbox } from "../conflicts";
import { enqueueOutbox } from "../outbox";
import { drainOutbox, type OutboxExecutor } from "@/sync/outbox/replay";

const scope = { apiRoot: "http://computer:8000/api", ownerId: 1 };
const photoId = "afafafaf-1111-4111-8111-111111111111";
const tag = { id: 9, name: "原标签", incarnation: "a".repeat(32) };
const source: FusionPhotoTags = {
  photo_id: photoId,
  incarnation: "b".repeat(32),
  revision: "8",
  tags: [tag],
};
const reply: FusionPhotoTags = {
  ...source,
  revision: "90071992547409999",
  tags: [{ id: 19, name: "手机标签", incarnation: "c".repeat(32) }],
};
let t: TestDb;
beforeEach(() => {
  t = createTestDb();
  seedRemotePhotos(t.db, [remotePhoto({ id: photoId, imageHash: "hashA" })]);
  t.db.run(
    sql`INSERT INTO remote_photo_detail(photo_id,payload,fetched_at) VALUES(${photoId},${JSON.stringify({ camera: "Existing camera", captions_json: { user_caption: "Pending caption", photo_fusion: { other: true, tags: [] } } })},1)`,
  );
  rememberPhotoTags(t.db, scope, source);
});
afterEach(() => t.close());
function row(id: number): OutboxRow {
  const result = t.db.get<OutboxRow>(sql`SELECT * FROM outbox WHERE id=${id}`);
  if (!result) throw new Error("Missing saved tag edit");
  return result;
}
function payload(id: number) {
  return TagSetPayload.parse(parseJson(row(id).payload ?? "null"));
}
function queue() {
  return queuePhotoTags(t.db, scope, "hashA", source, [{ name: "手机标签" }]);
}
function executor(overrides: Partial<OutboxExecutor> = {}): OutboxExecutor {
  return {
    favorite: async () => {},
    hide: async () => {},
    trash: async () => {},
    rating: async () => {},
    caption: async () => {},
    albumAdd: async () => {},
    albumRemove: async () => {},
    albumCreate: async () => ({ id: 1 }),
    albumRename: async () => {},
    personRename: async () => {},
    fileScope: () => scope,
    setPhotoTags: async () => reply,
    ...overrides,
  };
}
it("isolates snapshots and observed choices by connection, owner and photo", () => {
  expect(photoTagSnapshot(t.db, { ...scope, ownerId: 2 }, photoId)).toBeNull();
  expect(
    photoTagSnapshot(t.db, { ...scope, apiRoot: "http://other/api" }, photoId),
  ).toBeNull();
  rememberTagChoices(t.db, scope, photoId, {
    results: [{ ...tag, group_name: "分类", photo_count: 2 }],
    next_cursor: null,
  });
  expect(cachedTagChoices(t.db, scope, photoId)[0]?.name).toBe("原标签");
  expect(cachedTagChoices(t.db, scope, "other")).toEqual([]);
});
it("keeps unrelated camera and unsent caption data when refreshing tag cache", () => {
  const saved = t.db.get<{ payload: string }>(
    sql`SELECT payload FROM remote_photo_detail WHERE photo_id=${photoId}`,
  );
  expect(parseJson(saved?.payload ?? "null")).toMatchObject({
    camera: "Existing camera",
    captions_json: {
      user_caption: "Pending caption",
      photo_fusion: { other: true, tags: ["原标签"] },
    },
  });
});
it("coalesces only never-sent offline drafts and keeps the first observed base", () => {
  const id = queue(),
    first = payload(id);
  expect(canEditQueuedTags(pendingTagSet(t.db, photoId))).toBe(true);
  expect(
    queuePhotoTags(t.db, scope, "hashA", source, [{ name: "改过的草稿" }]),
  ).toBe(id);
  expect(payload(id).request.operation_id).not.toBe(first.request.operation_id);
  expect(payload(id).request.base).toEqual(source.tags);
  expect(payload(id).request.tags).toEqual([{ name: "改过的草稿" }]);
  expect(t.db.all(sql`SELECT id FROM outbox`)).toHaveLength(1);
});
it("a late read or old receipt cannot replace a newer decimal revision beyond JS integer precision", () => {
  rememberPhotoTags(t.db, scope, reply);
  rememberPhotoTags(t.db, scope, { ...source, revision: "90071992547409998" });
  expect(photoTagSnapshot(t.db, scope, photoId)).toEqual(reply);
  const saved = t.db.get<{ payload: string }>(
    sql`SELECT payload FROM remote_photo_detail WHERE photo_id=${photoId}`,
  );
  expect(parseJson(saved?.payload ?? "null")).toMatchObject({
    captions_json: { photo_fusion: { tags: ["手机标签"] } },
  });
});
it("persists the sent boundary before HTTP and never coalesces an ambiguous reply", async () => {
  const id = queue(),
    original = payload(id).request;
  await drainOutbox(
    t.db,
    executor({
      setPhotoTags: async () => {
        expect(payload(id).sent).toBe(true);
        throw new Error("reply lost after native commit");
      },
    }),
    { now: () => 1000 },
  );
  expect(() =>
    queuePhotoTags(t.db, scope, "hashA", source, [{ name: "different" }]),
  ).toThrow("alreadyPending");
  const setPhotoTags = jest.fn(async (p: OutboxPayload<"tag_set">) => {
    expect(p.request).toEqual(original);
    return reply;
  });
  await drainOutbox(t.db, executor({ setPhotoTags }), { now: () => 40000 });
  expect(setPhotoTags).toHaveBeenCalledTimes(1);
  expect(photoTagSnapshot(t.db, scope, photoId)).toEqual(reply);
  expect(pendingTagSet(t.db, photoId)).toBeNull();
});
it("does not erase the sent boundary when reclaiming an interrupted process", async () => {
  const id = queue(),
    p = payload(id);
  t.db.run(
    sql`UPDATE outbox SET state='inflight',inflight_at=1,payload=${JSON.stringify({ ...p, sent: true })} WHERE id=${id}`,
  );
  await drainOutbox(
    t.db,
    executor({
      setPhotoTags: async () => {
        expect(canEditQueuedTags(pendingTagSet(t.db, photoId))).toBe(false);
        return reply;
      },
    }),
    { now: () => 61001 },
  );
  expect(pendingTagSet(t.db, photoId)).toBeNull();
});
it("refuses another account before sending and preserves its scoped request", async () => {
  const id = queue(),
    setPhotoTags = jest.fn(async () => reply);
  await drainOutbox(
    t.db,
    executor({ fileScope: () => ({ ...scope, ownerId: 2 }), setPhotoTags }),
  );
  expect(setPhotoTags).not.toHaveBeenCalled();
  expect(row(id).state).toBe("conflict");
  expect(payload(id).scope).toEqual(scope);
});
it("rejects a mismatched response identity without poisoning the source cache", async () => {
  const id = queue();
  await drainOutbox(
    t.db,
    executor({
      setPhotoTags: async () => ({ ...reply, incarnation: "d".repeat(32) }),
    }),
  );
  expect(row(id).state).toBe("conflict");
  expect(photoTagSnapshot(t.db, scope, photoId)).toEqual(source);
});
it("retains all tag conflict evidence and cannot use a metadata-style base override", async () => {
  const id = queue(),
    requested = payload(id).request.tags;
  await drainOutbox(
    t.db,
    executor({
      setPhotoTags: async () => {
        throw new ApiError(
          409,
          "/photo-tags/",
          "changed",
          {
            code: "fusion_tag_conflict",
            context: { base: source, current: reply, requested },
          },
          "电脑标签已更改",
        );
      },
    }),
  );
  expect(reviewRecord(row(id).last_error)?.tags).toEqual({
    base: source,
    current: reply,
    requested,
  });
  expect(() => resolveOutbox(t.db, id, "phone")).toThrow("reconfirm");
  expect(payload(id).request.base).toEqual(source.tags);
});
it("an explicitly confirmed re-edit uses a new id and fresh base even if desired names stay the same", async () => {
  const id = queue(),
    before = payload(id);
  await drainOutbox(
    t.db,
    executor({
      setPhotoTags: async () => {
        throw new ApiError(409, "/photo-tags/", "changed");
      },
    }),
  );
  rememberPhotoTags(t.db, scope, reply);
  expect(() =>
    queuePhotoTags(t.db, scope, "hashA", reply, before.request.tags),
  ).toThrow("alreadyPending");
  expect(
    queuePhotoTags(t.db, scope, "hashA", reply, before.request.tags, id),
  ).toBe(id);
  expect(payload(id).request.operation_id).not.toBe(
    before.request.operation_id,
  );
  expect(payload(id).request.base).toEqual(reply.tags);
  expect(payload(id).sent).toBeUndefined();
  expect(row(id).state).toBe("pending");
});
it("a recycled photo identity cannot be used to rebind a retained tag edit", () => {
  const id = queue(),
    changed = { ...source, incarnation: "d".repeat(32) };
  rememberPhotoTags(t.db, scope, changed);
  expect(() => queuePhotoTags(t.db, scope, "hashA", source, [])).toThrow(
    "refreshRequired",
  );
  t.db.run(sql`UPDATE outbox SET state='conflict' WHERE id=${id}`);
  expect(() => queuePhotoTags(t.db, scope, "hashA", changed, [], id)).toThrow(
    "photoChanged",
  );
});
it("parks an unauthorized tag edit while independent metadata still drains", async () => {
  const id = queue();
  enqueueOutbox(t.db, "favorite", { imageHashes: ["hashA"], favorite: true });
  const favorite = jest.fn(async () => {});
  const result = await drainOutbox(
    t.db,
    executor({
      favorite,
      setPhotoTags: async () => {
        throw new ApiError(403, "/photo-tags/", "read only");
      },
    }),
  );
  expect(result).toMatchObject({ replayed: 1, conflicted: 1 });
  expect(favorite).toHaveBeenCalledTimes(1);
  expect(row(id).state).toBe("conflict");
});
