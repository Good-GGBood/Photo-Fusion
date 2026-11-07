import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../transport/client";
import {
  FusionPhotoTagsChange,
  FusionTagSelection,
} from "../schemas/fusionTags";
import {
  fetchFusionPhotoTags,
  fetchFusionTagChoices,
  setFusionPhotoTags,
} from "../endpoints/fusionTags";

const id = "afafafaf-1111-4111-8111-111111111111";
const tag = { id: 9, name: "旅行", incarnation: "a".repeat(32) };
const snapshot = {
  photo_id: id,
  incarnation: "b".repeat(32),
  revision: "90071992547409999",
  tags: [tag],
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
      baseUrl: "https://computer.test",
      tokens: {
        getAccessToken: () => null,
        getRefreshToken: () => null,
        setAccessToken: () => {},
        clearTokens: () => {},
      },
      fetch,
    }),
  };
}
describe("Photo Fusion native tags", () => {
  it("reads the authoritative UUID/incarnation snapshot with cancellation", async () => {
    const { api, fetch } = client(snapshot),
      controller = new AbortController();
    expect(await fetchFusionPhotoTags(api, id, controller.signal)).toEqual(
      snapshot,
    );
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `https://computer.test/api/photo-tags/${id}/`,
    );
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    await expect(fetchFusionPhotoTags(api, "not-a-photo")).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keeps tag incarnation and historical whitespace instead of rewriting identity", async () => {
    const { api } = client({
      ...snapshot,
      tags: [{ ...tag, name: "  Legacy tag  " }],
    });
    expect((await fetchFusionPhotoTags(api, id)).tags[0]?.name).toBe(
      "  Legacy tag  ",
    );
  });
  it("sends one typed atomic selection and preserves its operation identity", async () => {
    const { api, fetch } = client(snapshot);
    const request = {
      operation_id: "tags-stable-operation-123456",
      photo_id: id,
      incarnation: snapshot.incarnation,
      base_revision: snapshot.revision,
      base: snapshot.tags,
      tags: [tag, { name: " 手机新标签 " }],
    };
    await setFusionPhotoTags(api, request);
    const body = FusionPhotoTagsChange.parse(
      JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)),
    );
    expect(body.operation_id).toBe(request.operation_id);
    expect(body.tags).toEqual([tag, { name: "手机新标签" }]);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "https://computer.test/api/photo-tags/",
    );
    expect(fetch.mock.calls[0]?.[1]?.method).toBe("POST");
  });
  it("does not treat an incomplete existing tag identity as a new name", () => {
    expect(FusionTagSelection.safeParse({ id: 9, name: "旅行" }).success).toBe(
      false,
    );
    expect(
      FusionTagSelection.safeParse({ ...tag, incarnation: "old" }).success,
    ).toBe(false);
    expect(
      FusionTagSelection.safeParse({ ...tag, group_name: "Default" }).success,
    ).toBe(false);
    expect(FusionTagSelection.safeParse({ name: "" }).success).toBe(false);
  });
  it("paginates library-scoped choices and rejects malformed cursors before fetch", async () => {
    const data = {
      results: [{ ...tag, group_name: "我的分类", photo_count: 3 }],
      next_cursor: 100,
    };
    const { api, fetch } = client(data);
    expect(await fetchFusionTagChoices(api, id, "旅行 & 海边", 4)).toEqual(
      data,
    );
    const address = String(fetch.mock.calls[0]?.[0]);
    expect(new URL(address).searchParams.get("q")).toBe("旅行 & 海边");
    expect(new URL(address).searchParams.get("cursor")).toBe("4");
    await expect(
      fetchFusionTagChoices(api, id, "", Number.MAX_SAFE_INTEGER + 1),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("validates typed server identities rather than accepting arbitrary response data", async () => {
    const { api } = client({ ...snapshot, incarnation: "missing" });
    await expect(fetchFusionPhotoTags(api, id)).rejects.toThrow();
  });
});
