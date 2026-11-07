import { z } from "zod";

/**
 * Chunked upload request. `form_data` is a FormData carrying the chunk bytes;
 * the transport passes FormData through untouched (no JSON encoding).
 */
export const UploadOptions = z.object({
  form_data: z.instanceof(FormData),
  offset: z.number(),
  chunk_size: z.number(),
});
export type UploadOptions = z.infer<typeof UploadOptions>;

/**
 * `POST /upload/` chunk response (chunked_upload/views.py get_response_data): the upload to send
 * the next chunk to, and the bytes it holds so far.
 */
export const UploadResponse = z.object({
  upload_id: z.string(),
  offset: z.number(),
});
export type UploadResponse = z.infer<typeof UploadResponse>;

/** Photo Fusion's durable adapter around the existing chunked uploader. */
export const PhotoFusionUploadSession = z
  .object({
    protocol: z.literal("photo-fusion-upload-v1"),
    upload_id: z.string().regex(/^[a-f0-9]{32}$/),
    md5: z.string().regex(/^[a-f0-9]{32}$/),
    size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    state: z.enum(["uploading", "done"]),
    chunk_bytes: z
      .number()
      .int()
      .positive()
      .max(2 * 1024 * 1024),
  })
  .refine(value => value.offset <= value.size && (value.state !== "done" || value.offset === value.size));
export type PhotoFusionUploadSession = z.infer<typeof PhotoFusionUploadSession>;

/**
 * `POST /upload/complete/`: `{}` (ChunkedUploadCompleteView.get_response_data), whether the photo
 * was imported or the user already had the file. Loose, so a body a newer server adds still parses.
 */
export const UploadCompleteResponse = z.looseObject({});
export type UploadCompleteResponse = z.infer<typeof UploadCompleteResponse>;

/**
 * `GET /exists/{md5}{user id}/`: whether the user already has a photo with this hash, and its id
 * (to file it into an album, #612; servers before it send no id).
 */
export const UploadExistsResponse = z.object({
  exists: z.boolean(),
  photo_id: z.string().nullable().optional(),
});
export type UploadExistsResponse = z.infer<typeof UploadExistsResponse>;
