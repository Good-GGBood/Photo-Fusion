import { z } from "zod";
import { useEffect, useMemo, useState } from "react";
import { Alert, FlatList, NativeModules, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "@/theme";
import type { DeviceItem } from "./useDeviceGallery";

type Mode = "cn" | "en" | "similar" | "faces" | "ocr" | "duplicates";
export type Request = { mode: Mode; query: string };
const resultSchema = z.object({ ids: z.array(z.string()), groups: z.array(z.array(z.string())), skipped: z.number() });
type Results = z.infer<typeof resultSchema>;
type Bridge = {
  search: (ticket: number, mode: Mode, query: string, items: string) => Promise<string | null>;
  count: (ticket: number) => Promise<{done?: number; preview?: string}>;
  cancel: (ticket: number) => void;
  vault: (id: string) => Promise<boolean>;
  importPack: () => Promise<boolean>;
  download: (mode: Mode, mirror: string) => Promise<boolean>;
};
function isBridge(value: unknown): value is Bridge {
  return !!value && typeof value === "object" &&
    ["search","count","cancel","vault","importPack","download"].every(key => typeof Reflect.get(value,key) === "function");
}
const native: unknown = NativeModules.PhotoFusionAi;
const bridge = isBridge(native) ? native : undefined;
export const phoneTools = Platform.OS === "android" && !!bridge;
let serial = 0;

export function deviceId(item: DeviceItem) {
  return item.type === "image" ? /^device-(\d+)$/.exec(item.key)?.[1] : undefined;
}

export function textRequest(input: string): Request | undefined {
  const value = input.trim();
  if (!value) return;
  if (/^(ocr|文字)[:：]/i.test(value)) {
    const query = value.replace(/^(ocr|文字)[:：]/i,"").trim();
    return query ? { mode: "ocr", query } : undefined;
  }
  return { mode: /[\u3400-\u9fff]/.test(value) ? "cn" : "en", query: value };
}

export function usePhoneSearch(request: Request | undefined, items: DeviceItem[], ready: boolean) {
  const [response, setResponse] = useState<{
    source: Map<string, DeviceItem>; matches?: Results; preview?: string[]; error?: "pack" | "failed"; done?: number; group?: number;
  }>();
  const byId = useMemo(() => {
    const images = new Map<string,DeviceItem>();
    if (request && ready) for (const item of items) {
      const id = deviceId(item);
      if (id) images.set(id,item);
    }
    return images;
  }, [items, ready, request]);
  const current = response?.source === byId ? response : undefined;
  const { matches, error, done = 0, group = 0, preview } = current ?? {};
  const choose = (next: number) => setResponse({ ...current, source: byId, group: next });
  useEffect(() => {
    if (!bridge || !request || !ready || !byId.size) return;
    const t = ++serial;
    let live = true;
    let pending = true;
    const timer = setInterval(() => {
      void bridge.count(t).then(update => {
        if (live && pending && update.done !== undefined) {
          const partial = update.preview ? z.array(z.string()).parse(JSON.parse(update.preview)) : undefined;
          setResponse({ source: byId, done: update.done, preview: partial });
        }
      }).catch(() => undefined);
    }, 600);
    const data = JSON.stringify(Array.from(byId, ([id,item]) => [id,item.revision ?? ""]));
    void bridge.search(t, request.mode, request.query, data).then(raw => {
      pending = false;
      if (live && raw) setResponse({ source: byId, matches: resultSchema.parse(JSON.parse(raw)) });
    }).catch((cause: unknown) => {
      pending = false;
      const missing = cause instanceof Object && "code" in cause && cause.code === "models";
      if (live) setResponse({ source: byId, error: missing ? "pack" : "failed" });
    }).finally(() => clearInterval(timer));
    return () => {
      live = false;
      clearInterval(timer);
      bridge.cancel(t);
    };
  }, [byId, request, ready]);
  const groups = matches?.groups ?? [];
  const results = useMemo(() => {
    const ids = matches?.groups[group] ?? matches?.ids ?? preview ?? [];
    return ids.flatMap(id => byId.get(id) ?? []);
  }, [matches, group, byId, preview]);
  return { results, groups, group, choose, done, total: byId.size, error,
    running: !!request && (!ready || (!!byId.size && !error && !matches)), skipped: matches?.skipped };
}

function Chip({ text, onPress, selected, id }: {
  text: string; onPress: () => void; selected?: boolean; id: string;
}) {
  const theme = useTheme();
  return <Pressable testID={id} accessibilityRole="button" accessibilityState={{ selected }}
    onPress={onPress} style={{ minHeight: 44, justifyContent: "center" }}>
    <Text style={{ backgroundColor: selected ? theme.brand : theme.card, color: selected ? theme.onBrand : theme.brand,
      fontSize: 14, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 16, overflow: "hidden" }}>{text}</Text>
  </Pressable>;
}

export function SmartAlbums({ select, ocr }: { select: (request: Request) => void; ocr?: () => void }) {
  const { t } = useTranslation();
  if (!phoneTools) return null;
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}
    contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}>
    {ocr && <Chip id="mode-ocr" text={t("fusion.phone.ocr")} onPress={ocr} />}
    {(["faces","duplicates","travel","pet","food","car"] as const).map(key => {
      const label = t("fusion.phone."+key);
      return <Chip key={key} id={"mode-"+key} text={label}
        onPress={() => {
          const next: Request | undefined = key === "faces" || key === "duplicates"
            ? { mode: key, query: "" } : textRequest(label);
          if (next) select(next);
        }} />;
    })}
  </ScrollView>;
}

