import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";

export function MediaRetry({ loading, failed, onRetry, top, local, preview }: {
  loading: boolean; failed: boolean; local?: boolean; preview?: boolean; onRetry: () => void; top: number;
}) {
  const { t } = useTranslation();
  return <View style={{ position: "absolute", top, left: 16, right: 16, alignItems: "flex-start", gap: 8 }}>
    {loading ? <ActivityIndicator testID="viewer-media-loading" color="#fff" /> : <>
      {failed ? <Text testID="viewer-media-error" accessibilityLiveRegion="polite"
        style={{ color: "#fff", backgroundColor: "rgba(0,0,0,0.8)", padding: 10, borderRadius: 10 }}>{local ? t("fusion.local.unavailable") : preview ? t("fusion.media.preview") : t("fusion.media.failed")}</Text> : null}
      <Pressable testID="viewer-media-retry" accessibilityRole="button" accessibilityLabel={t(failed ? "fusion.media.retry" : "fusion.media.resume")}
        onPress={onRetry} style={{ minHeight: 44, padding: 12, borderRadius: 22, backgroundColor: "rgba(0,0,0,0.75)" }}>
        <Text style={{ color: "#fff" }}>{t(failed ? "fusion.media.retry" : "fusion.media.resume")}</Text>
      </Pressable>
    </>}
  </View>;
}
