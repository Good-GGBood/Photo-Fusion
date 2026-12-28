import { Image } from "expo-image";
import { squareThumbnailUrl } from "@librephotos/api-client";
import { getThumb } from "@/sync/thumbs";
import type { AppDatabase } from "@/db/types";
import type { PhotoMapGroup } from "./map-html";
import { nativeMaps } from "./nativeMaps";

export type CoverSource = (id: string) => Promise<string | null>;

// Resolve only the representative selected by the app. The map cannot supply a
// URL, request arbitrary media, or see account headers, asset IDs or file paths.
export function accountCovers(db: AppDatabase, hashFor: (id: string) => string | null | undefined,
  base: string, headers: Record<string, string>, online: boolean): CoverSource {
  return async id => {
    const hash = hashFor(id);
    if (!hash) return null;
    const local = getThumb(db, id)?.file_path;
    if (local) return local;
    const url = squareThumbnailUrl(base, hash);
    const cached = await Image.getCachePathAsync(url);
    if (cached) return cached;
    if (!online || !Object.entries(headers).some(([key, value]) =>
      key.toLowerCase() === "authorization" && value.trim())) return null;
    if (!await Image.prefetch(url, { headers, cachePolicy: "disk" })) return null;
    return Image.getCachePathAsync(url);
  };
}

export async function readCover(group: PhotoMapGroup, resolve: CoverSource | undefined, token: string, index: number) {
  const id = group.coverId ?? group.ids[0];
  if (!nativeMaps || !id) return null;
  const source = resolve ? await resolve(id) : /^device-[0-9]+$/.test(id)
    ? (group.localVideo ? "video:" : "image:") + id.slice(7) : null;
  return source ? nativeMaps.cover(source, token, index) : null;
}
