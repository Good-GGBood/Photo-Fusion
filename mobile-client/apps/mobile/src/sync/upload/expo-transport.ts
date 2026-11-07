/**
 * Real {@link UploadTransport} for the LibrePhotos chunked-upload endpoints
 * (apps/backend/api/views/upload.py). App-only: imported solely by sync/run.
 *
 * Auth: every call sends `Authorization: Bearer <token>`. The upload views used
 * to read the JWT from a `jwt` COOKIE only, which is a browser-ism — React
 * Native's `fetch` cannot reliably set a `Cookie` header (on iOS NSURLSession
 * owns the cookie store and drops or overrides it), so `complete()` arrived
 * unauthenticated and answered 403 while the native chunk upload — whose headers
 * *are* passed verbatim — answered 200. The backend now accepts the header on
 * both views; the cookie is still sent alongside so this client keeps working
 * against a server that has not been updated yet.
 *
 * The bytes go through `expo-file-system` `uploadAsync` (streams from disk,
 * background URLSession on iOS). Photo Fusion's durable adapter recovers the
 * server-confirmed byte offset and streams bounded temporary chunk files.
 * Older servers retain their existing whole-file upload path.
 */
import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library/legacy";
import {
  ApiError,
  endpoints,
  UploadExistsResponse,
  UploadResponse,
  type ApiClient,
  type PhotoFusionUploadSession,
} from "@librephotos/api-client";
import { resumeUpload } from "./resumable";
import { isRecord, parseJson } from "@/lib/guards";
import {
  networkFetch,
  networkRequests,
  UPLOAD_IDLE_TIMEOUT_MS,
} from "../network-requests";
import type {
  UploadCompleteInput,
  UploadFileInput,
  UploadProgress,
  UploadResult,
  UploadTransport,
  UploadRequestOptions,
} from "./transport";

export type TransportDeps = {
  /** Bare server origin, no trailing slash, no `/api`. */
  serverAddress: () => string;
  getAccessToken: () => Promise<string | null>;
  /** Pinned connection client supplies authenticated resume/status and refresh. */
  apiClient?: ApiClient;
  errorText?: (message: string) => string;
  assertAllowed?: () => void;
};

function authHeaders(
  token: string | null,
  withCookie: boolean,
): Record<string, string> {
  const h: Record<string, string> = {};
  if (token) {
    h.Authorization = `Bearer ${token}`;
    if (withCookie) h.Cookie = `jwt=${token}`;
  }
  return h;
}

/**
 * Network access IS allowed here, unlike in the hash pass: an upload cannot
 * happen without the bytes, and by the time we are here the user has turned
 * backup on and the Wi-Fi/charging gate has said yes. The iCloud path hands us
 * an already-resolved `file://` uri, so this is a no-op for it.
 */
async function resolveReadableUri(id: string, uri: string): Promise<string> {
  if (!uri.startsWith("ph://")) return uri;
  const info = await MediaLibrary.getAssetInfoAsync(id, {
    shouldDownloadFromNetwork: true,
  });
  if (!info.localUri)
    throw new Error("could not resolve ph:// asset to a local uri");
  return info.localUri;
}

/**
 * Fold the server's own explanation into the thrown message.
 *
 * A bare "HTTP 400" in the sync log is exactly why the stuck-upload bug took a
 * device export to diagnose: the server always said *why* ("md5 checksum does
 * not match", "No scan directory configured"), and the client threw that away.
 */
function httpError(what: string, status: number, body: string): Error {
  let detail = (body ?? "").trim();
  try {
    const parsed = parseJson(detail);
    if (isRecord(parsed) && typeof parsed.detail === "string" && parsed.detail)
      detail = parsed.detail;
  } catch {
    // not JSON — keep the raw text
  }
  if (detail.length > 300) detail = `${detail.slice(0, 300)}…`;
  return new Error(
    detail
      ? `${what} failed: HTTP ${status} — ${detail}`
      : `${what} failed: HTTP ${status}`,
  );
}

