import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../transport/client";
import { FusionCaptureTimeChange } from "../schemas/fusionCaptureTime";
import { fetchFusionCaptureTime, setFusionCaptureTime } from "../endpoints/fusionCaptureTime";

const id = "afafafaf-1111-4111-8111-111111111111";
const base = { epoch_ms: 0, wall_clock: "1970-01-01T08:00:00", utc_offset: "+08:00", manual: false, source_epoch_ms: -1000, revision: "a".repeat(64) };
function client(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }));
  return { fetch, api: createApiClient({ baseUrl: "https://computer.test", tokens: { getAccessToken: () => null, getRefreshToken: () => null, setAccessToken: () => {}, clearTokens: () => {} }, fetch }) };
}
describe("native capture-time contract", () => {
  it("fetches a validated computer-local time with epoch0/pre1970 source", async () => {
    const c = client(base); expect(await fetchFusionCaptureTime(c.api, id)).toEqual(base);
    expect(String(c.fetch.mock.calls[0]?.[0])).toContain(`/photos/${id}/capture-time/`);
  });
  it("validates identity before any network request", async () => { const c = client(base); await expect(fetchFusionCaptureTime(c.api, "invalid")).rejects.toThrow(); expect(c.fetch).not.toHaveBeenCalled(); });
  it("rejects unknown request fields and reset with an accidental set value", () => {
    const identity = { operation_id: "test-operation-1234567890", base_revision: base.revision };
    expect(FusionCaptureTimeChange.safeParse({ ...identity, action: "reset", wall_clock: base.wall_clock }).success).toBe(false);
    expect(FusionCaptureTimeChange.parse({ ...identity, action: "reset" }).action).toBe("reset");
  });
  it("sends PATCH with the unchanged durable operation identity and rejects an invalid receipt", async () => {
    const c = client({ invalid: true });
    const request = { operation_id: "test-operation-1234567890", base_revision: base.revision, action: "set" as const, wall_clock: "1969-12-31T23:59:59", utc_offset: "+00:00" };
    await expect(setFusionCaptureTime(c.api, id, request)).rejects.toThrow();
    expect(c.fetch.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(JSON.parse(String(c.fetch.mock.calls[0]?.[1]?.body))).toEqual(request);
  });
});
