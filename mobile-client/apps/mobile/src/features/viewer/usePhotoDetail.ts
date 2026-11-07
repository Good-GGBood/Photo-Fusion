import { useEffect, useMemo } from "react";
import { Photo, usePhotoDetailsQuery } from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import {
  getPhotoDetail,
  putPhotoDetail,
  remotePhotoIdByHash,
} from "@/db/queries/detail";
import { pendingCaption } from "@/mutations/metadata";

export type PhotoDetailState = {
  detail: Photo | null;
  isLoading: boolean;
  isError: boolean;
  fromCache: boolean;
};

/**
 * Cache-then-network photo detail. Reads the cached payload from
 * remote_photo_detail first (instant), fires the network fetch via api-client,
 * and writes the fresh payload back to the cache on success.
 */
export function usePhotoDetail(
  imageHash: string | undefined,
): PhotoDetailState {
  const db = useDb();
  const photoId = useMemo(
    () => (imageHash ? remotePhotoIdByHash(db, imageHash) : null),
    [db, imageHash],
  );

  const row = useReactiveQuery(
    (d) => (photoId ? getPhotoDetail(d, photoId) : null),
    [photoId],
  );
  const localCaption = useReactiveQuery(
    (d) => (imageHash ? pendingCaption(d, imageHash) : null),
    [imageHash],
  );
  const cached = useMemo<Photo | null>(() => {
    if (!row) return null;
    try {
      const parsed = Photo.safeParse(JSON.parse(row.payload));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }, [row]);

  const query = usePhotoDetailsQuery(imageHash);

  useEffect(() => {
    if (query.data && photoId) {
      putPhotoDetail(db, photoId, JSON.stringify(query.data), Date.now());
    }
  }, [db, photoId, query.data]);

  const source = query.data ?? cached;
  const detail = useMemo(
    () =>
      source && localCaption !== null
        ? Photo.parse({
            ...source,
            captions_json: {
              ...source.captions_json,
              user_caption: localCaption,
            },
          })
        : source,
    [source, localCaption],
  );
  return {
    detail: detail ?? null,
    isLoading: query.isLoading && !cached,
    isError: query.isError && !cached,
    fromCache: !query.data && !!cached,
  };
}
