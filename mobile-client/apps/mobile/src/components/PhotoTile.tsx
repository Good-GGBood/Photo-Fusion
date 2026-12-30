import { Image as NativeImage, Platform, Pressable, Text, View } from "react-native";
import { Image } from "expo-image";
import { squareThumbnailUrl } from "@librephotos/api-client";
import { useTranslation } from "react-i18next";
import type { Studio } from "@/theme/palettes";
import { useTheme } from "@/theme";
import { Icon } from "./Icon";
import { useCallback, useState } from "react";
import { MotionPreview } from "@/features/viewer/MotionPreview";
import { MediaBadge, useMotionPhoto } from "./MediaBadge";
import { useDb } from "@/db/provider";
import { thumbPath } from "@/sync/thumbs";

/** Normalized grid item — the shape every mirror query maps onto for display. */
export type GridItem = {
  key: string;
  photoId: string | null;
  imageHash: string | null;
  type: string | null;
  durationMs?: number | null;
  live?: boolean;
  deviceId?: string;
  revision?: string;
  dominantColor: string | null;
  localUri: string | null;
  aspectRatio?: number | null;
  day?: string;
  timestamp?: number | null;
  sortTime?: number | null;
  fileName?: string | null;
  location?: string | null;
  favorite?: boolean;
};

type TileProps = {
  item: GridItem;
  size: number;
  height?: number;
  studio?: Studio;
  captionHeight?: number;
  serverAddress: string;
  headers: Record<string, string>;
  onPress?: (item: GridItem) => void;
  onLongPress?: (item: GridItem) => void;
  selectionActive?: boolean;
  selected?: boolean;
};

/**
 * One photo thumbnail. Resolves local-first: a camera-roll asset renders from
 * its `ph://`/`content://` uri, a prefetched remote thumb from its cached file
 * (thumb_cache), otherwise the network media endpoint (expo-image disk-caches).
 */
export function PhotoTile(props: TileProps & { deviceOnly?: boolean }) {
  if (props.deviceOnly) {
    return <TileFace {...props} deviceOnly headers={{}} uri={props.item.localUri} />;
  }
  return <AccountTile {...props} />;
}

function AccountTile(props: TileProps) {
  const db = useDb();
  return <TileFace {...props} deviceOnly={false} uri={resolveUri(db, props.item, props.serverAddress)} />;
}

