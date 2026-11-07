import { createApiClient, endpoints, type TokenSupplier } from "@librephotos/api-client";
import type { QueryClient } from "@tanstack/react-query";
import { tokenStorage } from "./tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { cancelSync } from "@/sync/orchestrator";
import { networkFetch, networkRequests } from "@/sync/network-requests";

/** Local logout is authoritative even if the computer cannot be reached. The
 * optional server blacklist uses only captured old credentials and destination.
 * It cannot refresh, persist tokens, or affect a later login.
 */
export async function logoutSession(options: {
  tokens: TokenSupplier;
  base: string | null;
  signOut: () => void;
  cancel: () => void;
  clearCache: () => void;
  fetch: typeof fetch;
}): Promise<void> {
  const captured = Promise.all([options.tokens.getAccessToken(), options.tokens.getRefreshToken()]);
  options.signOut();
  options.cancel();
  options.clearCache();
  await options.tokens.clearTokens();
  const [access, refresh] = await captured;
  if (!options.base || !refresh) return;
  const client = createApiClient({
    baseUrl: options.base,
    tokens: { getAccessToken: () => access, getRefreshToken: () => null, setAccessToken: () => {}, clearTokens: () => {} },
    fetch: options.fetch,
    useCredentials: false,
  });
  // This is a best-effort revocation, not a retained credential or a new session.
  void endpoints.logout(client, refresh).catch(() => {});
}

export function logoutCurrentSession(queryClient: QueryClient): Promise<void> {
  return logoutSession({
    tokens: tokenStorage,
    base: useSettingsStore.getState().serverUrl,
    signOut: () => useAuthStore.getState().onLoggedOut(),
    cancel: () => { cancelSync(); networkRequests.cancelPending(); },
    clearCache: () => queryClient.clear(),
    fetch: networkFetch,
  });
}
