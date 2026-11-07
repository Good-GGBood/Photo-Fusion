import {
  endpoints,
  type ApiClient,
  type PhotoFusionUploadSession,
} from "@librephotos/api-client";
import type { UploadProgress, UploadResult } from "./transport";

export const UPLOAD_ERROR_KEYS: Readonly<Record<string, string>> = {
  "Upload session identity changed": "fusion.backupResume.identity",
  "Confirmed upload offset moved backwards": "fusion.backupResume.offset",
  "Server did not confirm the expected upload offset":
    "fusion.backupResume.offset",
  "Original changed during upload; retry to send the new version":
    "fusion.backupResume.changed",
  "Original checksum unavailable": "fusion.backupResume.unreadable",
  "Upload file identity mismatch": "fusion.backupResume.identity",
  "Upload cache unavailable": "fusion.backupResume.cache",
  "Original changed while preparing upload": "fusion.backupResume.changed",
  "Original shorter than expected": "fusion.backupResume.changed",
  "Upload returned no response": "fusion.backupResume.connection",
};

export type ChunkSource = {
  /** Returns a bounded temporary file and its cleanup; never a whole-file Blob. */
  read: (
    offset: number,
    length: number,
  ) => Promise<{ uri: string; dispose: () => Promise<void> }>;
  unchanged: () => Promise<boolean>;
};
export type ChunkSender = (input: {
  uri: string;
  uploadId: string;
  offset: number;
  length: number;
  size: number;
  onProgress: (sent: number) => void;
}) => Promise<{ upload_id: string; offset: number }>;

/** Server-confirmed offsets survive lost responses, app death and service restart. */
export async function resumeUpload({
  client,
  session,
  source,
  send,
  onProgress,
  signal,
  errorText,
  assertAllowed,
}: {
  client: ApiClient;
  session: PhotoFusionUploadSession;
  source: ChunkSource;
  send: ChunkSender;
  onProgress?: (progress: UploadProgress) => void;
  signal?: AbortSignal;
  errorText?: (message: string) => string;
  assertAllowed?: () => void;
}): Promise<UploadResult> {
  const failure = (message: string) =>
    new Error(errorText?.(message) ?? message);
  function check() {
    assertAllowed?.();
    if (signal?.aborted) {
      const error = new Error("Upload cancelled");
      error.name = "AbortError";
      throw error;
    }
  }
  let confirmed = session.offset;
  function verify(value: PhotoFusionUploadSession) {
    if (
      value.upload_id !== session.upload_id ||
      value.md5 !== session.md5 ||
      value.size !== session.size
    )
      throw failure("Upload session identity changed");
    if (value.offset < confirmed)
      throw failure("Confirmed upload offset moved backwards");
    confirmed = value.offset;
  }
  let current = session;
  check();
  onProgress?.({ sent: current.offset, total: current.size });
  while (current.state !== "done" && current.offset < current.size) {
    // Also uses the existing proactive/single-flight JWT refresh before native IO.
    current = await endpoints.fetchPhotoFusionUpload(
      client,
      session.upload_id,
      signal,
    );
    check();
    verify(current);
    if (current.state === "done" || current.offset === current.size) break;
    const offset = current.offset,
      length = Math.min(current.chunk_bytes, current.size - offset);
    const chunk = await source.read(offset, length);
    try {
      check();
      const ack = await send({
        uri: chunk.uri,
        uploadId: current.upload_id,
        offset,
        length,
        size: current.size,
        onProgress: (sent) => {
          if (!signal?.aborted)
            onProgress?.({
              sent: offset + Math.min(length, Math.max(0, sent)),
              total: current.size,
            });
        },
      });
      check();
      if (ack.upload_id !== current.upload_id || ack.offset !== offset + length)
        throw failure("Server did not confirm the expected upload offset");
      current = { ...current, offset: ack.offset };
      confirmed = ack.offset;
      onProgress?.({ sent: current.offset, total: current.size });
    } finally {
      await chunk.dispose();
    }
  }
  check();
  if (!(await source.unchanged()))
    throw failure(
      "Original changed during upload; retry to send the new version",
    );
  check();
  return { uploadId: current.upload_id, md5: current.md5 };
}
