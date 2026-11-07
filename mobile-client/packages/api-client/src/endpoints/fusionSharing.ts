import type { ApiClient } from "../transport/types";
import {
  FusionShare, FusionSharePage, FusionSharePreview, FusionSharedPhotoPage,
  FusionSharingCapabilities, FusionShareUsersPage, FusionShareRetry, FusionShareMediaStatus,
} from "../schemas/fusionSharing";
import type { FusionShareDraft, FusionShareChange } from "../schemas/fusionSharing";
import { buildQuery, parseResponse } from "../util/parse";

function checkedId(id: string): string {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid share id");
  return id;
}
function checkedCursor(cursor: string | null): string | undefined {
  if (cursor !== null && (!cursor || cursor.length > 4096)) throw new Error("Invalid share cursor");
  return cursor ?? undefined;
}
export async function fetchFusionSharingCapabilities(client: ApiClient): Promise<FusionSharingCapabilities> {
  return parseResponse(FusionSharingCapabilities, await client.get<unknown>("/fusion-shares/capabilities/"), "sharing capabilities");
}
export async function fetchFusionShares(client: ApiClient, tab: "by_me" | "with_me", cursor: string | null = null, signal?: AbortSignal): Promise<FusionSharePage> {
  const value = await client.request<unknown>(`/fusion-shares/${buildQuery({ tab, cursor: checkedCursor(cursor), page_size: 30 })}`, { signal });
  return parseResponse(FusionSharePage, value, "native shares");
}
export async function fetchFusionShare(client: ApiClient, id: string): Promise<FusionShare> {
  const result = parseResponse(FusionShare, await client.get<unknown>(`/fusion-shares/${checkedId(id)}/`), "native share");
  if (result.id !== id) throw new Error("The result belongs to a different share");
  return result;
}
export async function previewFusionShare(client: ApiClient, draft: FusionShareDraft): Promise<FusionSharePreview> {
  return parseResponse(FusionSharePreview, await client.post<unknown>("/fusion-shares/preview/", draft), "native share preview");
}
export async function createFusionShare(client: ApiClient, draft: FusionShareDraft, previewToken: string, operationId: string): Promise<FusionShare> {
  if (!previewToken || previewToken.length > 4096 || !/^[A-Za-z0-9_.:-]{20,128}$/.test(operationId)) throw new Error("Invalid share confirmation");
  return parseResponse(FusionShare, await client.post<unknown>("/fusion-shares/", { ...draft, preview_token: previewToken, operation_id: operationId }), "create native share");
}
export async function changeFusionShare(client: ApiClient, id: string, change: FusionShareChange): Promise<FusionShare> {
  const result = parseResponse(FusionShare, await client.patch<unknown>(`/fusion-shares/${checkedId(id)}/`, change), "change native share");
  if (result.id !== id) throw new Error("The result belongs to a different share");
  return result;
}
export async function fetchFusionSharedPhotos(client: ApiClient, id: string, cursor: string | null = null, signal?: AbortSignal): Promise<FusionSharedPhotoPage> {
  const value = await client.request<unknown>(`/fusion-shares/${checkedId(id)}/photos/${buildQuery({ cursor: checkedCursor(cursor), page_size: 100 })}`, { signal });
  const page = parseResponse(FusionSharedPhotoPage, value, "native shared photos");
  if (page.share.id !== id) throw new Error("The photo page belongs to a different share");
  return page;
}
export async function fetchFusionShareUsers(client: ApiClient, page = 1): Promise<FusionShareUsersPage> {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error("Invalid user page");
  return parseResponse(FusionShareUsersPage, await client.get<unknown>(`/fusion-shares/users/${buildQuery({ page })}`), "share recipients");
}
export async function retryFusionShareMedia(client: ApiClient, id: string): Promise<FusionShareRetry> {
  return parseResponse(FusionShareRetry, await client.post<unknown>(`/fusion-shares/${checkedId(id)}/retry-media/`, {}), "retry shared media");
}
export async function fetchFusionShareMediaStatus(client: ApiClient, photo: { video_url: string | null; motion_url: string | null }): Promise<FusionShareMediaStatus> {
  const url = photo.video_url ?? photo.motion_url;
  if (!url || !/^\/api\/public\/fusion-shares\/[A-Za-z0-9_-]{32}\/media\/[a-f0-9]{64}\/(video|motion)\/$/.test(url)) throw new Error("Invalid shared media URL");
  const status = url.replace(/\/(video|motion)\/$/, `/status/?kind=${photo.video_url ? "video" : "motion"}`);
  return parseResponse(FusionShareMediaStatus, await client.get<unknown>(status.slice(4)), "shared video status");
}
