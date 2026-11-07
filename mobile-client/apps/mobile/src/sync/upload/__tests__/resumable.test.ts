/** @jest-environment node */
import { createApiClient, type PhotoFusionUploadSession } from "@librephotos/api-client";
import { resumeUpload, type ChunkSource, type ChunkSender } from "../resumable";
import type { UploadProgress } from "../transport";
const start: PhotoFusionUploadSession = { protocol: "photo-fusion-upload-v1", upload_id: "a".repeat(32), md5: "b".repeat(32), size: 12, offset: 0, state: "uploading", chunk_bytes: 4 };
function setup() {
  const row = { ...start };
  const source: ChunkSource = {
    read: jest.fn(async (offset, length) => ({ uri: `file:///chunk-${offset}-${length}`, dispose: jest.fn(async () => {}) })),
    unchanged: jest.fn(async () => true),
  };
  const client = createApiClient({ baseUrl: "https://test.local", tokens: { getAccessToken: () => "access", getRefreshToken: () => "refresh", setAccessToken: () => {}, clearTokens: () => {} },
    fetch: async () => new Response(JSON.stringify(row), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
  const send: ChunkSender = jest.fn(async input => { row.offset = input.offset + input.length; return { upload_id: row.upload_id, offset: row.offset }; });
  return { row, source, client, send };
}
async function firstChunk(source: ChunkSource) {
  const result = jest.mocked(source.read).mock.results[0];
  if (!result || result.type !== "return") throw new Error("No chunk read");
  return result.value;
}
it("resumes a new worker from bytes accepted before a lost native response without retransmitting that chunk", async () => {
  const env = setup();
  const interrupted: ChunkSender = async input => { env.row.offset = input.offset + input.length; throw new Error("response lost"); };
  await expect(resumeUpload({ ...env, session: start, send: interrupted })).rejects.toThrow("response lost");
  expect(env.row.offset).toBe(4);
  const previous = await firstChunk(env.source);
  expect(previous.dispose).toHaveBeenCalledTimes(1);
  jest.mocked(env.source.read).mockClear();
  const progress = jest.fn<void, [UploadProgress]>();
  const result = await resumeUpload({ ...env, session: { ...env.row }, onProgress: progress });
  expect(jest.mocked(env.source.read).mock.calls).toEqual([[4, 4], [8, 4]]);
  expect(progress.mock.calls[0][0]).toEqual({ sent: 4, total: 12 });
  expect(result).toEqual({ uploadId: start.upload_id, md5: start.md5 });
});
it("uses a newly observed server offset rather than an obsolete local progress value", async () => {
  const env = setup(); env.row.offset = 8;
  await resumeUpload({ ...env, session: { ...start, offset: 4 } });
  expect(jest.mocked(env.source.read).mock.calls).toEqual([[8, 4]]);
});
it("rejects an incompatible session identity and never reads or sends local original bytes", async () => {
  const env = setup(); env.row.md5 = "c".repeat(32);
  await expect(resumeUpload({ ...env, session: start })).rejects.toThrow("identity");
  expect(env.source.read).not.toHaveBeenCalled(); expect(env.send).not.toHaveBeenCalled();
});
it("refuses a false acknowledgement and disposes the bounded native chunk", async () => {
  const env = setup();
  await expect(resumeUpload({ ...env, session: start, send: async () => ({ upload_id: start.upload_id, offset: 3 }) })).rejects.toThrow("offset");
  const chunk = await firstChunk(env.source);
  expect(chunk.dispose).toHaveBeenCalledTimes(1); expect(env.source.unchanged).not.toHaveBeenCalled();
});
it("does not complete an original edited during the transfer", async () => {
  const env = setup(); jest.mocked(env.source.unchanged).mockResolvedValue(false);
  await expect(resumeUpload({ ...env, session: start })).rejects.toThrow("Original changed");
});
it("cancels before native upload when a read resolves after the worker was stopped", async () => {
  const env = setup(); const controller = new AbortController(); const dispose = jest.fn(async () => {});
  jest.mocked(env.source.read).mockImplementation(async () => { controller.abort(); return { uri: "file:///chunk", dispose }; });
  await expect(resumeUpload({ ...env, session: start, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(env.send).not.toHaveBeenCalled(); expect(dispose).toHaveBeenCalledTimes(1);
});
it("replays an already completed session without uploading any original bytes", async () => {
  const env = setup();
  const result = await resumeUpload({ ...env, session: { ...start, offset: 12, state: "done" } });
  expect(result.md5).toBe(start.md5); expect(env.source.read).not.toHaveBeenCalled(); expect(env.send).not.toHaveBeenCalled();
});
it("stops when a server loses bytes it already acknowledged rather than looping retransmissions", async () => {
  const env = setup();
  await expect(resumeUpload({ ...env, session: { ...start, offset: 4 } })).rejects.toThrow("backwards");
  expect(env.send).not.toHaveBeenCalled(); expect(env.source.read).not.toHaveBeenCalled();
});
