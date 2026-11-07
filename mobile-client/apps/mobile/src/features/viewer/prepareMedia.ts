import { endpoints, mediaHeaders, type ApiClient } from "@librephotos/api-client";
import { tokenStorage } from "@/lib/tokenStorage";
import { serverAddress } from "@/lib/apiClient";

/** Use the existing single-flight transport refresh and recheck photo access. */
export async function prepareMedia(client: ApiClient, base: string, hash: string, video: boolean) {
  const refresh = await tokenStorage.getRefreshToken();
  if (!refresh || serverAddress() !== base) throw new Error("Media session changed");
  const detail = await endpoints.fetchPhotoDetails(client, hash);
  const token = await tokenStorage.getAccessToken();
  if (!token || await tokenStorage.getRefreshToken() !== refresh || serverAddress() !== base ||
    detail.image_hash !== hash || detail.video !== video || detail.hidden || detail.in_trashcan || detail.removed) {
    throw new Error("Media access changed");
  }
  return mediaHeaders(token);
}
