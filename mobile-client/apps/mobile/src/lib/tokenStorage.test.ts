import * as SecureStore from "expo-secure-store";
import { tokenStorage } from "./tokenStorage";

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(), setItemAsync: jest.fn(), deleteItemAsync: jest.fn(),
}));

const values = new Map<string, string>();
beforeEach(async () => {
  jest.mocked(SecureStore.getItemAsync).mockImplementation(async key => values.get(key) ?? null);
  jest.mocked(SecureStore.setItemAsync).mockImplementation(async (key, value) => { values.set(key, value); });
  jest.mocked(SecureStore.deleteItemAsync).mockImplementation(async key => { values.delete(key); });
  await tokenStorage.clearTokens();
});

it("serializes a refresh write with a newer login and rejects late old-session writes/clears", async () => {
  await tokenStorage.setTokens("old-access", "old-refresh");
  const refreshing = tokenStorage.replaceAccessToken("old-refresh", "refreshed-access");
  const login = tokenStorage.setTokens("new-access", "new-refresh");
  expect(await refreshing).toBe(true);
  await login;
  expect(await tokenStorage.replaceAccessToken("old-refresh", "late-access")).toBe(false);
  expect(await tokenStorage.clearTokensForRefresh("old-refresh")).toBe(false);
  expect(await tokenStorage.getAccessToken()).toBe("new-access");
  expect(await tokenStorage.getRefreshToken()).toBe("new-refresh");
});

it("serializes logout ahead of a fresh login and never clears the newly stored pair", async () => {
  await tokenStorage.setTokens("old-access", "old-refresh");
  const logout = tokenStorage.clearTokensForRefresh("old-refresh");
  const login = tokenStorage.setTokens("new-access", "new-refresh");
  expect(await logout).toBe(true);
  await login;
  expect(await tokenStorage.clearTokensForRefresh(null)).toBe(false);
  expect(await tokenStorage.getAccessToken()).toBe("new-access");
  expect(await tokenStorage.clearTokensForRefresh("new-refresh")).toBe(true);
  expect(await tokenStorage.getRefreshToken()).toBeNull();
});
