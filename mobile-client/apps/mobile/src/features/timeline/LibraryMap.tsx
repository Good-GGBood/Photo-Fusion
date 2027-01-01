import { useEffect, useMemo, useState } from "react";
import { BackHandler } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { endpoints, mediaHeaders, photoGridKeys, useApiClient, useSiteSettingsQuery } from "@librephotos/api-client";
import { sql } from "drizzle-orm";
import { useDb, useReactiveQuery } from "@/db/provider";
import { DeviceMap } from "@/features/places/DeviceMap";
import { mapGroups, type PhotoMapGroup } from "@/features/places/map-html";
import { accountCovers } from "@/features/places/covers";
import { LocalViewer } from "@/features/local/LocalViewer";
import type { useDeviceGallery } from "@/features/local/useDeviceGallery";
import { useAccessToken } from "@/hooks/use-access-token";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { useAuthStore } from "@/stores/auth";
import { serverAddress } from "@/lib/apiClient";
import { pigPhotoToItem } from "@/lib/pigPhoto";
import { photoRoute } from "@/features/viewer/route";
import { combine } from "./combine";
import { useVerifiedHashes } from "./useVerifiedHashes";

type Props = { device: ReturnType<typeof useDeviceGallery>; close: () => void };

export function LibraryMap({ device, close, both }: Props & { both: boolean }) {
  const [group, setGroup] = useState<PhotoMapGroup>();
  const chosen = device.items.filter(item => group?.ids.includes(item.key));
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  if (both) return <BothMap device={device} close={close} />;
  return <>
    <DeviceMap items={device.items} suspended={device.suspended || (device.busy && !device.items.length)} loading={device.busy}
      more={device.more && !device.busy} next={device.next} onClose={close} onSelect={setGroup} />
    {!!chosen.length && <LocalViewer items={chosen} start={0} dismiss={() => setGroup(undefined)} loadMore={() => {}} />}
  </>;
}

function BothMap({ device, close }: Props) {
  const db = useDb();
  const router = useRouter();
  const user = useAuthStore(s => s.userId);
  const base = serverAddress();
  const token = useAccessToken();
  const api = useApiClient();
  const online = useOnlineStatus();
  const disabled = useSiteSettingsQuery().data?.map_tile_provider === "none";
  const query = useQuery({
    queryKey: [...photoGridKeys.kind("map"), base, user],
    queryFn: () => endpoints.fetchMapPhotos(api),
    enabled: online && !disabled && user != null,
    staleTime: 30000,
  });
  const hidden = useReactiveQuery(d => new Set((d.all(sql`SELECT id FROM remote_photo
    WHERE hidden=1 OR in_trashcan=1 OR removed=1`) as {id: string}[]).map(row => row.id)), [], ["remote_photo"]);
  const hashes = useVerifiedHashes(device.items);
  const data = useMemo(() => {
    const visible = disabled ? [] : (query.data ?? []).filter(p => !hidden.has(p.id));
    const photos = new Map(visible.map(p => [p.id, pigPhotoToItem(p)]));
    const remote = accountCovers(db, id => photos.get(id)?.imageHash, base, mediaHeaders(token), online);
    const local = new Map(device.items.map(item => [item.key, item]));
    const ids = new Set([...photos.values()].map(item => item.imageHash));
    const items = device.items.filter(item => !ids.has(hashes.get(item.key) ?? ""));
    const cover = async (id: string) => {
      const item = local.get(id);
      if (!item) return remote(id);
      return /^device-[0-9]+$/.test(id) ? (item.type === "video" ? "video:" : "image:") + id.slice(7) : null;
    };
    return { groups: mapGroups(visible), photos, items, cover, hashes };
  }, [db, device.items, hashes, disabled, query.data, hidden, base, online, token]);
  return <DeviceMap items={data.items} suspended={device.suspended || (device.busy && !device.items.length)}
    loading={device.busy || query.isFetching} more={device.more && !device.busy}
    next={device.next} onClose={close} extra={data.groups} cover={data.cover}
    onSelect={group => {
      const ids = new Set(group.ids);
      const remote = group.ids.flatMap(id => data.photos.get(id) ?? []);
      const hashes = new Set(remote.map(p => p.imageHash));
      const local = device.items.filter(i => ids.has(i.key) || hashes.has(data.hashes.get(i.key) ?? ""));
      const items = combine(remote, local, data.hashes);
      if (items.length) router.push(photoRoute(items[0], items));
    }} />;
}
