import * as SecureStore from "expo-secure-store";
import type { TokenSupplier } from "@librephotos/api-client";

/**
 * JWT storage backed by expo-secure-store (Keychain / Keystore), NOT
 * AsyncStorage — tokens are secrets. Implements the api-client TokenSupplier so
 * the transport can read/refresh/clear tokens without knowing about Expo.
 */
const ACCESS_KEY = "librephotos.access";
const REFRESH_KEY = "librephotos.refresh";
const SERVER_KEY = "librephotos.serverUrl";
const LAN_KEY = "photofusion.lanId";

/**
 * The server URL is persisted next to the tokens because the two only mean
 * anything together: a token identifies you *to a particular server*. Keeping
 * the URL in memory only meant that after a reload the app restored its tokens,
 * considered itself signed in, and then issued every request against an empty
 * base URL — which resolves relative to the Metro dev server in Expo Go and
 * comes back as a stream of HTTP 500s that never reach LibrePhotos at all.
 */
export const serverStorage = {
  get: () => SecureStore.getItemAsync(SERVER_KEY),
  lanId: () => SecureStore.getItemAsync(LAN_KEY),
  async set(url: string, lanId?: string) {
    await SecureStore.deleteItemAsync(LAN_KEY);
    await SecureStore.setItemAsync(SERVER_KEY, url);
    if (lanId) await SecureStore.setItemAsync(LAN_KEY, lanId);
  },
  async clear() {
    await SecureStore.deleteItemAsync(LAN_KEY);
    await SecureStore.deleteItemAsync(SERVER_KEY);
  },
};

let tokenQueue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
/** Notify after persistence; subscribers read through the same serialized queue. */
export function subscribeAccessToken(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed() { for (const listener of listeners) listener(); }
function serialized<T>(action: () => Promise<T>): Promise<T> {
  const result = tokenQueue.then(action);
  tokenQueue = result.catch(() => {});
  return result;
}
export const tokenStorage: TokenSupplier & {
  setTokens(access: string, refresh: string, server?: string, lanId?: string): Promise<void>;
  replaceAccessToken(expected: string, token: string): Promise<boolean>;
  clearTokensForRefresh(expected: string | null): Promise<boolean>;
} = {
  getAccessToken: () => serialized(() => SecureStore.getItemAsync(ACCESS_KEY)),
  getRefreshToken: () => serialized(() => SecureStore.getItemAsync(REFRESH_KEY)),
  setAccessToken: token => serialized(async () => {
    await SecureStore.setItemAsync(ACCESS_KEY, token);
    changed();
  }),
  setTokens: (access, refresh, server, lanId) => serialized(async () => {
    if (server) {
      // Bootstrap requires a refresh token. Remove the old session first and
      // commit refresh last, so a crash cannot bind old tokens to a new PC.
      await SecureStore.deleteItemAsync(REFRESH_KEY);
      await SecureStore.deleteItemAsync(ACCESS_KEY);
      await serverStorage.set(server, lanId);
    }
    await SecureStore.setItemAsync(ACCESS_KEY, access);
    await SecureStore.setItemAsync(REFRESH_KEY, refresh);
    changed();
  }),
  clearTokens: () => serialized(async () => {
    await SecureStore.deleteItemAsync(ACCESS_KEY);
    await SecureStore.deleteItemAsync(REFRESH_KEY);
    changed();
  }),
  replaceAccessToken: (expected, token) => serialized(async () => {
    if (await SecureStore.getItemAsync(REFRESH_KEY) !== expected) return false;
    await SecureStore.setItemAsync(ACCESS_KEY, token);
    changed();
    return true;
  }),
  clearTokensForRefresh: expected => serialized(async () => {
    if (await SecureStore.getItemAsync(REFRESH_KEY) !== expected) return false;
    await SecureStore.deleteItemAsync(ACCESS_KEY);
    await SecureStore.deleteItemAsync(REFRESH_KEY);
    changed();
    return true;
  }),
};
