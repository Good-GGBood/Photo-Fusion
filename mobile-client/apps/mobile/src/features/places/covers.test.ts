import { readCover } from "./covers";
import { nativeMaps } from "./nativeMaps";

jest.mock("./nativeMaps", () => ({ nativeMaps: { cover: jest.fn().mockResolvedValue("sample") } }));

beforeEach(() => { jest.clearAllMocks(); });

const location = { key: "x", title: "", latitude: 30, longitude: 120, ids: ["device-1", "device-2"] };

it("resolves only the chosen local cover using its media kind", async () => {
  expect(await readCover(location, undefined, "", 0)).toBe("sample");
  expect(nativeMaps?.cover).toHaveBeenCalledWith("image:1", "", 0);
  await readCover({ ...location, coverId: "device-2", localVideo: true }, undefined, "token", 1);
  expect(nativeMaps?.cover).toHaveBeenCalledWith("video:2", "token", 1);
  expect(await readCover({ ...location, coverId: "device-2/other" }, undefined, "", 0)).toBeNull();
});

it("does not fall through to the phone media store for account photos", async () => {
  const resolve = jest.fn().mockResolvedValue(null);
  expect(await readCover({ ...location, coverId: "device-2" }, resolve, "", 0)).toBeNull();
  expect(resolve).toHaveBeenCalledWith("device-2");
  expect(nativeMaps?.cover).not.toHaveBeenCalled();
});
