/** @jest-environment node */
import { createExpoUploadTransport } from "../expo-transport";
import { observeUploadAccess, UploadPausedError } from "../access";
import {
  networkRequests,
  NetworkTimeoutError,
  NetworkUnavailableError,
} from "../../network-requests";

type Progress = { totalBytesSent: number; totalBytesExpectedToSend: number };
let mockProgress: ((data: Progress) => void) | undefined;
type Result = { status: number; body: string } | null;
const mockStart = jest.fn<Promise<Result>, []>();
const mockCancel = jest.fn<Promise<void>, []>();

jest.mock("expo-file-system/legacy", () => ({
  getInfoAsync: async () => ({ exists: true, size: 1000, md5: "a".repeat(32) }),
  FileSystemSessionType: { BACKGROUND: 0 },
  FileSystemUploadType: { MULTIPART: 1 },
  createUploadTask: (
    _url: string,
    _uri: string,
    _options: unknown,
    progress: (data: Progress) => void,
  ) => {
    mockProgress = progress;
    return { uploadAsync: mockStart, cancelAsync: mockCancel };
  },
}));
jest.mock("expo-media-library/legacy", () => ({}));

const transport = createExpoUploadTransport({
  serverAddress: () => "http://desktop.local",
  getAccessToken: async () => "token",
});
const input = {
  assetId: "a1",
  uri: "file:///photo.jpg",
  filename: "photo.jpg",
  type: "image",
  hash: "hash1",
  userId: 1,
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  networkRequests.forgetConnection();
  mockStart.mockImplementation(() => new Promise<null>(() => {}));
  mockCancel.mockResolvedValue();
});
afterEach(() => {
  networkRequests.forgetConnection();
  jest.useRealTimers();
});
const started = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

it("refuses native file upload before reading bytes when desktop upload permission is absent", async () => {
  const denied = createExpoUploadTransport({
    serverAddress: () => "http://desktop.local",
    getAccessToken: async () => "token",
    assertAllowed: () => {
      throw new UploadPausedError("upload_permission");
    },
  });
  await expect(denied.uploadFile(input)).rejects.toThrow("upload_permission");
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockCancel).not.toHaveBeenCalled();
});

it("cancels the native upload task on an access change and ignores late native progress", async () => {
  let allowed = true,
    changed = () => {};
  const check = () => {
    if (!allowed) throw new UploadPausedError("upload_permission");
  };
  const lease = observeUploadAccess(check, (listener) => {
    changed = listener;
    return () => {
      changed = () => {};
    };
  });
  const guarded = createExpoUploadTransport({
    serverAddress: () => "http://desktop.local",
    getAccessToken: async () => "token",
    assertAllowed: check,
  });
  const progress = jest.fn();
  const pending = guarded.uploadFile(input, progress, { signal: lease.signal });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await started();
  expect(mockStart).toHaveBeenCalledTimes(1);
  allowed = false;
  changed();
  await rejected;
  expect(mockCancel).toHaveBeenCalledTimes(1);
  mockProgress?.({ totalBytesSent: 900, totalBytesExpectedToSend: 1000 });
  expect(progress).not.toHaveBeenCalled();
  lease.dispose();
  expect(jest.getTimerCount()).toBe(0);
});

it("cancels Expo's actual task interface on disconnect and ignores late progress", async () => {
  const progress = jest.fn();
  const pending = transport.uploadFile(input, progress);
  const result = expect(pending).rejects.toBeInstanceOf(
    NetworkUnavailableError,
  );
  await started();
  expect(mockStart).toHaveBeenCalledTimes(1);
  networkRequests.setConnected(false);
  await result;
  expect(mockCancel).toHaveBeenCalledTimes(1);
  mockProgress?.({ totalBytesSent: 700, totalBytesExpectedToSend: 1000 });
  expect(progress).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

it("allows a long advancing transfer but cancels after 60 seconds with no new bytes", async () => {
  const pending = transport.uploadFile(input);
  const result = expect(pending).rejects.toBeInstanceOf(NetworkTimeoutError);
  await started();
  await jest.advanceTimersByTimeAsync(59_000);
  mockProgress?.({ totalBytesSent: 10, totalBytesExpectedToSend: 1000 });
  await jest.advanceTimersByTimeAsync(59_000);
  // Repeated native callbacks at the same byte count must not keep it alive.
  mockProgress?.({ totalBytesSent: 10, totalBytesExpectedToSend: 1000 });
  await jest.advanceTimersByTimeAsync(1_000);
  await result;
  expect(mockCancel).toHaveBeenCalledTimes(1);
});

it("uses caller cancellation even when Expo cancellation itself hangs", async () => {
  mockCancel.mockImplementationOnce(() => new Promise<void>(() => {}));
  const controller = new AbortController();
  const pending = transport.uploadFile(input, undefined, {
    signal: controller.signal,
  });
  const result = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await started();
  controller.abort();
  await result;
  expect(mockCancel).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it("ignores late progress after a successful task so a completed queue row stays completed", async () => {
  mockStart.mockResolvedValueOnce({
    status: 200,
    body: JSON.stringify({ upload_id: "received-once" }),
  });
  const progress = jest.fn();
  await expect(transport.uploadFile(input, progress)).resolves.toMatchObject({
    uploadId: "received-once",
  });
  mockProgress?.({ totalBytesSent: 1000, totalBytesExpectedToSend: 1000 });
  expect(progress).not.toHaveBeenCalled();
  expect(mockCancel).not.toHaveBeenCalled();
});
