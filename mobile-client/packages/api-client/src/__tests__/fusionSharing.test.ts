import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../transport/client";
import * as endpoints from "../endpoints/fusionSharing";
import { FusionShare, FusionSharePage, FusionSharedPhoto, FusionSharedPhotoPage } from "../schemas/fusionSharing";
import fixture from "./fixtures/fusion-sharing.json";

function client(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } }));
  return { fetch, api: createApiClient({ baseUrl: "https://test.local", tokens: { getAccessToken: () => "test-access", getRefreshToken: () => null, setAccessToken: () => {}, clearTokens: () => {} }, fetch }) };
}
describe("native Photo Fusion sharing", () => {
  it("parses actual isolated Windows HTTP answers without widening a normal photo contract", () => {
    expect(FusionShare.parse(fixture.share).can_download).toBe(false);
    expect(FusionSharePage.parse(fixture.list).results[0]?.mode).toBe("account");
    const page = FusionSharedPhotoPage.parse(fixture.photos);
    expect(page.next_cursor).toBeTruthy();
    expect(page.results.every(photo => photo.download_url === null && photo.latitude === null && photo.names.length === 0)).toBe(true);
    expect(page.results.every(photo => !("image_hash" in photo))).toBe(true);
  });
  it("preserves scoped IDs, signed cursors and abort signals and rejects wrong-share responses", async () => {
    const value = client(fixture.photos), controller = new AbortController();
    await endpoints.fetchFusionSharedPhotos(value.api, fixture.photos.share.id, "signed.+/next", controller.signal);
    const url = new URL(String(value.fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe(`/api/fusion-shares/${fixture.photos.share.id}/photos/`);
    expect(url.searchParams.get("cursor")).toBe("signed.+/next");
    expect(value.fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    await expect(endpoints.fetchFusionSharedPhotos(value.api, "a".repeat(32))).rejects.toThrow("different share");
    await expect(endpoints.fetchFusionSharedPhotos(value.api, "../account")).rejects.toThrow("Invalid share");
  });
  it("rejects unbounded or duplicate pages and private metadata when flags are off", () => {
    const page = FusionSharedPhotoPage.parse(fixture.photos), photo = page.results[0];
    if (!photo) throw new Error("HTTP fixture missing photo");
    expect(FusionSharedPhotoPage.safeParse({ ...page, results: [photo, photo] }).success).toBe(false);
    expect(FusionSharedPhotoPage.safeParse({ ...page, results: Array.from({ length: 101 }, () => photo) }).success).toBe(false);
    expect(FusionSharedPhotoPage.safeParse({ ...page, results: [{ ...photo, caption: "private caption" }] }).success).toBe(false);
    expect(FusionSharedPhoto.safeParse({ ...photo, image_hash: "global-unscoped-id" }).success).toBe(false);
    expect(FusionSharedPhoto.safeParse({ ...photo, preview_url: "https://other.local/private" }).success).toBe(false);
    expect(FusionSharedPhoto.safeParse({ ...photo, preview_url: photo.preview_url.replace(photo.id, "a".repeat(64)) }).success).toBe(false);
  });
  it("sends the reviewed draft and stable operation/revision for create and revoke", async () => {
    const value = client(fixture.share), draft = { mode: "link" as const, photos: ["native-photo-uuid"], password: "test-share-password", can_download: false };
    await endpoints.createFusionShare(value.api, draft, "source-bound-preview", "sharing-operation-1234567890");
    expect(JSON.parse(String(value.fetch.mock.calls[0]?.[1]?.body))).toEqual({ ...draft, preview_token: "source-bound-preview", operation_id: "sharing-operation-1234567890" });
    await endpoints.changeFusionShare(value.api, fixture.share.id, { revision: fixture.share.revision, operation_id: "revoke-operation-1234567890", action: "revoke" });
    expect(JSON.parse(String(value.fetch.mock.calls[1]?.[1]?.body))).toEqual({ revision: fixture.share.revision, operation_id: "revoke-operation-1234567890", action: "revoke" });
    await expect(endpoints.createFusionShare(value.api, draft, "", "invalid")).rejects.toThrow();
  });
});
