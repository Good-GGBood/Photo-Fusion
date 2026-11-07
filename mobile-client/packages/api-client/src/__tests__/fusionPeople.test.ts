import { describe, it, expect, vi } from "vitest";
import { createApiClient } from "../transport/client";
import { fetchFusionPerson, fetchFusionPersonPhotos } from "../endpoints/fusionPeople";
import { labelFaces, mergePerson, renamePerson } from "../endpoints";
import { FusionPersonPhotosPage } from "../schemas/fusionPeople";

const person = { id: 41, name: "同名人物", face_url: "/media/faces/pfface_42_crop.jpg", face_photo_url: null, face_count: 2, fusion_revision: "a".repeat(64), fusion_library: "电脑图库" };
const photo = { id: "11111111-1111-4111-8111-111111111111", image_hash: "native_photo", aspectRatio: 1.5 };
const page = { person, results: [photo], photo_count: 2, next_cursor: "signed.next", evaluated_at: 1800000000 };
function client(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
  return { fetch, api: createApiClient({ baseUrl: "https://test.local", tokens: { getAccessToken: () => "token", getRefreshToken: () => null, setAccessToken: () => {}, clearTokens: () => {} }, fetch }) };
}
describe("shared native people contracts", () => {
  it("keeps signed cursors, scope identity and abort signals intact", async () => {
    const { api, fetch } = client(page), controller = new AbortController();
    const result = await fetchFusionPersonPhotos(api, 41, "signed.+/cursor", controller.signal);
    expect(result.person.fusion_revision).toBe(person.fusion_revision);
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/api/persons/41/photos/");
    expect(url.searchParams.get("cursor")).toBe("signed.+/cursor");
    expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    await expect(fetchFusionPersonPhotos(api, 42)).rejects.toThrow("different person");
  });
  it("rejects malformed ids, unbounded/duplicate pages and missing native review stamps", async () => {
    const { api, fetch } = client(page);
    for (const id of [NaN, 0, -1, Infinity, Number.MAX_SAFE_INTEGER + 1]) await expect(fetchFusionPerson(api, id)).rejects.toThrow();
    await expect(fetchFusionPersonPhotos(api, 41, "")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(FusionPersonPhotosPage.safeParse({ ...page, results: [photo, photo] }).success).toBe(false);
    expect(FusionPersonPhotosPage.safeParse({ ...page, person: { ...person, fusion_revision: undefined } }).success).toBe(false);
    expect(FusionPersonPhotosPage.safeParse({ ...page, results: Array.from({ length: 101 }, () => photo) }).success).toBe(false);
  });
  it("sends the displayed face/person proof and explicit id instead of resolving a same-name person implicitly", async () => {
    const { api, fetch } = client({ id: 41, status: true, results: [], updated: [], not_updated: [] });
    const proof = { fusion_operation_id: "durable-people-operation-1234", fusion_preconditions: { faces: { 42: "b".repeat(64) }, persons: { 41: person.fusion_revision } } };
    await labelFaces(api, [42], person.name, { ...proof, personId: 41 });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ face_ids: [42], person_name: person.name, person_id: 41, ...proof });
    await renamePerson(api, 41, "新姓名", { baseName: person.name });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({ newPersonName: "新姓名", fusion_base_name: person.name });
  });
  it("merges by stable native ids with both displayed person stamps", async () => {
    const { api, fetch } = client({ moved: 1, photo_count: 1, write_queued: false });
    const proof = { fusion_operation_id: "durable-merge-operation-1234", fusion_preconditions: { persons: { 41: person.fusion_revision, 45: "c".repeat(64) } } };
    await mergePerson(api, 41, 45, proof);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({ person: 45, ...proof });
  });
});
