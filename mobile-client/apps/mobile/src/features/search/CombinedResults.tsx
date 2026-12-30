import { useMemo, useState, type ComponentProps } from "react";
import { Pressable, Text } from "react-native";
import { useTranslation } from "react-i18next";
import { useVerifiedHashes } from "@/features/timeline/useVerifiedHashes";
import { useTheme } from "@/theme";
import { readable, useDeviceGallery, matchLocal } from "@/features/local/useDeviceGallery";
import { useSource } from "@/features/local/SourceSwitch";
import { phoneTools, usePhoneSearch, textRequest, SearchReport } from "@/features/local/PhoneSearch";
import { combine } from "@/features/timeline/combine";
import { OnlineResults } from "./SearchResults";

function noReset() {}

export function CombinedResults(props: ComponentProps<typeof OnlineResults>) {
  const { query, offline, cachedOnly } = props;
  const { t } = useTranslation();
  const theme = useTheme();
  const source = useSource();
  const gallery = useDeviceGallery(undefined, false, true, noReset);
  const [retry, setRetry] = useState(0);
  const request = useMemo(() => {
    const search = phoneTools && textRequest(query);
    return search ? { ...search, retry } : undefined;
  }, [query, retry]);
  const granted = readable(gallery.access);
  const results = usePhoneSearch(request, gallery.items, granted && !gallery.busy && !gallery.more);
  const local = useMemo(() => {
    const direct = request?.mode === "ocr" ? [] : matchLocal(gallery.items, query);
    return Array.from(new Set([...direct, ...results.results]));
  }, [gallery.items, query, request, results.results]);
  const hashes = useVerifiedHashes(local);
  const items = useMemo(() => {
    const remote = cachedOnly ? offline.photos.map(row => ({
      key: row.id, photoId: row.id, imageHash: row.image_hash, localUri: null, type: row.type, durationMs: row.video_length_ms,
      timestamp: row.timestamp, aspectRatio: row.aspect_ratio, dominantColor: row.dominant_color,
    })) : props.items;
    return combine(remote, local, hashes);
  }, [cachedOnly, offline.photos, props.items, local, hashes]);
  const report = gallery.failed || (!granted && !gallery.busy) ?
    <Pressable accessibilityRole="button" onPress={() => source?.choose("phone", query)}
      style={{ paddingHorizontal: 16, minHeight: 44, justifyContent: "center" }}>
      <Text style={{ color: theme.brand }}>{t(gallery.failed ? "fusion.source.issue" : "fusion.source.allow")}</Text>
    </Pressable> : request && granted ?
      <SearchReport state={results} request={request} retry={() => setRetry(i => i + 1)} /> : null;
  return <OnlineResults {...props} items={items} phoneReport={report}
    isLoading={props.isLoading || gallery.busy || (granted && results.running)} />;
}
