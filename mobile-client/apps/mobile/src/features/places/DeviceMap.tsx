import { useEffect, useRef, useState } from "react";
import { Linking, PermissionsAndroid, Platform, Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import * as Media from "expo-media-library/legacy";
import type { DeviceItem } from "@/features/local/useDeviceGallery";
import { useTheme } from "@/theme";
import { AmapButton } from "./AmapButton";
import { AtlasView } from "./AtlasView";
import type { PhotoMapGroup } from "./map-html";

async function permission() {
  if (Platform.OS !== "android" || Number(Platform.Version) < 29) return true;
  const name = PermissionsAndroid.PERMISSIONS.ACCESS_MEDIA_LOCATION;
  if (await PermissionsAndroid.check(name)) return true;
  return (await PermissionsAndroid.request(name)) === PermissionsAndroid.RESULTS.GRANTED;
}

export function DeviceMap({ items, next, more, onClose, onSelect }: {
  items: readonly DeviceItem[];
  more: boolean;
  next: () => void;
  onClose: () => void;
  onSelect: (item: PhotoMapGroup) => void;
}) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const tr = (cn: string, en: string) => i18n.language?.startsWith("zh") ? cn : en;
  const [allowed, setAllowed] = useState<boolean>();
  const [groups, setGroups] = useState<PhotoMapGroup[]>([]);
  const [checked, setChecked] = useState(0);
  const [failed, setFailed] = useState(false);
  const cache = useRef(new Map<string, PhotoMapGroup>());
  useEffect(() => {
    let live = true;
    void permission().then(ok => { if (live) setAllowed(ok); }, () => { if (live) setAllowed(false); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    async function scan() {
      // One gallery page at a time. Never download cloud originals to read location.
      for (let i = checked; i < items.length; i += 6) {
        const batch = items.slice(i, i + 6);
        const results = await Promise.all(batch.map(async item => {
          try {
            const data = await Media.getAssetInfoAsync(item.key.slice(7), { shouldDownloadFromNetwork: false });
            return data.location;
          } catch { return null; }
        }));
        if (!live) return;
        results.forEach((pos, index) => {
          if (!pos || !Number.isFinite(pos.latitude) || !Number.isFinite(pos.longitude)
            || Math.abs(pos.latitude) > 90 || Math.abs(pos.longitude) > 180) return;
          const { latitude, longitude } = pos;
          const key = latitude.toFixed(6) + "," + longitude.toFixed(6);
          const old = cache.current.get(key);
          const id = batch[index].key;
          if (old?.ids.includes(id)) return;
          cache.current.set(key, { latitude, longitude, key, ids: [...(old?.ids ?? []), id], title: "" });
        });
      }
      if (!live) return;
      if (checked < items.length) {
        setChecked(items.length);
        setGroups([...cache.current.values()]);
      }
      if (more) next();
    }
    void scan();
    return () => { live = false; };
  }, [allowed, checked, items, more, next]);
  const action = { color: theme.brand, fontWeight: "600" } as const;
  return <View testID="device-map" style={{ flex: 1 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 6 }}>
      <Pressable accessibilityRole="button" onPress={onClose} style={{ paddingVertical: 12 }} testID="device-map-back">
        <Text style={action}>‹ {t("fusion.views.fromPhotos")}</Text>
      </Pressable>
      <Text style={{ flex: 1, textAlign: "center", color: theme.text, fontWeight: "600" }}>
        {tr("照片地图", "Photo map")}
      </Text>
      <AmapButton groups={groups} onSelect={onSelect} />
    </View>
    {allowed === false ?
      <Pressable onPress={() => void Linking.openSettings()} style={{ padding: 16 }}>
        <Text style={action}>{tr("开启照片位置信息权限后可显示拍摄地点。前往设置 ›", "Allow access to media locations to show pins. Settings ›")}</Text>
      </Pressable> :
      <Text style={{ color: theme.muted, paddingHorizontal: 16, paddingBottom: 8 }}>
        {checked < items.length || more ? tr("正在读取拍摄地点 ", "Reading locations ") + checked :
          groups.length ? t("fusion.views.places", { count: groups.length }) : t("placesMap.empty")}
      </Text>}
    {failed && <Text style={{ color: theme.text, padding: 10 }}>{t("placesMap.tileError")}</Text>}
    <AtlasView groups={groups} onSelect={onSelect} onError={() => setFailed(true)} onTileError={setFailed} />
  </View>;
}
