import type { ApiClient } from "../transport/types";
import { parseResponse } from "../util/parse";
import * as S from "../schemas/fusionTags";

export async function fetchFusionPhotoTags(
  client: ApiClient,
  photoId: string,
  signal?: AbortSignal,
): Promise<S.FusionPhotoTags> {
  const id = S.FusionPhotoTags.shape.photo_id.parse(photoId);
  const value = await client.request<unknown>(`/photo-tags/${id}/`, { signal });
  return parseResponse(S.FusionPhotoTags, value, "Photo Fusion photo tags");
}
export async function fetchFusionTagChoices(
  client: ApiClient,
  photoId: string,
  query = "",
  cursor = 0,
  signal?: AbortSignal,
): Promise<S.FusionTagChoices> {
  const id = S.FusionPhotoTags.shape.photo_id.parse(photoId);
  if (!Number.isSafeInteger(cursor) || cursor < 0 || query.length > 150)
    throw new Error("Invalid tag choices query");
  const value = await client.request<unknown>(
    `/photo-tags/${id}/choices/?${new URLSearchParams({ q: query, cursor: String(cursor) })}`,
    { signal },
  );
  return parseResponse(S.FusionTagChoices, value, "Photo Fusion tag choices");
}
export async function setFusionPhotoTags(
  client: ApiClient,
  change: S.FusionPhotoTagsChange,
  signal?: AbortSignal,
): Promise<S.FusionPhotoTags> {
  const request = S.FusionPhotoTagsChange.parse(change);
  const value = await client.request<unknown>("/photo-tags/", {
    method: "POST",
    body: request,
    signal,
  });
  return parseResponse(S.FusionPhotoTags, value, "Photo Fusion tag change");
}
