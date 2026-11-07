/** @jest-environment node */
import { sql } from "drizzle-orm";
import { ApiError } from "@librephotos/api-client";
import { createTestDb, type TestDb } from "@/db/test-db";
import { renamePerson } from "../actions";
import { parkOutbox, resolveOutbox, reviewRecord } from "../conflicts";
import { applyPersonsPage } from "@/sync/remote/applier";
import { nextOutboxRow } from "../outbox";
import type { OutboxRow } from "../types";
let t: TestDb;
beforeEach(() => { t = createTestDb(); t.db.run(sql`INSERT INTO person(id,name,face_count) VALUES(5,'Original',2)`); });
afterEach(() => t.close());
const row = (id: number) => t.db.get(sql`SELECT * FROM outbox WHERE id=${id}`) as OutboxRow;
const delta = () => applyPersonsPage(t.db, { v: 1, items: [{ id: 5, name: "Computer", kind: "CLUSTER", face_count: 2, cover_photo_hash: "crop", last_modified: 2000 }], tombstones: [], next_cursor: "next", server_time: "2026-10-25T00:00:00Z" }, 2000);
const conflict = () => new ApiError(409, "/persons/5/", "conflict", { errors: [{ code: "fusion_metadata_conflict", message: "changed" }], conflicts: [{ person_id: 5, field: "person_name", base: "Original", current: "Computer", requested: "Phone" }] }, "changed");
it("keeps an unsent person name across background deltas and stops a later rename overtaking a conflict", () => {
  const first = renamePerson(t.db, { personId: 5, name: "Phone" });
  expect(JSON.parse(row(first.outboxId).payload ?? "")).toMatchObject({ base: "Original", name: "Phone" });
  delta(); expect(t.db.get(sql`SELECT name FROM person WHERE id=5`)).toEqual({ name: "Phone" });
  parkOutbox(t.db, row(first.outboxId), conflict());
  renamePerson(t.db, { personId: 5, name: "Later" }); expect(nextOutboxRow(t.db)).toBeNull();
  expect(reviewRecord(row(first.outboxId).last_error)?.category).toBe("metadata");
});
it("choosing the computer updates the person name and removes the obsolete intent", () => {
  const result = renamePerson(t.db, { personId: 5, name: "Phone" }); parkOutbox(t.db, row(result.outboxId), conflict());
  resolveOutbox(t.db, result.outboxId, "computer");
  expect(row(result.outboxId)).toBeUndefined(); expect(t.db.get(sql`SELECT name FROM person WHERE id=5`)).toEqual({ name: "Computer" });
});
it("choosing the phone rebases its intended name against the current computer name", () => {
  const result = renamePerson(t.db, { personId: 5, name: "Phone" }); parkOutbox(t.db, row(result.outboxId), conflict());
  resolveOutbox(t.db, result.outboxId, "phone");
  expect(JSON.parse(row(result.outboxId).payload ?? "")).toMatchObject({ name: "Phone", base: "Computer" });
  expect(nextOutboxRow(t.db)?.id).toBe(result.outboxId); delta(); expect(t.db.get(sql`SELECT name FROM person WHERE id=5`)).toEqual({ name: "Phone" });
});
it("a pending rename never recreates a person removed by the authoritative feed", () => {
  renamePerson(t.db, { personId: 5, name: "Phone" });
  applyPersonsPage(t.db, { v: 1, items: [], tombstones: ["5"], next_cursor: "gone", server_time: "2026-10-25T00:00:00Z" }, 2000);
  expect(t.db.get(sql`SELECT * FROM person WHERE id=5`)).toBeUndefined(); expect(nextOutboxRow(t.db)).not.toBeNull();
});