export function createExpoUploadTransport(
  deps: TransportDeps,
): UploadTransport {
  const base = () => deps.serverAddress().replace(/\/+$/, "");
  const failure = (message: string) =>
    new Error(deps.errorText?.(message) ?? message);

  return {
    async checksum(assetId, source) {
      deps.assertAllowed?.();
      const uri = await resolveReadableUri(assetId, source);
      deps.assertAllowed?.();
      const stat = await FileSystem.getInfoAsync(uri, { md5: true });
      deps.assertAllowed?.();
      if (!stat.exists || !stat.md5 || !/^[a-f0-9]{32}$/.test(stat.md5))
        throw failure("Original checksum unavailable");
      return stat.md5;
    },
    async exists(
      hash: string,
      options?: UploadRequestOptions,
    ): Promise<boolean> {
      deps.assertAllowed?.();
      if (deps.apiClient) {
        const value = await deps.apiClient.request<unknown>(
          `/exists/${encodeURIComponent(hash)}/`,
          { signal: options?.signal },
        );
        deps.assertAllowed?.();
        return UploadExistsResponse.parse(value).exists;
      }
      const token = await deps.getAccessToken();
      const res = await networkFetch(
        `${base()}/api/exists/${encodeURIComponent(hash)}/`,
        {
          method: "GET",
          headers: { Accept: "application/json", ...authHeaders(token, false) },
          signal: options?.signal,
        },
      );
      if (!res.ok)
        throw httpError(
          "exists check",
          res.status,
          await res.text().catch(() => ""),
        );
      const json: unknown = await res.json();
      return isRecord(json) && json.exists === true;
    },

    async uploadFile(
      input: UploadFileInput,
      onProgress?: (p: UploadProgress) => void,
      options?: UploadRequestOptions,
    ): Promise<UploadResult> {
      deps.assertAllowed?.();
      const uri = await resolveReadableUri(input.assetId, input.uri);
      deps.assertAllowed?.();
      // Checksum the bytes we are about to send, in the same stat call that
      // sizes them — the completion call must not checksum a stale hash from
      // the hash pass (see UploadResult.md5). When the caller already measured
      // these exact bytes (the iCloud path checksums the original as it lands),
      // take its answer and stat for the size only: re-reading a just-downloaded
      // original to learn what we were told is the second half of paying twice.
      const stat = await FileSystem.getInfoAsync(uri, {
        md5: input.md5 == null,
      });
      if (!stat.exists) throw new Error("asset file not found on disk");
      const size = stat.size ?? 0;
      deps.assertAllowed?.();
      const md5 = input.md5 ?? stat.md5 ?? undefined;

      if (deps.apiClient && md5 && /^[a-f0-9]{32}$/.test(md5) && size > 0) {
        const client = deps.apiClient;
        let candidate: PhotoFusionUploadSession | undefined;
        try {
          candidate = await endpoints.beginPhotoFusionUpload(
            client,
            { md5, size },
            options?.signal,
          );
        } catch (error) {
          // Older/general LibrePhotos servers still use their existing uploader.
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
        }
        if (candidate) {
          const session = candidate;
          if (session.md5 !== md5 || session.size !== size)
            throw failure("Upload file identity mismatch");
          const folder = FileSystem.cacheDirectory + "fusion-upload-chunks/";
          if (!FileSystem.cacheDirectory)
            throw failure("Upload cache unavailable");
          await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
          let readable = uri;
          let snapshot: string | null = null;
          try {
            if (!uri.startsWith("file://")) {
              snapshot =
                folder +
                `source-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`;
              await FileSystem.copyAsync({ from: uri, to: snapshot });
              readable = snapshot;
              const copied = await FileSystem.getInfoAsync(readable, {
                md5: true,
              });
              if (!copied.exists || copied.size !== size || copied.md5 !== md5)
                throw failure("Original changed while preparing upload");
            }
            return await resumeUpload({
              client,
              session,
              signal: options?.signal,
              onProgress,
              errorText: deps.errorText,
              assertAllowed: deps.assertAllowed,
              source: {
                async read(offset, length) {
                  const target =
                    folder +
                    `${session.upload_id}-${offset}-${Date.now()}-${Math.random().toString(36).slice(2)}.part`;
                  const data = await FileSystem.readAsStringAsync(readable, {
                    encoding: FileSystem.EncodingType.Base64,
                    position: offset,
                    length,
                  });
                  const bytes =
                    (data.length / 4) * 3 -
                    (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
                  if (bytes !== length)
                    throw failure("Original shorter than expected");
                  try {
                    await FileSystem.writeAsStringAsync(target, data, {
                      encoding: FileSystem.EncodingType.Base64,
                    });
                  } catch (error) {
                    await FileSystem.deleteAsync(target, {
                      idempotent: true,
                    }).catch(() => {});
                    throw error;
                  }
                  return {
                    uri: target,
                    dispose: async () => {
                      await FileSystem.deleteAsync(target, {
                        idempotent: true,
                      }).catch(() => {});
                    },
                  };
                },
                async unchanged() {
                  const after = await FileSystem.getInfoAsync(readable, {
                    md5: true,
                  });
                  return (
                    after.exists && after.size === size && after.md5 === md5
                  );
                },
              },
              send: async ({
                uri: chunkUri,
                uploadId,
                offset,
                length,
                size: total,
                onProgress: progress,
              }) => {
                deps.assertAllowed?.();
                const fresh = await deps.getAccessToken();
                deps.assertAllowed?.();
                const result = await networkRequests.run(
                  async ({ signal, touch, isActive }) => {
                    deps.assertAllowed?.();
                    let sent = 0;
                    const task = FileSystem.createUploadTask(
                      `${base()}/api/upload/`,
                      chunkUri,
                      {
                        httpMethod: "POST",
                        sessionType:
                          FileSystem.FileSystemSessionType.BACKGROUND,
                        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
                        fieldName: "file",
                        mimeType: "application/octet-stream",
                        parameters: {
                          upload_id: uploadId,
                          offset: String(offset),
                          user: String(input.userId),
                        },
                        headers: {
                          "Content-Range": `bytes ${offset}-${offset + length - 1}/${total}`,
                          ...authHeaders(fresh, true),
                        },
                      },
                      (data) => {
                        if (!isActive()) return;
                        if (data.totalBytesSent > sent) {
                          sent = data.totalBytesSent;
                          touch();
                        }
                        progress(data.totalBytesSent);
                      },
                    );
                    const cancel = () => {
                      void task.cancelAsync().catch(() => {});
                    };
                    signal.addEventListener("abort", cancel, { once: true });
                    if (signal.aborted) cancel();
                    try {
                      return await task.uploadAsync();
                    } finally {
                      signal.removeEventListener("abort", cancel);
                    }
                  },
                  {
                    signal: options?.signal,
                    timeoutMs: UPLOAD_IDLE_TIMEOUT_MS,
                  },
                );
                if (!result) throw failure("Upload returned no response");
                deps.assertAllowed?.();
                if (result.status >= 300)
                  throw httpError("upload", result.status, result.body);
                return UploadResponse.parse(parseJson(result.body));
              },
            });
          } finally {
            if (snapshot)
              await FileSystem.deleteAsync(snapshot, {
                idempotent: true,
              }).catch(() => {});
          }
        }
      }

      const token = await deps.getAccessToken();
      deps.assertAllowed?.();
      const result = await networkRequests.run(
        async ({ signal, touch, isActive }) => {
          deps.assertAllowed?.();
          let sent = 0;
          const task = FileSystem.createUploadTask(
            `${base()}/api/upload/`,
            uri,
            {
              httpMethod: "POST",
              sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
              uploadType: FileSystem.FileSystemUploadType.MULTIPART,
              fieldName: "file",
              mimeType:
                input.type === "video"
                  ? "video/mp4"
                  : "application/octet-stream",
              parameters: { offset: "0", user: String(input.userId) },
              headers: {
                // Whole file as a single chunk: 0..size-1 / size.
                "Content-Range": `bytes 0-${Math.max(0, size - 1)}/${size}`,
                ...authHeaders(token, true),
              },
            },
            (data) => {
              if (!isActive()) return;
              if (data.totalBytesSent > sent) {
                sent = data.totalBytesSent;
                touch();
              }
              onProgress?.({
                sent: data.totalBytesSent,
                total: data.totalBytesExpectedToSend,
              });
            },
          );
          const cancel = () => {
            void task.cancelAsync().catch(() => {});
          };
          signal.addEventListener("abort", cancel, { once: true });
          try {
            return await task.uploadAsync();
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        },
        { signal: options?.signal, timeoutMs: UPLOAD_IDLE_TIMEOUT_MS },
      );
      if (!result) throw new Error("upload failed: no response");
      if (result.status >= 300)
        throw httpError("upload", result.status, result.body);
      let uploadId = "";
      try {
        const parsed = parseJson(result.body);
        uploadId =
          isRecord(parsed) && typeof parsed.upload_id === "string"
            ? parsed.upload_id
            : "";
      } catch {
        throw new Error("upload response was not valid JSON");
      }
      if (!uploadId) throw new Error("upload response missing upload_id");
      return { uploadId, md5 };
    },

    async complete(
      input: UploadCompleteInput,
      options?: UploadRequestOptions,
    ): Promise<void> {
      deps.assertAllowed?.();
      const token = await deps.getAccessToken();
      deps.assertAllowed?.();
      const form = new FormData();
      form.append("upload_id", input.uploadId);
      form.append("md5", input.md5);
      form.append("user", String(input.userId));
      form.append("filename", input.filename);
      if (input.deviceCreatedAt != null)
        form.append("device_created_at", String(input.deviceCreatedAt));
      if (input.deviceModifiedAt != null)
        form.append("device_modified_at", String(input.deviceModifiedAt));
      if (deps.apiClient) {
        await deps.apiClient.request("/upload/complete/", {
          method: "POST",
          body: form,
          signal: options?.signal,
        });
        return;
      }
      const res = await networkFetch(`${base()}/api/upload/complete/`, {
        method: "POST",
        headers: { ...authHeaders(token, true) },
        body: form,
        signal: options?.signal,
      });
      if (!res.ok)
        throw httpError(
          "complete",
          res.status,
          await res.text().catch(() => ""),
        );
    },
  };
}
