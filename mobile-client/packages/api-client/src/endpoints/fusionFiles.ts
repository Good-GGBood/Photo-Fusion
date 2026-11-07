import type { ApiClient } from "../transport/types";
import { parseResponse } from "../util/parse";
import * as S from "../schemas/fusionFiles";

function photoId(value: string): string {
  return S.FusionFileSource.shape.photo_id.parse(value);
}
function jobId(value: number): number {
  return S.FusionFileJob.shape.id.parse(value);
}

export async function fetchFusionFileSource(
  client: ApiClient,
  photo: string,
  signal?: AbortSignal,
): Promise<S.FusionFileSource> {
  const value = await client.request<unknown>(
    `/file-operations/source/?${new URLSearchParams({ photo_id: photoId(photo) })}`,
    { signal },
  );
  return parseResponse(S.FusionFileSource, value, "Photo Fusion file source");
}
export async function fetchFusionFileFolders(
  client: ApiClient,
  photo: string,
  folder: string | null = null,
  signal?: AbortSignal,
): Promise<S.FusionFileFolderListing> {
  const query = new URLSearchParams({ photo_id: photoId(photo) });
  if (folder !== null)
    query.set("folder", S.FusionFilePosition.shape.folder.parse(folder));
  const value = await client.request<unknown>(
    `/file-operations/folders/?${query}`,
    { signal },
  );
  return parseResponse(
    S.FusionFileFolderListing,
    value,
    "Photo Fusion folders",
  );
}
export async function previewFusionFile(
  client: ApiClient,
  request: S.FusionFileRequest,
  signal?: AbortSignal,
): Promise<S.FusionFilePreview> {
  const value = await client.request<unknown>("/file-operations/preview/", {
    method: "POST",
    body: S.FusionFileRequest.parse(request),
    signal,
  });
  return parseResponse(S.FusionFilePreview, value, "Photo Fusion file preview");
}
export async function submitFusionFile(
  client: ApiClient,
  request: S.FusionFileRequest,
  signal?: AbortSignal,
): Promise<S.FusionFileJob> {
  const value = await client.request<unknown>("/file-operations/", {
    method: "POST",
    body: S.FusionFileRequest.parse(request),
    signal,
  });
  return parseResponse(S.FusionFileJob, value, "Photo Fusion file operation");
}
export async function fetchFusionFileJob(
  client: ApiClient,
  id: number,
  signal?: AbortSignal,
): Promise<S.FusionFileJob> {
  return parseResponse(
    S.FusionFileJob,
    await client.request<unknown>(`/file-operations/${jobId(id)}/`, { signal }),
    "Photo Fusion file job",
  );
}
export async function fetchFusionFileJobs(
  client: ApiClient,
  signal?: AbortSignal,
): Promise<S.FusionFileJobs> {
  return parseResponse(
    S.FusionFileJobs,
    await client.request<unknown>("/file-operations/", { signal }),
    "Photo Fusion file tasks",
  );
}
export async function updateFusionFileJob(
  client: ApiClient,
  id: number,
  action: "cancel" | "retry",
  signal?: AbortSignal,
): Promise<S.FusionFileJob> {
  if (action !== "cancel" && action !== "retry")
    throw new Error("Invalid file-job action");
  return parseResponse(
    S.FusionFileJob,
    await client.request<unknown>(`/file-operations/${jobId(id)}/${action}/`, {
      method: "POST",
      signal,
    }),
    "Photo Fusion file task update",
  );
}
