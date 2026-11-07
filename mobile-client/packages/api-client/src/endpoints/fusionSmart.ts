import type { ApiClient } from "../transport/types";
import { parseResponse } from "../util/parse";
import * as S from "../schemas/fusionSmart";

function query(cursor: string | null, pageSize: number, max: number): string {
  if (
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > max ||
    (cursor !== null && (cursor.length === 0 || cursor.length > 4096))
  ) {
    throw new Error("Invalid smart album page");
  }
  const params = new URLSearchParams({ page_size: String(pageSize) });
  if (cursor !== null) params.set("cursor", cursor);
  return params.toString();
}
export async function fetchFusionSmartAlbums(
  client: ApiClient,
  cursor: string | null = null,
  pageSize = 10,
  signal?: AbortSignal,
): Promise<S.FusionSmartAlbumsPage> {
  const value = await client.request<unknown>(
    `/smart-albums/?${query(cursor, pageSize, 10)}`,
    { signal },
  );
  return parseResponse(
    S.FusionSmartAlbumsPage,
    value,
    "Photo Fusion smart albums",
  );
}
export async function fetchFusionSmartPhotos(
  client: ApiClient,
  albumId: number,
  cursor: string | null = null,
  pageSize = 100,
  signal?: AbortSignal,
): Promise<S.FusionSmartPhotosPage> {
  const id = S.FusionSmartAlbumDefinition.shape.id.parse(albumId);
  const value = await client.request<unknown>(
    `/smart-albums/${id}/?${query(cursor, pageSize, 1000)}`,
    { signal },
  );
  const result = parseResponse(
    S.FusionSmartPhotosPage,
    value,
    "Photo Fusion smart album photos",
  );
  if (result.album.id !== id)
    throw new Error("Smart album response identity mismatch");
  return result;
}
