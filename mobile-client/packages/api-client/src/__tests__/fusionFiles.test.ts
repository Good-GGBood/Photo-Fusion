import { describe, expect, it, vi } from "vitest";
import { createApiClient, ApiError, extractServerCode } from "../transport";
import {
  FusionFileJob,
  FusionFilePosition,
  FusionFileRequest,
} from "../schemas";
import * as files from "../endpoints/fusionFiles";

const photo = "bda9861c-ee75-56ef-b534-1eaf23ea1b3b";
const base = {
  name: "photo.jpg",
  folder: "pf-folder:42",
  trashed: false,
  incarnation: "a".repeat(32),
  stat: {
    device: "18446744073709551614",
    inode: "9007199254740993",
    size: "1234",
    mtime_ns: "1792803428000123456",
  },
};
const request = FusionFileRequest.parse({
  photo_id: photo,
  operation_id: "file-test-operation-0001",
  operation: "rename",
  name: "new.jpg",
  base,
});
const queued = {
  id: 51,
  operation_id: request.operation_id,
  operation: "rename",
  file_name: base.name,
  state: "queued",
  finished: false,
  result: null,
  error: null,
};
function harness(body: unknown, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
  );
  const client = createApiClient({
    baseUrl: "https://fixture.local",
    fetch,
    tokens: {
      getAccessToken: () => null,
      getRefreshToken: () => null,
      setAccessToken: () => {},
      clearTokens: () => {},
    },
  });
  return { client, fetch };
}
describe("Photo Fusion durable file contracts", () => {
  it("retains exact 64-bit physical preconditions as decimal strings", async () => {
    const { client, fetch } = harness(queued);
    const answer = await files.submitFusionFile(client, request);
    expect(answer.id).toBe(51);
    const first = fetch.mock.calls[0];
    expect(first?.[0]).toBe("https://fixture.local/api/file-operations/");
    const body: unknown = JSON.parse(String(first?.[1]?.body));
    expect(body).toEqual(request);
    expect(
      FusionFilePosition.safeParse({
        ...base,
        stat: { ...base.stat, inode: 9007199254740992 },
      }).success,
    ).toBe(false);
  });
  it("reads original source and passes native cancellation through the transport", async () => {
    const { client, fetch } = harness({ photo_id: photo, position: base });
    const controller = new AbortController();
    expect(
      (await files.fetchFusionFileSource(client, photo, controller.signal))
        .position,
    ).toEqual(base);
    expect(fetch.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    await expect(
      files.fetchFusionFileSource(client, "../../other"),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("accepts opaque authorized folder IDs and refuses caller-supplied disk paths", async () => {
    const listing = {
      path: "pf-folder:42",
      folders: [{ name: "Trip", path: "pf-folder:43", has_subfolders: false }],
      truncated: false,
    };
    const { client, fetch } = harness(listing);
    expect(
      await files.fetchFusionFileFolders(client, photo, "pf-folder:42"),
    ).toEqual(listing);
    expect(String(fetch.mock.calls[0]?.[0])).toContain("folder=pf-folder%3A42");
    await expect(
      files.fetchFusionFileFolders(client, photo, "C:/Users/other"),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("keeps preview separate from submission and validates stable receipt identity", async () => {
    const { client, fetch } = harness({
      skipped: false,
      unchanged: false,
      position: { name: "new.jpg", folder: base.folder, trashed: false },
      resources: 4,
    });
    expect((await files.previewFusionFile(client, request)).resources).toBe(4);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "https://fixture.local/api/file-operations/preview/",
    );
    expect(
      FusionFileRequest.safeParse({ ...request, operation_id: "short" })
        .success,
    ).toBe(false);
    expect(
      FusionFileRequest.safeParse({
        ...request,
        operation: "delete",
        permanent: false,
      }).success,
    ).toBe(false);
  });
  it("rejects contradictory finished states and preserves typed recovery/error details", () => {
    expect(FusionFileJob.safeParse({ ...queued, finished: true }).success).toBe(
      false,
    );
    const job = FusionFileJob.parse({
      ...queued,
      state: "needs_attention",
      finished: true,
      error: {
        code: "destination_exists",
        message: "Original retained",
        context: { destination: "other" },
      },
    });
    expect(job.error?.code).toBe("destination_exists");
  });
  it("queries and recovers the existing job instead of resubmitting its file instruction", async () => {
    const { client, fetch } = harness(queued);
    await files.fetchFusionFileJob(client, 51);
    await files.updateFusionFileJob(client, 51, "retry");
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      "https://fixture.local/api/file-operations/51/",
      "https://fixture.local/api/file-operations/51/retry/",
    ]);
    await expect(
      files.fetchFusionFileJob(client, Number.MAX_SAFE_INTEGER + 1),
    ).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("retains flat adapter conflict codes without overriding normal DRF errors", async () => {
    const body = {
      code: "fusion_file_conflict",
      detail: "Changed on computer",
      context: { base, current: { ...base, name: "computer.jpg" } },
    };
    const { client } = harness(body, 409);
    try {
      await files.submitFusionFile(client, request);
      throw new Error("Expected conflict");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      if (!(error instanceof ApiError)) throw error;
      expect(error.serverCode).toBe("fusion_file_conflict");
      expect(error.body).toEqual(body);
    }
    expect(
      extractServerCode({ code: "flat", errors: [{ code: "normal" }] }),
    ).toBe("normal");
  });
});
