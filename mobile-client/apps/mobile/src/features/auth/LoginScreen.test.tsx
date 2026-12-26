import { NativeModules, Platform } from "react-native";
import { fireEvent, waitFor } from "@testing-library/react-native";
import { getIpAddressAsync } from "expo-network";
import {
  makeMockClient,
  renderWithProviders,
  jsonResponse,
} from "@/test/test-utils";
import { useSettingsStore } from "@/stores/settings";
import { useAuthStore } from "@/stores/auth";
import { serverStorage, tokenStorage } from "@/lib/tokenStorage";
import i18n from "@/i18n";
import { LoginScreen } from "./LoginScreen";

jest.mock("expo-device", () => ({ isDevice: true }));
jest.mock("expo-network", () => ({ getIpAddressAsync: jest.fn() }));

const hotspot = "https://192.168.137.1:8000";
const probe = hotspot + "/api/firsttimesetup/";
const host = () =>
  jsonResponse({ photoFusionHost: true, isFirstTimeSetup: false });
const login = () =>
  jsonResponse({
    access:
      "e30." + Buffer.from('{"user_id":17}').toString("base64url") + ".sig",
    refresh: "new-refresh",
  });
const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const originalFetch = globalThis.fetch;
beforeEach(async () => {
  request.mockReset().mockImplementation(async () => host());
  globalThis.fetch = request;
  jest
    .mocked(getIpAddressAsync)
    .mockReset()
    .mockResolvedValue("192.168.137.52");
  useSettingsStore.setState({ serverUrl: null });
  useAuthStore.setState({ status: "unauthenticated", userId: null });
  await tokenStorage.clearTokens();
  await serverStorage.clear();
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function form() {
  const ui = renderWithProviders(
    <LoginScreen />,
    makeMockClient(async () => {
      throw new Error("Should never use an existing authenticated session");
    }),
  );
  return {
    ...ui,
    fill() {
      fireEvent.changeText(ui.getByTestId("login-username"), " qa ");
      fireEvent.changeText(ui.getByTestId("login-password"), " qa password ");
    },
    submit() {
      fireEvent.press(ui.getByTestId("login-submit"));
    },
  };
}

it("needs only account and password on the hotspot, probes anonymously and saves a successful origin", async () => {
  await tokenStorage.setTokens("old", "old-refresh");
  request.mockImplementation(async (input) =>
    String(input) === probe ? host() : login(),
  );
  const ui = form();
  expect(ui.queryByTestId("login-server")).toBeNull();
  await waitFor(() =>
    expect(ui.getByTestId("login-destination").props.children).toContain(
      hotspot,
    ),
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect(await serverStorage.get()).toBeNull();
  ui.fill();
  ui.submit();
  fireEvent(ui.getByTestId("login-password"), "submitEditing");
  await waitFor(() => expect(useAuthStore.getState().userId).toBe(17));
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    probe,
    probe,
    hotspot + "/api/auth/token/obtain/",
  ]);
  for (const [url, init] of request.mock.calls) {
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    if (url === probe) expect(init?.body).toBeUndefined();
    else
      expect(JSON.parse(String(init?.body))).toEqual({
        username: "qa",
        password: " qa password ",
      });
  }
  expect(useSettingsStore.getState().serverUrl).toBe(hotspot);
  expect(await serverStorage.get()).toBe(hotspot);
  expect(await tokenStorage.getRefreshToken()).toBe("new-refresh");
});

it("prefers the previous computer and does not try another after rejection", async () => {
  useSettingsStore.setState({ serverUrl: "https://saved.test" });
  request.mockResolvedValueOnce(jsonResponse({}, 401));
  const ui = form();
  expect(ui.queryByTestId("login-server")).toBeNull();
  ui.fill();
  ui.submit();
  await waitFor(() =>
    expect(ui.getByTestId("login-error").props.children).toBe(
      i18n.t("fusion.loginCredentials"),
    ),
  );
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "https://saved.test/api/auth/token/obtain/",
  ]);
  expect(getIpAddressAsync).not.toHaveBeenCalled();
});

it("does not replace a working server on a failed manual login", async () => {
  useSettingsStore.setState({ serverUrl: "https://saved.test" });
  await serverStorage.set("https://saved.test");
  request.mockResolvedValueOnce(jsonResponse({}, 401));
  const ui = form();
  fireEvent.press(ui.getByTestId("login-change"));
  fireEvent.changeText(ui.getByTestId("login-server"), "192.168.137.1：8000");
  ui.fill();
  ui.submit();
  await waitFor(() =>
    expect(ui.getByTestId("login-error").props.children).toBe(
      i18n.t("fusion.loginCredentials"),
    ),
  );
  expect(request.mock.calls[0][0]).toBe(hotspot + "/api/auth/token/obtain/");
  expect(useSettingsStore.getState().serverUrl).toBe("https://saved.test");
  expect(await serverStorage.get()).toBe("https://saved.test");
});

