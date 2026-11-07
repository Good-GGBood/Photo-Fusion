import { act, waitFor } from "@testing-library/react-native";
import { fusionFileClient } from "./fusionFileClient";
import { apiClient } from "./apiClient";
import { tokenStorage } from "./tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { networkFetch } from "@/sync/network-requests";
jest.mock("./apiClient", () => ({ apiClient: { resolveBaseUrl: jest.fn() } }));
jest.mock("./tokenStorage", () => ({
  tokenStorage: {
    getAccessToken: jest.fn(),
    getRefreshToken: jest.fn(),
    setAccessToken: jest.fn(),
    clearTokens: jest.fn(),
    setTokens: jest.fn(),
  },
}));
jest.mock("@/sync/network-requests", () => ({ networkFetch: jest.fn() }));
const scope = { apiRoot: "http://computer:8000/api", ownerId: 1 };
beforeEach(() => {
  jest.resetAllMocks();
  useAuthStore.setState({ status: "authenticated", userId: 1 });
  jest.mocked(apiClient.resolveBaseUrl).mockReturnValue(scope.apiRoot);
  jest.mocked(tokenStorage.getAccessToken).mockResolvedValue(null);
  jest.mocked(tokenStorage.getRefreshToken).mockResolvedValue(null);
  jest
    .mocked(networkFetch)
    .mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      }),
    );
});
it("pins the exact API root and checks before sending", async () => {
  await fusionFileClient(scope).get("/file-operations/");
  expect(jest.mocked(networkFetch).mock.calls[0]?.[0]).toBe(
    "http://computer:8000/api/file-operations/",
  );
});
it("never sends after the account changes while reading its token", async () => {
  let finish: (value: string | null) => void = () => {
    throw new Error("Token read not started");
  };
  jest.mocked(tokenStorage.getAccessToken).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = fusionFileClient(scope).get("/file-operations/");
  const rejected = expect(pending).rejects.toMatchObject({
    serverCode: "fusion_file_scope",
  });
  await waitFor(() => expect(tokenStorage.getAccessToken).toHaveBeenCalled());
  await act(async () => {
    useAuthStore.setState({ userId: 2 });
    finish(null);
  });
  await rejected;
  expect(networkFetch).not.toHaveBeenCalled();
});
it("never forwards an old operation to a different server", async () => {
  jest
    .mocked(apiClient.resolveBaseUrl)
    .mockReturnValue("http://other:8000/api");
  await expect(
    fusionFileClient(scope).post("/file-operations/", {}),
  ).rejects.toMatchObject({ serverCode: "fusion_file_scope" });
  expect(networkFetch).not.toHaveBeenCalled();
});
it("refuses an in-flight reply after logout so it cannot enter the next account cache", async () => {
  jest.mocked(networkFetch).mockImplementation(async () => {
    useAuthStore.setState({ status: "unauthenticated", userId: null });
    return new Response(JSON.stringify({ ok: true }), {
      headers: { "content-type": "application/json" },
    });
  });
  await expect(
    fusionFileClient(scope).get("/file-operations/"),
  ).rejects.toMatchObject({ serverCode: "fusion_file_scope" });
  expect(tokenStorage.clearTokens).not.toHaveBeenCalled();
});
