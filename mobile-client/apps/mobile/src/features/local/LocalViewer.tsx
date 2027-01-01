import { deviceId, VaultButton, phoneTools } from "./PhoneSearch";
import { memo, useCallback, useRef, useState } from "react";
import { usePagerDrag } from "@/features/viewer/viewerGestures";
import { useViewerEntrance } from "@/features/viewer/useViewerEntrance";
import { Animated, FlatList, Modal, Pressable, StatusBar, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { SendPhotos } from "@/features/sharing/SendPhotos";
import { DevicePhotoSlide } from "@/features/viewer/DevicePhotoSlide";
import { VideoSeeking } from "@/features/viewer/VideoTransport";
import { VideoSlide } from "@/features/viewer/VideoSlide";
import { useMotionPhoto } from "@/components/MediaBadge";
import { LivePhotoSlide, motionPosition } from "@/features/viewer/LivePhotoSlide";
import {
  ViewerTopBar, ViewerFooter, actionHeight, headerHeight, stripHeight, useViewerSurface, viewerHeading,
} from "@/features/viewer/ViewerChrome";
import {
  FilmstripPosition, FilmstripPreview, TapPreview, ThumbnailStrip,
  useFilmstripHandoff, useFilmstripNavigation, useFilmstripOffset,
} from "@/features/viewer/ThumbnailStrip";
import type { DeviceItem } from "./useDeviceGallery";

function deviceThumbnail(item: DeviceItem) { return { uri: item.localUri }; }

const Slide = memo(function Slide({
  item,
  active,
  width,
  height,
  toggle,
  motion,
  controls,
  onPresented,
}: {
  item: DeviceItem;
  active: boolean;
  width: number;
  height: number;
  toggle: () => void;
  motion: boolean;
  controls: boolean;
  onPresented?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const { t } = useTranslation();
  if (failed)
    return (
      <Pressable onPress={toggle} style={{ width, height, padding: 32, justifyContent: "center" }}>
        <Text style={{ textAlign: "center", color: "#888" }}>{t("fusion.local.unavailable")}</Text>
      </Pressable>
    );
  return item.type === "video" ? (
    <VideoSlide
      active={active}
      width={width}
      height={height}
      onTap={toggle}
      chrome={controls}
      uri={item.localUri}
      headers={{}}
      posterUri={null}
      onError={fail}
    />
  ) : (
    <LivePhotoSlide width={width} height={height} visible={controls} motion={motion}
      {...motionPosition(width, height, item.aspectRatio)}>
      <DevicePhotoSlide
        key={item.localUri}
        top={10}
        active={active}
        width={width}
        height={height}
        motion={motion ? { deviceId: item.deviceId } : undefined}
        onPresented={onPresented}
        testID="local-photo"
        source={{ uri: item.localUri }}
        onTap={toggle}
      />
    </LivePhotoSlide>
  );
});

export function LocalViewer({
  items,
  start,
  dismiss,
  loadMore,
  similar,
}: {
  items: DeviceItem[];
  start: number;
  dismiss: () => void;
  loadMore: () => void;
  similar?: (id: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const pager = useRef<FlatList<DeviceItem>>(null);
  const [index, setIndex] = useState(start);
  const { pending, waitFor, presented, onOffset } = useFilmstripHandoff();
  const stripOffset = useFilmstripOffset(index);
  const { cursor, onPreview, onTap, tap, cancelTap, moving } = useFilmstripNavigation(items, index);
  const window = useWindowDimensions();
  const [{ width, height: available }, setSize] = useState({ width: window.width, height: window.height });
  const chooseFrame = useCallback((next: number) => {
    const item = items[next];
    if (!item) return;
    waitFor(item.type === "video" ? null : item.key, next * width);
    pager.current?.scrollToIndex({ index: next, animated: false });
    setIndex(next);
  }, [items, waitFor, width]);
  const [seeking, lockPager] = useState(false);
  const [controls, setControls] = useState(true);
  const toggle = useCallback(() => setControls((show) => !show), []);
  const insets = useSafeAreaInsets();
  const drag = usePagerDrag(pager, width, items, moving);
  const current = items[index];
  const { theme, backgroundColor, barStyle } = useViewerSurface(controls, current?.type === "video");
  const entry = useViewerEntrance(current && current.type !== "video" ? current.key : null);
  const localId = current && deviceId(current);
  const motion = useMotionPhoto(current);
  const sideInset = Math.max(insets.left, insets.right);
  const strip = items.length > 1 && available >= 400;
  const top = controls ? insets.top + headerHeight : 0;
  const bottom = controls ? insets.bottom + actionHeight + (strip ? stripHeight : 0) : 0;
  const height = Math.max(1, available - top - bottom);
  return (
    <Modal visible statusBarTranslucent navigationBarTranslucent transparent animationType="none" onRequestClose={dismiss}>
      <GestureHandlerRootView
        style={{ flex: 1 }}
        onLayout={({ nativeEvent: { layout } }) => {
          if (layout.width > 0 && layout.height > 0)
            setSize(previous => previous.width === layout.width && previous.height === layout.height
              ? previous : { width: layout.width, height: layout.height });
        }}
      >
        <Animated.View testID="local-viewer-entrance" pointerEvents={entry.waiting ? "none" : "auto"}
          style={{ flex: 1, opacity: entry.opacity, backgroundColor }}>
        <StatusBar barStyle={barStyle} />
        <View style={{ position: "absolute", left: 0, top, width, height }}>
        <VideoSeeking.Provider value={lockPager}>
          <FlatList scrollEnabled={!seeking}
            ref={pager}
            key={width}
            testID="local-viewer"
            data={items}
            horizontal
            pagingEnabled
            {...drag}
            onScroll={event => {
              drag.onScroll?.(event);
              onOffset(event.nativeEvent.contentOffset.x);
            }}
            scrollEventThrottle={32}
            overScrollMode="never"
            onScrollBeginDrag={event => {
              cancelTap();
              waitFor(null);
              drag.onScrollBeginDrag?.(event);
            }}
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={index}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            initialNumToRender={1}
            windowSize={5}
            maxToRenderPerBatch={2}
            updateCellsBatchingPeriod={24}
            removeClippedSubviews={false}
            keyExtractor={(item) => item.key}
            onEndReached={loadMore}
            onEndReachedThreshold={2}
            onMomentumScrollEnd={(e) => {
              const i = Math.round(e.nativeEvent.contentOffset.x / width);
              if (items[i] && !moving) setIndex(i);
            }}
            renderItem={({ item, index: i }) => (
              <Slide item={item} active={!moving && i === index} width={width} height={height} toggle={toggle}
                onPresented={item.key === pending ? presented : i === index ? entry.presented : undefined}
                motion={i === index && motion} controls={controls} />
            )}
          />
        </VideoSeeking.Provider>
        {controls && strip && current && (!entry.waiting || moving) && <FilmstripPosition cursor={cursor}>{position =>
          <FilmstripPreview local waiting={pending === current.key} slides={items} activeIndex={index}
            previewIndex={position} width={width} offset={stripOffset} source={deviceThumbnail} />
        }</FilmstripPosition>}
        {tap && <TapPreview local key={tap.key} item={items[tap.index]} index={tap.index} source={deviceThumbnail}
          waiting={pending === tap.key} onSelect={chooseFrame} onDone={cancelTap} />}
        </View>
        {controls && current ? <>
          <FilmstripPosition cursor={cursor}>{position => {
            const shownIndex = position ?? tap?.index ?? index;
            const shown = items[shownIndex] ?? current;
            const heading = viewerHeading(shown.location || shown.fileName, shown.timestamp,
              i18n.language, shown.day || t("viewer.withoutTimestamp"));
            return <ViewerTopBar local {...heading} topInset={insets.top} sideInset={sideInset} onClose={dismiss}
              right={<Text testID="local-position" numberOfLines={1} adjustsFontSizeToFit
                style={{ color: theme.muted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                {shownIndex + 1} / {items.length}
              </Text>} />;
          }}</FilmstripPosition>
          <ViewerFooter bottomInset={insets.bottom} sideInset={sideInset} scrubbing={moving || !!tap} actions={<>
            <SendPhotos items={[current]} iconOnly viewerTint={theme.brand} motion={motion} />
            {phoneTools && !!similar && !!localId && (
              <Pressable testID="phone-similar" accessibilityRole="button" accessibilityLabel={t("fusion.phone.similar")}
                onPress={() => similar(localId)}
                style={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}>
                <Ionicons name="search-outline" size={23} color={theme.brand} />
              </Pressable>
            )}
            <VaultButton item={current} tint={theme.brand} />
          </>}>
            {strip && <ThumbnailStrip local offset={stripOffset} slides={items} activeIndex={tap?.index ?? index}
              source={deviceThumbnail} onTap={onTap} onPreview={onPreview} onSelect={chooseFrame} />}
          </ViewerFooter>
        </> : null}
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}
