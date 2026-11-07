import { describe, expect, it } from "vitest";
import { searchPhotos } from "../endpoints";
import { fakeServer } from "./harness";

const photo = { id: "11111111-1111-4111-8111-111111111111", image_hash: "search-photo", aspectRatio: 1, type: "image" };
const statuses = [
  { mode: "semantic", reason: null },
  { mode: "metadata", reason: "unsupported_language" },
  { mode: "metadata", reason: "no_index" },
  { mode: "metadata", reason: "native_unavailable" },
];

describe("Photo Fusion search response status", () => {
  for (const grouped of [false, true]) {
    const results = grouped ? [{ date: null, location: "", items: [photo] }] : [photo];
    it.each(statuses)(`preserves actual status %j in ${grouped ? "grouped" : "flat"} results despite a stale preference`, async status => {
      const { client } = fakeServer({ results, fusion_search: { ...status, active_model: 0, detail: "private engine path" } });
      const parsed = await searchPhotos(client, "query", !grouped);
      expect(parsed.photosFlat[0]?.id).toBe(photo.id);
      expect(parsed.photosGroupedByDate).toHaveLength(grouped ? 1 : 0);
      expect(parsed.fusionSearch).toEqual(status);
      expect(parsed.fusionSearch).not.toHaveProperty("detail");
      expect(parsed.fusionSearch).not.toHaveProperty("active_model");
    });
    it.each([null, false, [], "unknown", {}, { mode: "semantic", reason: "no_index" }, { mode: "metadata", reason: "future_reason" }])(
      `ignores optional unknown/malformed status %j but retains ${grouped ? "grouped" : "flat"} photos`, async status => {
        const { client } = fakeServer({ results, fusion_search: status });
        const parsed = await searchPhotos(client, "query", grouped);
        expect(parsed.photosFlat[0]?.id).toBe(photo.id);
        expect(parsed).not.toHaveProperty("fusionSearch");
      }
    );
    it(`keeps ${grouped ? "grouped" : "flat"} legacy responses unchanged`, async () => {
      const { client } = fakeServer({ results });
      expect(await searchPhotos(client, "query", grouped)).not.toHaveProperty("fusionSearch");
    });
  }
  it("retains fallback status when the result is empty", async () => {
    const { client } = fakeServer({ results: [], fusion_search: statuses[2] });
    const parsed = await searchPhotos(client, "query", true);
    expect(parsed.photosFlat).toEqual([]);
    expect(parsed.fusionSearch).toEqual(statuses[2]);
  });
  it("still rejects invalid required photo data, even with a valid status", async () => {
    const { client } = fakeServer({ results: [{ invalid: true }], fusion_search: statuses[0] });
    await expect(searchPhotos(client, "query", true)).rejects.toThrow();
  });
});
