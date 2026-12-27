import { getDocumentAsync } from "expo-document-picker";
import * as FS from "expo-file-system/legacy";
import { pickMap } from "./pickMap";

jest.mock("expo-document-picker", () => ({ getDocumentAsync: jest.fn() }));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { Base64: "base64" },
  getInfoAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
}));

const chosen = (uri: string) => jest.mocked(getDocumentAsync).mockResolvedValueOnce({
  canceled: false, assets: [{ uri, name: "map.pmtiles", lastModified: 0 }],
});
const info = (size: number) => jest.mocked(FS.getInfoAsync).mockResolvedValueOnce({
  exists: true, uri: "file:///cache/app-copy", size, modificationTime: 1, isDirectory: false,
});
beforeEach(() => { jest.clearAllMocks(); });

it("does not read or delete a user document on cancellation or a missing picker copy", async () => {
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: true, assets: null });
  expect(await pickMap(jest.fn())).toBe(0);
  chosen("content://user/map.pmtiles");
  await expect(pickMap(jest.fn())).rejects.toThrow("Missing picker copy");
  expect(FS.readAsStringAsync).not.toHaveBeenCalled();
  expect(FS.deleteAsync).not.toHaveBeenCalled();
});

it("transfers the selected map in bounded chunks and releases only the cache copy", async () => {
  chosen("file:///cache/app-copy");
  info(196611);
  jest.mocked(FS.readAsStringAsync).mockResolvedValueOnce("UE1UaWxlcwN/AAAA").mockResolvedValueOnce("QUJD");
  const send = jest.fn();
  expect(await pickMap(send)).toBe(196611);
  expect(send.mock.calls).toEqual([[0, "UE1UaWxlcwN/AAAA"], [196608, "QUJD"]]);
  expect(FS.readAsStringAsync).toHaveBeenLastCalledWith("file:///cache/app-copy",
    { encoding: "base64", position: 196608, length: 3 });
  expect(FS.deleteAsync).toHaveBeenCalledWith("file:///cache/app-copy", { idempotent: true });
});

it("rejects oversized or unrelated files before sending data", async () => {
  const send = jest.fn();
  chosen("file:///cache/app-copy");
  info(96 * 1048576 + 1);
  await expect(pickMap(send)).rejects.toThrow("Invalid offline map size");
  expect(FS.readAsStringAsync).not.toHaveBeenCalled();
  chosen("file:///cache/app-copy");
  info(130);
  jest.mocked(FS.readAsStringAsync).mockResolvedValueOnce("QUJD");
  await expect(pickMap(send)).rejects.toThrow("Invalid PMTiles header");
  expect(send).not.toHaveBeenCalled();
  expect(FS.deleteAsync).toHaveBeenCalledTimes(2);
});
