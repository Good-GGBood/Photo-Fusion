import { ApiError, createApiClient } from "@librephotos/api-client";
import { apiClient } from "./apiClient";
import { tokenStorage } from "./tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { fileScope, sameFileScope } from "@/mutations/files";
import type { FileScope } from "@/mutations/types";
import { networkFetch } from "@/sync/network-requests";

export function currentFileScope(): FileScope | null {
  try {
    return fileScope(
      apiClient.resolveBaseUrl(),
      useAuthStore.getState().userId,
    );
  } catch {
    return null;
  }
}
/** Pin the destination and guard every async token/fetch boundary during account changes. */
export function fusionFileClient(scope: FileScope) {
  function check() {
    if (
      !sameFileScope(currentFileScope(), scope) ||
      useAuthStore.getState().status !== "authenticated"
    )
      throw new ApiError(
        409,
        "/file-operations/",
        "fusion.files.connectionChanged",
        { code: "fusion_file_scope" },
        "fusion.files.connectionChanged",
      );
  }
  return createApiClient({
    baseUrl: scope.apiRoot.replace(/\/api$/, ""),
    tokens: {
      async getAccessToken() {
        check();
        const token = await tokenStorage.getAccessToken();
        check();
        return token;
      },
      async getRefreshToken() {
        check();
        const token = await tokenStorage.getRefreshToken();
        check();
        return token;
      },
      async setAccessToken(token) {
        check();
        await tokenStorage.setAccessToken(token);
        check();
      },
      async clearTokens() {
        check();
        await tokenStorage.clearTokens();
        check();
      },
      async replaceAccessToken(expected, token) {
        check();
        const replaced = await tokenStorage.replaceAccessToken(expected, token);
        check();
        return replaced;
      },
      async clearTokensForRefresh(expected) {
        check();
        const cleared = await tokenStorage.clearTokensForRefresh(expected);
        check();
        return cleared;
      },
    },
    async fetch(input, init) {
      check();
      const response = await networkFetch(input, init);
      check();
      return response;
    },
    onAuthError: () => {
      check();
      useAuthStore.getState().onLoggedOut();
    },
  });
}
