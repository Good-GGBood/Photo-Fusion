import { z } from "zod";
import { IntegerId, PigPhoto } from "./common";

const flags = {
  can_download: z.boolean(),
  share_location: z.boolean(),
  share_camera_info: z.boolean(),
  share_timestamps: z.boolean(),
  share_captions: z.boolean(),
  share_faces: z.boolean(),
};
const shareId = z.string().regex(/^[a-f0-9]{32}$/);
const revision = z.string().regex(/^[1-9][0-9]{0,15}$/);
const cursor = z.string().min(1).max(4096).nullable();
const account = z.object({ id: IntegerId, username: z.string(), first_name: z.string(), last_name: z.string() });
const details = {
  id: shareId, revision, title: z.string().max(150), mode: z.enum(["link", "account"]),
  photo_count: z.number().int().nonnegative(), dynamic: z.boolean(),
  expires_at: z.string().nullable(), ...flags,
};

export const FusionShare = z.object({
  ...details,
  owner: account, recipient: account.nullable(),
  status: z.enum(["active", "revoked", "expired", "unavailable"]),
  password_required: z.boolean(), path: z.string().regex(/^\/s\/[A-Za-z0-9_-]{32}$/).nullable(),
  created_at: z.string(), updated_at: z.string(),
});
export type FusionShare = z.infer<typeof FusionShare>;

export const FusionSharePage = z.object({
  results: z.array(FusionShare).max(100), count: z.number().int().nonnegative(),
  next_cursor: cursor, evaluated_at: z.number().int().positive(),
}).refine(page => page.count >= page.results.length && new Set(page.results.map(s => s.id)).size === page.results.length, "Invalid share page");
export type FusionSharePage = z.infer<typeof FusionSharePage>;

export const FusionSharePreview = z.object({
  preview_token: z.string().min(1).max(4096), title: z.string().max(150),
  photo_count: z.number().int().nonnegative(), dynamic: z.boolean(), photos: z.array(PigPhoto).max(5),
});
export type FusionSharePreview = z.infer<typeof FusionSharePreview>;

const mediaPath = z.string().regex(/^\/api\/public\/fusion-shares\/[A-Za-z0-9_-]{32}\/media\/[a-f0-9]{64}\/(thumbnail|preview|video|motion|download|motion-download)\/$/);
export const FusionSharedPhoto = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/), aspect_ratio: z.number().positive(),
  video: z.boolean(), motion: z.boolean(), thumbnail_url: mediaPath, preview_url: mediaPath,
  video_url: mediaPath.nullable(), motion_url: mediaPath.nullable(),
  download_url: mediaPath.nullable(), motion_download_url: mediaPath.nullable(),
  timestamp: z.string().nullable(), caption: z.string(), location: z.string(),
  latitude: z.number().nullable(), longitude: z.number().nullable(), names: z.array(z.string()),
  camera: z.string().optional(), lens: z.string().optional(),
}).refine(photo => {
  const prefix = photo.thumbnail_url.slice(0, -"thumbnail/".length);
  return prefix.endsWith(`/media/${photo.id}/`) && photo.preview_url === `${prefix}preview/`
    && photo.video === (photo.video_url !== null) && photo.motion === (photo.motion_url !== null)
    && (!photo.video_url || photo.video_url === `${prefix}video/`)
    && (!photo.motion_url || photo.motion_url === `${prefix}motion/`)
    && (!photo.download_url || photo.download_url === `${prefix}download/`)
    && (!photo.motion_download_url || photo.motion_download_url === `${prefix}motion-download/`);
}, "Invalid share-scoped media URL");
export type FusionSharedPhoto = z.infer<typeof FusionSharedPhoto>;

export const FusionSharedPhotoPage = z.object({
  share: z.object(details), results: z.array(FusionSharedPhoto).max(100),
  photo_count: z.number().int().nonnegative(), next_cursor: cursor,
  evaluated_at: z.number().int().positive(),
}).refine(page => page.photo_count === page.share.photo_count && page.photo_count >= page.results.length
  && new Set(page.results.map(p => p.id)).size === page.results.length
  && page.results.every(photo => (page.share.can_download || (!photo.download_url && !photo.motion_download_url))
    && (page.share.share_location || (!photo.location && photo.latitude === null && photo.longitude === null))
    && (page.share.share_camera_info || (!photo.camera && !photo.lens))
    && (page.share.share_timestamps || photo.timestamp === null)
    && (page.share.share_captions || !photo.caption)
    && (page.share.share_faces || photo.names.length === 0)), "Invalid shared photo page");
export type FusionSharedPhotoPage = z.infer<typeof FusionSharedPhotoPage>;

export const FusionSharingCapabilities = z.object({ can_create: z.boolean(), enabled: z.boolean() });
export type FusionSharingCapabilities = z.infer<typeof FusionSharingCapabilities>;
export const FusionShareUsersPage = z.object({ results: z.array(account).max(100), count: z.number().int().nonnegative(), next: z.string().nullable(), previous: z.string().nullable() });
export type FusionShareUsersPage = z.infer<typeof FusionShareUsersPage>;
export const FusionShareRetry = z.object({ status: z.literal(true), retried: z.number().int().nonnegative() });
export type FusionShareRetry = z.infer<typeof FusionShareRetry>;
export const FusionShareMediaStatus = z.object({ state: z.enum(["pending", "ready", "failed", "cancelled"]), message: z.string() });
export type FusionShareMediaStatus = z.infer<typeof FusionShareMediaStatus>;

export type FusionShareOptions = Partial<z.infer<z.ZodObject<typeof flags>>> & {
  mode: "link" | "account"; recipient_id?: number | null; title?: string;
  expires_at?: string | null; password?: string;
};
export type FusionShareSource = { photos: string[]; album_id?: never } | { album_id: number; photos?: never };
export type FusionShareDraft = FusionShareOptions & FusionShareSource;
export type FusionShareChange = Partial<FusionShareOptions> & {
  revision: string; operation_id: string; action: "update" | "revoke" | "rotate";
};
