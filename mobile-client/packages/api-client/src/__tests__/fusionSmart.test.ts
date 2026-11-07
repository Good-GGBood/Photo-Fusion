import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../transport/client";
import {
  fetchFusionSmartAlbums,
  fetchFusionSmartPhotos,
} from "../endpoints/fusionSmart";
import {
  FusionSmartAlbumsPage,
  FusionSmartPhotosPage,
} from "../schemas/fusionSmart";

const photo = {
  id: "11111111-1111-4111-8111-111111111111",
  image_hash: "native_photo",
  aspectRatio: 1.5,
};
const definition = {
  id: 19,
  title: "Saved native rule",
  description: "Existing desktop rule",
  match: "all",
  rule_count: 1,
  definition_revision: "a".repeat(64),
  library_name: "Main",
  rules: [
    { field: "favorite", operator: "is", value: true, value_label: null },
  ],
};
const summary = {
  ...definition,
  photo_count: 1,
  error: null,
  cover_photos: [photo],
};
const list = {
  results: [summary],
  count: 12,
  next_cursor: "signed.next",
  evaluated_at: 1_800_000_000,
};
const page = {
  album: definition,
  results: [photo],
  photo_count: 1,
  next_cursor: null,
  evaluated_at: 1_800_000_000,
};
function client(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        headers: { "content-type": "application/json" },
      }),
  );
  return {
    fetch,
    api: createApiClient({
      baseUrl: "https://test.local",
      tokens: {
        getAccessToken: () => "token",
        getRefreshToken: () => null,
        setAccessToken: () => {},
        clearTokens: () => {},
      },
      fetch,
    }),
  };
}
describe("native smart rule albums", () => {
  it("preserves the opaque signed cursor and cancellation through the shared API layer", async () => {
    const { api, fetch } = client(list),
      controller = new AbortController();
    const result = await fetchFusionSmartAlbums(
      api,
      "a.+/signed",
      5,
      controller.signal,
    );
    expect(result.results[0]?.id).toBe(19);
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/api/smart-albums/");
    expect(url.searchParams.get("cursor")).toBe("a.+/signed");
    expect(url.searchParams.get("page_size")).toBe("5");
    expect(fetch.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
  it("rejects invalid ids and unbounded pages before issuing a request", async () => {
    const { api, fetch } = client(page);
    await expect(fetchFusionSmartAlbums(api, null, 11)).rejects.toThrow();
    await expect(fetchFusionSmartAlbums(api, "")).rejects.toThrow();
    await expect(fetchFusionSmartPhotos(api, Number.NaN)).rejects.toThrow();
    await expect(fetchFusionSmartPhotos(api, 19, null, 1001)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("reads the exact native definition, photo ids and pinned evaluation time", async () => {
    const { api, fetch } = client(page);
    const value = await fetchFusionSmartPhotos(api, 19);
    expect(value.album.rules).toEqual(definition.rules);
    expect(value.results[0]?.id).toBe(photo.id);
    expect(value.evaluated_at).toBe(1_800_000_000);
    expect(String(fetch.mock.calls[0]?.[0])).toContain(
      "/smart-albums/19/?page_size=100",
    );
  });
  it("rejects a response from another rule album", async () => {
    const { api } = client({ ...page, album: { ...definition, id: 20 } });
    await expect(fetchFusionSmartPhotos(api, 19)).rejects.toThrow(
      "identity mismatch",
    );
  });
  it("an unavailable native rule stays an explicit error, never a false empty count", () => {
    const invalid = {
      ...summary,
      error: "Check the rule on the computer",
      photo_count: null,
      cover_photos: [],
    };
    expect(
      FusionSmartAlbumsPage.parse({ ...list, results: [invalid] }).results[0]
        ?.photo_count,
    ).toBeNull();
    expect(
      FusionSmartAlbumsPage.safeParse({
        ...list,
        results: [{ ...invalid, error: null }],
      }).success,
    ).toBe(false);
  });
  it("rejects repeated album/photo identities and incomplete definitions", () => {
    expect(
      FusionSmartAlbumsPage.safeParse({ ...list, results: [summary, summary] })
        .success,
    ).toBe(false);
    expect(
      FusionSmartPhotosPage.safeParse({
        ...page,
        photo_count: 2,
        results: [photo, photo],
      }).success,
    ).toBe(false);
    expect(
      FusionSmartPhotosPage.safeParse({
        ...page,
        album: { ...definition, rules: [] },
      }).success,
    ).toBe(false);
  });
  it("rejects unsafe timestamps and malformed rule revisions", () => {
    expect(
      FusionSmartAlbumsPage.safeParse({
        ...list,
        evaluated_at: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
    expect(
      FusionSmartPhotosPage.safeParse({
        ...page,
        album: { ...definition, definition_revision: "bad" },
      }).success,
    ).toBe(false);
  });
});
