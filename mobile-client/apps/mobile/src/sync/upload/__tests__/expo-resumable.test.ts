/** @jest-environment node */
import { createApiClient } from "@librephotos/api-client";
import { createExpoUploadTransport } from "../expo-transport";
import { networkRequests } from "../../network-requests";

const mockOriginal = Buffer.alloc(5 * 1024 * 1024 + 37, 73);
const mockFiles = new Map<string, Buffer>();
const mockRanges: string[] = [];
const mockReadLengths: number[] = [];
let mockOffset = 2 * 1024 * 1024;
let mockDeny = false;
let mockStoredMd5 = "a".repeat(32);
const mockUpload = jest.fn(async () => ({ status: 200, body: "" }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/", EncodingType: { Base64: "base64" }, FileSystemSessionType: { BACKGROUND: 0 }, FileSystemUploadType: { MULTIPART: 1 },
  getInfoAsync: async () => ({ exists: true, size: mockOriginal.length, md5: mockStoredMd5 }),
  makeDirectoryAsync: async () => {}, deleteAsync: async (uri: string) => { mockFiles.delete(uri); },
  readAsStringAsync: async (_uri: string, options: { position: number; length: number }) => { mockReadLengths.push(options.length); return mockOriginal.subarray(options.position, options.position + options.length).toString("base64"); },
  writeAsStringAsync: async (uri: string, value: string) => { mockFiles.set(uri, Buffer.from(value, "base64")); },
  createUploadTask: (_url: string, uri: string, options: { headers: Record<string, string>; parameters: { upload_id: string; offset: string } }) => ({
    uploadAsync: async () => {
      await mockUpload();
      const data = mockFiles.get(uri); if (!data) throw new Error("Missing native chunk file");
      const offset = Number(options.parameters.offset); expect(offset).toBe(mockOffset);
      expect(data.equals(mockOriginal.subarray(offset, offset + data.length))).toBe(true);
      mockRanges.push(options.headers["Content-Range"]); mockOffset += data.length;
      return { status: 200, body: JSON.stringify({ upload_id: options.parameters.upload_id, offset: mockOffset }) };
    }, cancelAsync: async () => {},
  }),
}));
jest.mock("expo-media-library/legacy", () => ({}));

const row = () => ({ protocol: "photo-fusion-upload-v1", upload_id: "b".repeat(32), md5: "a".repeat(32), size: mockOriginal.length, offset: mockOffset, state: "uploading", chunk_bytes: 2 * 1024 * 1024 });
function subject() {
  const client = createApiClient({ baseUrl: "http://desktop.local", tokens: { getAccessToken: () => "token", getRefreshToken: () => "refresh", setAccessToken: () => {}, clearTokens: () => {} },
    fetch: async () => new Response(JSON.stringify(mockDeny ? { detail: "forbidden" } : row()), { status: mockDeny ? 403 : 200, headers: { "Content-Type": "application/json" } }),
  });
  return createExpoUploadTransport({ apiClient: client, serverAddress: () => "http://desktop.local", getAccessToken: async () => "token" });
}
const input = { assetId: "photo", uri: "file:///original.jpg", filename: "original.jpg", type: "image", hash: "a".repeat(32) + "1", userId: 1 };
beforeEach(() => { mockOffset = 2 * 1024 * 1024; mockDeny = false; mockStoredMd5 = "a".repeat(32); mockRanges.length = 0; mockReadLengths.length = 0; mockFiles.clear(); jest.clearAllMocks(); networkRequests.forgetConnection(); });
it("uses only bounded reads/native chunk files, exact full-file ranges and server-confirmed resume offsets", async () => {
  await expect(subject().uploadFile(input)).resolves.toEqual({ uploadId: "b".repeat(32), md5: "a".repeat(32) });
  expect(mockReadLengths).toEqual([2 * 1024 * 1024, 1024 * 1024 + 37]);
  expect(mockRanges).toEqual([`bytes 2097152-4194303/${mockOriginal.length}`, `bytes 4194304-${mockOriginal.length - 1}/${mockOriginal.length}`]);
  expect(mockFiles.size).toBe(0);
});
it("does not downgrade a denied managed upload into an unscoped legacy upload", async () => {
  mockDeny = true;
  await expect(subject().uploadFile(input)).rejects.toMatchObject({ status: 403 });
  expect(mockUpload).not.toHaveBeenCalled(); expect(mockFiles.size).toBe(0);
});
it("does not report success when the original changes after its chunks were sent", async () => {
  mockUpload.mockImplementation(async () => { mockStoredMd5 = "c".repeat(32); return { status: 200, body: "" }; });
  await expect(subject().uploadFile(input)).rejects.toThrow("Original changed");
  expect(mockFiles.size).toBe(0);
  mockUpload.mockResolvedValue({ status: 200, body: "" });
});
