import { FusionCaptureTime } from "@librephotos/api-client";
import type { AppDatabase } from "./types";
import { getMeta, setMeta } from "./queries/app-meta";
import { parseJson } from "@/lib/guards";

/** This database already belongs to one computer/account; no schema migration. */
export function captureTimeSnapshot(db: AppDatabase, photoId: string): FusionCaptureTime | null {
  try {
    const raw = getMeta(db, `fusion_capture_time:${photoId}`);
    const parsed = FusionCaptureTime.safeParse(raw ? parseJson(raw) : null);
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
export function rememberCaptureTime(db: AppDatabase, photoId: string, value: FusionCaptureTime): boolean {
  const previous = captureTimeSnapshot(db, photoId)?.catalog_revision, next = value.catalog_revision;
  if (previous && next && (previous.length > next.length || (previous.length === next.length && previous > next))) return false;
  setMeta(db, `fusion_capture_time:${photoId}`, JSON.stringify(FusionCaptureTime.parse(value)));
  return true;
}