function TileFace({
  item,
  size,
  height = size,
  studio,
  captionHeight = 0,
  uri,
  deviceOnly,
  serverAddress,
  headers,
  onPress,
  onLongPress,
  selectionActive = false,
  selected = false,
}: TileProps & { uri: string | null; deviceOnly: boolean }) {
  const theme = useTheme();
  const motion = useMotionPhoto(item);
  const [held, setHeld] = useState<string>();
  const stop = useCallback(() => setHeld(undefined), []);
  const previewable = motion && !selectionActive && (!!item.deviceId || (!!item.imageHash && !!serverAddress));
  const paper = studio === "apricot" && !!captionHeight;
  const mat = paper ? 6 : studio === "celadon" ? 3 : 0;
  // SecureStore resolves asynchronously on entry. A remote image must wait for
  // its account header instead of issuing a burst of anonymous requests. Local
  // originals and cached files remain immediately usable while offline.
  const remote = uri != null && /^https?:\/\//i.test(uri);
  const localThumb = Platform.OS === "android" && !item.localUri && !!item.photoId && uri?.startsWith("file://");
  const tileStyle = { width: size - 2 * mat, height: height - 2 * mat, margin: mat,
    borderRadius: studio === "celadon" ? 6 : 0, backgroundColor: item.dominantColor ?? theme.card };
  const authorized = remote && Object.entries(headers).some(([key, value]) =>
    key.toLowerCase() === "authorization" && value.trim().length > 0);
  return (
    <Pressable
      testID={`tile-${item.key}`}
      onPress={() => onPress?.(item)}
      onLongPress={event => {
        // Keep the badge corner as a direct way into multi-select even in
        // an album that contains only motion photos.
        const pos = event?.nativeEvent;
        if (previewable && !(onLongPress && pos && pos.locationX < mat + 32 &&
          pos.locationY > height - mat - 32 && pos.locationY <= height - mat))
          setHeld(item.key);
        else onLongPress?.(item);
      }}
      onPressOut={stop} onTouchEnd={stop} onTouchCancel={stop}
      delayLongPress={250}
      style={{ width: size, height: height + captionHeight, opacity: selectionActive && !selected ? 0.6 : 1,
        backgroundColor: mat ? "#ffffff" : captionHeight ? theme.card : undefined,
        borderRadius: paper ? 3 : studio === "wisteria" ? 22 : studio === "celadon" ? 9 : captionHeight ? 13 : 0,
        ...(studio === "wisteria" ? { borderTopRightRadius: 7, borderBottomLeftRadius: 7 } : {}),
        ...(mat ? { elevation: 2, boxShadow: "0 2px 5px #37200a1a" } : {}), overflow: "hidden" }}
    >
      {localThumb && uri ? (
        <NativeImage key={item.key} testID={`thumb-${item.key}`} style={tileStyle}
          source={{ uri }} resizeMode="cover" fadeDuration={0} />
      ) : (
        <Image
          testID={`thumb-${item.key}`}
          recyclingKey={item.key}
          style={tileStyle}
          source={uri && (!remote || authorized) ? (remote ? { uri, headers } : { uri }) : undefined}
          contentFit="cover"
          cachePolicy={remote ? "disk" : "memory"}
          transition={0}
        />
      )}
      {captionHeight ? <CardCaption item={item} paper={paper} /> : null}
      {held === item.key && previewable && <View pointerEvents="none" style={{ position: "absolute", left: mat,
        top: mat, width: tileStyle.width, height: tileStyle.height, overflow: "hidden" }}>
        <MotionPreview key={item.key} tile deviceId={item.deviceId} base={serverAddress} hash={item.imageHash} stop={stop} />
      </View>}
      <MediaBadge motion={motion} item={item} inset={mat + 4} captionHeight={captionHeight} width={size - mat * 2} />
      {/* Local-only asset (no remote counterpart yet): pending-upload badge.
          Flips off once the uploaded/exists-matched server row arrives on the
          next delta sync and the merged-timeline join absorbs this row. */}
      {!deviceOnly && item.photoId === null ? (
        <View
          testID={`local-badge-${item.key}`}
          style={{
            position: "absolute",
            left: mat + 4,
            top: mat + 4,
            width: 14,
            height: 14,
            borderRadius: 7,
            backgroundColor: "#22c55e",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text style={{ color: "#fff", fontSize: 9, fontWeight: "900", lineHeight: 11 }}>↑</Text>
        </View>
      ) : null}
      {selectionActive ? (
        <View
          testID={`select-mark-${item.key}`}
          style={{
            position: "absolute",
            right: 4,
            top: 4,
            width: 20,
            height: 20,
            borderRadius: 10,
            borderWidth: 2,
            borderColor: "#fff",
            backgroundColor: selected ? theme.brand : "rgba(0,0,0,0.25)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {selected ? <Text style={{ color: theme.onBrand, fontSize: 11, fontWeight: "900", lineHeight: 13 }}>✓</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

let cardTime: { locale: string; formatter: Intl.DateTimeFormat } | undefined;
function formatCardTime(locale: string, date: Date) {
  if (cardTime?.locale !== locale) {
    cardTime = { locale, formatter: new Intl.DateTimeFormat(locale, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }) };
  }
  return cardTime.formatter.format(date);
}

function CardCaption({ item, paper }: { item: GridItem; paper: boolean }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const type = t(item.type === "video" ? "fusion.views.video" :
    item.live || item.type === "motion_photo" ? "fusion.views.motion" : "fusion.views.image");
  const date = item.timestamp == null ? null : new Date(item.timestamp);
  const time = date && Number.isFinite(date.getTime()) ? formatCardTime(i18n.language, date) : t("fusion.views.timeUnknown");
  const title = item.fileName?.trim() || item.location?.trim() || type;
  const location = item.location?.trim();
  return (
    <View testID={"card-" + item.key} style={{ flex: 1, justifyContent: "center", gap: 3, paddingHorizontal: 9 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1, fontSize: 14, fontWeight: "600", color: paper ? theme.brand : theme.text,
          fontStyle: paper ? "italic" : "normal", textAlign: paper ? "center" : "left" }}>{title}</Text>
        {item.favorite ? <Icon name="star" size={15} color={theme.brand} /> : null}
      </View>
      <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 12, textAlign: paper ? "center" : "left" }}>
        {location && location !== title ? location + " · " : ""}{time}
      </Text>
    </View>
  );
}

function resolveUri(
  db: ReturnType<typeof useDb>,
  item: GridItem,
  serverAddress: string
): string | null {
  if (item.localUri) return item.localUri;
  if (item.photoId) {
    const cached = thumbPath(db, item.photoId);
    if (cached) return cached;
  }
  return item.imageHash ? squareThumbnailUrl(serverAddress, item.imageHash) : null;
}
