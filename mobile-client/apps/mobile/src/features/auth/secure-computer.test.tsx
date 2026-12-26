import { Alert, NativeModules, Platform } from "react-native";
import { authorizeComputer } from "./secure-computer";

const host = "https://192.168.10.20:8000";
const receiver = "https://192.168.10.20:8765";
const pin = "0123456789abcdef".repeat(4);
const os = Platform.OS;
const inspect = jest.fn();
const approve = jest.fn();

beforeEach(() => {
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  Object.defineProperty(NativeModules, "PhotoFusionTls", {
    configurable: true,
    value: { inspect, approve },
  });
  inspect.mockReset().mockResolvedValue({ pin, known: false, changed: false });
  approve.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  jest.restoreAllMocks();
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  delete NativeModules.PhotoFusionTls;
});

it("displays all five comparison groups and remembers nothing on cancel", async () => {
  const dialog = jest.spyOn(Alert, "alert").mockImplementation((_title, _body, buttons) => {
    buttons?.[0].onPress?.();
  });
  expect(await authorizeComputer(host)).toBe("tlsCancelled");
  expect(dialog.mock.calls[0][1]).toContain("0123 4567 89AB CDEF 0123");
  expect(approve).not.toHaveBeenCalled();
});

it("uses a fresh check of the full fingerprint for the receiver", async () => {
  jest.spyOn(Alert, "alert").mockImplementation((_title, _body, buttons) => {
    buttons?.[1].onPress?.();
  });
  approve.mockResolvedValue(false);
  expect(await authorizeComputer(receiver)).toBe("tlsChanged");
  expect(approve).toHaveBeenCalledWith(receiver, pin);
});

it("refuses replacement of an approved address even by another known key", async () => {
  inspect.mockResolvedValue({ pin, known: true, changed: true });
  expect(await authorizeComputer(host)).toBe("tlsChanged");
  expect(approve).not.toHaveBeenCalled();
});

it("blocks a key change after discovery, even with an identical displayed prefix", async () => {
  expect(await authorizeComputer(host, pin.slice(0, -1) + "a")).toBe("tlsChanged");
  expect(approve).not.toHaveBeenCalled();
});

it("refuses cleartext, unavailable native checks, and malformed fingerprints", async () => {
  expect(await authorizeComputer(host.replace("https:", "http:"))).toBe("tlsUnavailable");
  expect(inspect).not.toHaveBeenCalled();
  inspect.mockResolvedValue({ pin: "invalid", known: true, changed: false });
  expect(await authorizeComputer(host)).toBe("tlsUnavailable");
  delete NativeModules.PhotoFusionTls;
  expect(await authorizeComputer(host)).toBe("tlsUnavailable");
  expect(approve).not.toHaveBeenCalled();
});

it("never treats the scanned identity as first-use approval", async () => {
  const dialog = jest.spyOn(Alert, "alert").mockImplementation((_title, _body, buttons) => {
    buttons?.[0].onPress?.();
  });
  expect(await authorizeComputer(host, undefined, undefined, pin.slice(0, 20).toUpperCase())).toBe("tlsCancelled");
  expect(dialog).toHaveBeenCalledTimes(1);
  expect(approve).not.toHaveBeenCalled();
});