it("does not probe other Wi-Fi networks and blocks loopback before sending a password", async () => {
  jest.mocked(getIpAddressAsync).mockResolvedValue("192.168.1.12");
  const ui = form();
  await ui.findByTestId("login-retry");
  fireEvent.press(ui.getByTestId("login-change"));
  fireEvent.changeText(ui.getByTestId("login-server"), "http://127.0.0.1:8000");
  ui.fill();
  ui.submit();
  expect(ui.getByTestId("login-error").props.children).toBe(
    i18n.t("fusion.loginLoopback"),
  );
  expect(request).not.toHaveBeenCalled();
});

it("keeps typed credentials local if the network changes before submit", async () => {
  const ui = form();
  await waitFor(() =>
    expect(ui.getByTestId("login-destination").props.children).toContain(
      hotspot,
    ),
  );
  ui.fill();
  jest.mocked(getIpAddressAsync).mockResolvedValue("10.1.2.3");
  ui.submit();
  await ui.findByTestId("login-retry");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1]?.body).toBeUndefined();
  expect(await serverStorage.get()).toBeNull();
});

it.each(["different service", "redirect", "offline"])(
  "offers retry without sending credentials on %s",
  async (reason) => {
    const response =
      reason === "different service" ? jsonResponse({ ready: true }) : host();
    if (reason === "redirect")
      Object.defineProperty(response, "redirected", { value: true });
    if (reason === "offline")
      request.mockRejectedValueOnce(new TypeError("offline"));
    else request.mockResolvedValueOnce(response);
    const ui = form();
    ui.fill();
    const retry = await ui.findByTestId("login-retry");
    ui.submit();
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.press(retry);
    await waitFor(() =>
      expect(ui.getByTestId("login-destination").props.children).toContain(
        hotspot,
      ),
    );
    expect(
      request.mock.calls.every(([, init]) => init?.body === undefined),
    ).toBe(true);
    expect(ui.getByTestId("login-username").props.value).toBe(" qa ");
  },
);

