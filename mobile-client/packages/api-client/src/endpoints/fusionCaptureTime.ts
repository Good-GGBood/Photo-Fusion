import { z } from "zod";
import type { ApiClient } from "../transport/types";
import { parseResponse } from "../util/parse";
import { FusionCaptureTime, FusionCaptureTimeChange } from "../schemas/fusionCaptureTime";
import { FusionCaptureTimeResult } from "../schemas/sync";

export async function fetchFusionCaptureTime(client: ApiClient, photoId: string, signal?: AbortSignal): Promise<FusionCaptureTime> {
  const id = z.uuid().parse(photoId);
  return parseResponse(FusionCaptureTime, await client.request<unknown>(`/photos/${id}/capture-time/`, { signal }), "Photo Fusion capture time");
}
export async function setFusionCaptureTime(client: ApiClient, photoId: string, change: FusionCaptureTimeChange, signal?: AbortSignal): Promise<FusionCaptureTimeResult> {
  const id = z.uuid().parse(photoId), body = FusionCaptureTimeChange.parse(change);
  return parseResponse(FusionCaptureTimeResult, await client.request<unknown>(`/photos/${id}/capture-time/`, { method: "PATCH", body, signal }), "Photo Fusion capture time change");
}
