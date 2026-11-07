import { describe, expect, it } from "vitest";
import { PhotoFusionUploadSession } from "../schemas/upload";
import { beginPhotoFusionUpload, fetchPhotoFusionUpload } from "../endpoints";
import { createApiClient } from "../transport";

const session = {
  protocol: "photo-fusion-upload-v1",
  upload_id: "a".repeat(32),
  md5: "b".repeat(32),
  size: 1000,
  offset: 400,
  state: "uploading",
  chunk_bytes: 2 * 1024 * 1024,
};
describe("durable Photo Fusion upload contract", () => {
  it.each([
    { offset: -1 },
    { offset: 1001 },
    { size: 0 },
    { state: "done" },
    { chunk_bytes: 0 },
    { chunk_bytes: 4 * 1024 * 1024 },
    { upload_id: "../../other" },
    { md5: "wrong" },
    { protocol: "other" },
  ])("rejects incompatible offsets, identities and chunk limits: %o", override => {
    expect(PhotoFusionUploadSession.safeParse({ ...session, ...override }).success).toBe(false);
  });
  it("reuses transport refresh and sends exact fingerprints with the caller cancellation signal", async () => {
    const jwt = (exp: number) => `e30.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.sig`;
    let access = jwt(1);
    const fresh = jwt(Math.floor(Date.now() / 1000) + 3600);
    const calls: { url: string; init?: RequestInit }[] = [];
    const client = createApiClient({
      baseUrl: "https://test.local",
      tokens: {
        getAccessToken: () => access,
        getRefreshToken: () => "refresh",
        setAccessToken: value => {
          access = value;
        },
        clearTokens: () => {},
      },
      fetch: async (input, init) => {
        const url = String(input);
        calls.push({ url, init });
        return new Response(JSON.stringify(url.endsWith("/auth/token/refresh/") ? { access: fresh } : session), {
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const signal = new AbortController().signal;
    await expect(
      beginPhotoFusionUpload(client, { md5: session.md5, size: session.size }, signal)
    ).resolves.toMatchObject({ offset: 400 });
    await expect(fetchPhotoFusionUpload(client, session.upload_id, signal)).resolves.toMatchObject({
      upload_id: session.upload_id,
    });
    expect(calls.filter(call => call.url.includes("/auth/token/refresh/"))).toHaveLength(1);
    const request = calls.find(call => call.url.endsWith("/fusion-upload-resume/"));
    expect(request?.init?.body).toBe(JSON.stringify({ md5: session.md5, size: session.size }));
    expect(request?.init?.signal).toBe(signal);
    expect(new Headers(request?.init?.headers).get("Authorization")).toBe(`Bearer ${fresh}`);
  });
});