export function useModelImport() {
  const { t } = useTranslation();
  const [importing, setImporting] = useState(false);
  async function importModels() {
    if (importing || !bridge) return;
    setImporting(true);
    try {
      if (await bridge.importPack()) Alert.alert(t("fusion.phone.ready"));
    } catch {
      Alert.alert(t("fusion.phone.invalid"));
    } finally { setImporting(false); }
  }
  return { importing, importModels };
}

function Pack({ mode, retry }: { mode: Mode; retry: () => void }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [mirror, setMirror] = useState("");
  const { importing, importModels } = useModelImport();
  const [downloading, setDownloading] = useState(false);
  const busy = importing || downloading;
  const direct = mode !== "cn";
  const download = async () => {
    if (busy || !bridge) return;
    setDownloading(true);
    try {
      if (await bridge.download(mode, mirror.trim())) retry();
    } catch {
      Alert.alert(t("fusion.phone.invalid"));
    } finally { setDownloading(false); }
  };
  return <View style={{ paddingHorizontal: 16, gap: 6 }}>
    <Text style={{ color: theme.muted }}>{t(busy ? "fusion.phone.getting" : "fusion.phone.pack")}</Text>
    {!direct && <TextInput style={{ color: theme.text, minHeight: 44 }} placeholderTextColor={theme.muted}
      placeholder={t("fusion.phone.mirror")} value={mirror} autoCapitalize="none" onChangeText={setMirror} />}
    {!busy && <View style={{ flexDirection: "row", gap: 8 }}>
      <Chip id="model-import" text={t("fusion.phone.import")} onPress={() => void importModels()} />
      {(direct || /^https:\/\/[^/]/i.test(mirror.trim())) &&
        <Chip id="model-download" text={t("fusion.phone.get")} onPress={() => void download()} />}
    </View>}
  </View>;
}

export function SearchReport({ state, request, retry }: {
  state: ReturnType<typeof usePhoneSearch>; request: Request; retry: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (state.error === "pack") return <Pack mode={request.mode} retry={retry} />;
  const message = state.error || (state.running ? "run" : !state.total ? "nothing" :
    request.mode === "duplicates" ? "exact" : "privacy");
  return <>
    <Text testID="phone-report" style={{ paddingHorizontal: 16, color: theme.muted, fontSize: 13 }}>
      {t("fusion.phone."+message,{ done: state.done, total: state.total })}
      {state.skipped ? " · "+t("fusion.phone.skip",{ count: state.skipped }) : ""}
    </Text>
    {!!state.groups.length && <FlatList horizontal style={{ flexGrow: 0 }} data={state.groups}
      extraData={state.group} keyExtractor={(_,i) => String(i)} contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
      renderItem={({ item: group, index: i }) => <Chip id={"group-"+i} selected={state.group === i}
        text={t("fusion.phone.group",{ index: i+1, count: group.length })} onPress={() => state.choose(i)} />} />}
  </>;
}

export function openPhoneVault(onError: () => void, id = "") {
  void bridge?.vault(id).catch(onError);
}

export function VaultButton({ item, tint }: { item?: DeviceItem; tint?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const id = item && deviceId(item);
  if (!phoneTools || (item && !id)) return null;
  const open = () => openPhoneVault(() => Alert.alert(t("fusion.local.unavailable")), id || "");
  const label = t(item ? "fusion.phone.save" : "fusion.phone.vault");
  return <Pressable accessibilityLabel={label} accessibilityRole="button" testID={item ? "private-copy" : "vault"}
    style={{ minWidth: 44, minHeight: 44, flexDirection: "row", gap: 8, alignItems: "center",
      justifyContent: item ? "center" : "flex-start", paddingHorizontal: item ? 0 : 16 }}
    onPress={item ? () => Alert.alert(label,t("fusion.phone.warning"),[
      { text: t("selection.cancel"), style: "cancel" }, { text: label, onPress: open },
    ]) : open}>
    <Ionicons name="lock-closed-outline" size={22} color={item ? tint ?? "white" : theme.brand} />
    {!item && <Text style={{ color: theme.brand, fontSize: 16 }}>{label}</Text>}
  </Pressable>;
}
