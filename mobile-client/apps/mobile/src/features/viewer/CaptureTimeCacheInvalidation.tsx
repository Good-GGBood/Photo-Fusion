import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { albumKeys, photoGridKeys, photoKeys } from "@librephotos/api-client";
import { useReactiveQuery } from "@/db/provider";
import { getMeta } from "@/db/queries/app-meta";

export function CaptureTimeCacheInvalidation() {
  const client = useQueryClient();
  const marker = useReactiveQuery(d => getMeta(d, "fusion_capture_time_applied"), [], ["app_meta"]);
  useEffect(() => {
    if (!marker) return;
    void Promise.all([photoKeys.all, photoGridKeys.all, albumKeys.all].map(queryKey => client.invalidateQueries({ queryKey })));
  }, [client, marker]);
  return null;
}