describe("local network computer selection", () => {
  const first = { address: "192.168.5.5", id: "0123456789abcdef" };
  const next = { address: "192.168.5.9", id: "0123456789abcd11" };
  const firstUrl = "https://" + first.address + ":8000";
  const nextUrl = "https://" + next.address + ":8000";
  const browse = jest.fn();
  const os = Platform.OS;
  const lanHost = (tag: string) => {
    const result = host();
    result.headers.set("X-Photo-Fusion-Id", tag);
    return result;
  };
  beforeEach(() => {
    Object.defineProperty(Platform, "OS", {
      configurable: true,
      value: "android",
    });
    Object.defineProperty(NativeModules, "PhotoFusionTls", {
      configurable: true,
      value: {
        inspect: async (origin: string) => {
          const response = await request(origin + "/api/firsttimesetup/", {credentials:"omit",redirect:"error"});
          return {id:response.headers.get("X-Photo-Fusion-Id"), pin:"a".repeat(64),known:true,changed:false};
        },
        approve: async () => true,
      },
    });
    Object.defineProperty(NativeModules, "PhotoFusionLan", {
      configurable: true,
      value: { browse },
    });
    browse.mockReset().mockResolvedValue([first]);
    jest.mocked(getIpAddressAsync).mockResolvedValue("192.168.5.7");
    request.mockImplementation(async (url) => {
      if (String(url).endsWith("/obtain/")) return login();
      return lanHost(String(url).startsWith(firstUrl) ? first.id : next.id);
    });
  });
  afterEach(() => {
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
    delete NativeModules.PhotoFusionLan;
    delete NativeModules.PhotoFusionTls;
  });
  it("auto-selects only a validated private LAN host, rechecks before sending and remembers its ID", async () => {
    browse.mockResolvedValue([
      first,
      first,
      { ...next, address: "127.0.0.1" },
      { ...next, address: "192.168.1.300" },
      { ...next, address: "8.8.8.8" },
      { ...next, address: "10.0.0.5@other" },
    ]);
    const ui = form();
    await waitFor(() =>
      expect(ui.getByTestId("login-destination").props.children).toContain(
        firstUrl,
      ),
    );
    expect(ui.queryByTestId("login-server")).toBeNull();
    ui.fill();
    ui.submit();
    await waitFor(() => expect(useAuthStore.getState().userId).toBe(17));
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      firstUrl + "/api/firsttimesetup/",
      firstUrl + "/api/firsttimesetup/",
      firstUrl + "/api/firsttimesetup/",
      firstUrl + "/api/auth/token/obtain/",
    ]);
    expect(await serverStorage.lanId()).toEqual(first.id);
  });
  it("waits for an explicit choice when two computers respond", async () => {
    browse.mockResolvedValue([next, first]);
    const ui = form();
    ui.fill();
    const choose = await ui.findByTestId("login-computer-1");
    ui.submit();
    expect(
      request.mock.calls.every(([, init]) => init?.body === undefined),
    ).toBe(true);
    fireEvent.press(choose);
    ui.submit();
    await waitFor(() => expect(useAuthStore.getState().userId).toBe(17));
    expect(
      request.mock.calls
        .filter(([, init]) => init?.body !== undefined)
        .map(([url]) => url),
    ).toEqual([nextUrl + "/api/auth/token/obtain/"]);
  });
  it("matches a previously selected computer after it moves to a new local address", async () => {
    useSettingsStore.setState({ serverUrl: "http://10.2.3.4:8000" });
    await serverStorage.set("http://10.2.3.4:8000", next.id);
    request.mockRejectedValueOnce(new TypeError("offline"));
    browse.mockResolvedValue([first, next]);
    const ui = form();
    await waitFor(() =>
      expect(ui.getByTestId("login-destination").props.children).toContain(
        nextUrl,
      ),
    );
    expect(await serverStorage.get()).toBe("http://10.2.3.4:8000");
    ui.fill();
    ui.submit();
    await waitFor(() => expect(useAuthStore.getState().userId).toBe(17));
    expect(await serverStorage.get()).toBe(nextUrl);
  });
  it("requires an explicit choice when another computer replaces a remembered one", async () => {
    useSettingsStore.setState({ serverUrl: firstUrl });
    await serverStorage.set(firstUrl, next.id);
    const ui = form();
    ui.fill();
    await ui.findByTestId("login-computer-0");
    ui.submit();
    expect(
      request.mock.calls.every(([, init]) => init?.body === undefined),
    ).toBe(true);
  });
  it("stops if the computer marker changes while typing", async () => {
    const ui = form();
    await waitFor(() =>
      expect(ui.getByTestId("login-destination").props.children).toContain(
        firstUrl,
      ),
    );
    ui.fill();
    request.mockResolvedValueOnce(lanHost(next.id));
    ui.submit();
    await ui.findByTestId("login-error");
    expect(
      request.mock.calls.every(([, init]) => init?.body === undefined),
    ).toBe(true);
  });
  it("keeps manual entry available when Android discovery is unavailable", async () => {
    browse.mockRejectedValue(new Error("Not available"));
    const ui = form();
    await ui.findByTestId("login-retry");
    fireEvent.press(ui.getByTestId("login-change"));
    expect(ui.getByTestId("login-server")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });
  describe("phone connection QR", () => {
    const scan = jest.fn();
    const origin = "https://192.168.10.32:8000";
    const payload = "PF1|" + origin + "|" + "A".repeat(20);
    beforeEach(() => {
      browse.mockResolvedValue([]);
      scan.mockReset().mockResolvedValue(payload);
      Object.defineProperty(NativeModules, "PhotoFusionQr", { configurable: true, value: { scan } });
    });
    afterEach(() => { delete NativeModules.PhotoFusionQr; });
    it.each(["login-scan", "login-scan-image"])("chooses a destination without submitting via %s", async id => {
      const ui = form();
      await ui.findByTestId("login-retry");
      ui.fill();
      fireEvent.press(ui.getByTestId(id));
      await waitFor(() => expect(ui.getByTestId("login-destination").props.children).toContain(origin));
      expect(scan).toHaveBeenCalledWith(id === "login-scan-image", expect.any(String));
      expect(ui.getByTestId("login-password").props.value).toBe("");
      expect(request).not.toHaveBeenCalled();
      expect(await serverStorage.get()).toBeNull();
      ui.fill();
      ui.submit();
      await waitFor(() => expect(useAuthStore.getState().userId).toBe(17));
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        origin + "/api/firsttimesetup/", origin + "/api/auth/token/obtain/",
      ]);
    });
    it("rejects an outdated code before sending credentials", async () => {
      scan.mockResolvedValue(payload.replace("AAAA", "ABCD"));
      const ui = form();
      fireEvent.press(ui.getByTestId("login-scan"));
      await waitFor(() => expect(ui.getByTestId("login-destination").props.children).toContain(origin));
      ui.fill();
      ui.submit();
      await ui.findByTestId("login-error");
      expect(request.mock.calls.every(([, init]) => init?.body === undefined)).toBe(true);
    });
    it("allows manual entry after a bad image, without using a previous destination", async () => {
      scan.mockResolvedValue("https://example.com");
      const ui = form();
      fireEvent.press(ui.getByTestId("login-scan-image"));
      await ui.findByTestId("login-error");
      ui.fill();
      expect(ui.getByTestId("login-submit")).toBeDisabled();
      expect(request).not.toHaveBeenCalled();
      fireEvent.press(ui.getByTestId("login-change"));
      expect(ui.getByTestId("login-server")).toBeTruthy();
    });
    it("returns to the original form on scanner cancellation", async () => {
      scan.mockResolvedValue(null);
      const ui = form();
      await ui.findByTestId("login-retry");
      fireEvent.press(ui.getByTestId("login-change"));
      fireEvent.press(ui.getByTestId("login-scan"));
      await waitFor(() => expect(ui.getByTestId("login-scan")).not.toBeDisabled());
      expect(ui.getByTestId("login-server")).toBeTruthy();
      expect(ui.queryByTestId("login-error")).toBeNull();
    });
  });
});
