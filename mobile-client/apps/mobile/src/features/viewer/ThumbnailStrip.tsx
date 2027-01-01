import { type ComponentPropsWithRef, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, useAnimatedValue, Pressable, StyleSheet, Text, View, useWindowDimensions, type NativeScrollEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { Image, type ImageSource } from "expo-image";
import { stripHeight, viewerBlue } from "./ViewerChrome";

const pitch = 36;
type Frame = { key: string; local_uri?: string | null };
const styles = StyleSheet.create({
  strip: { height: stripHeight, backgroundColor: "#fff" },
  cell: { width: pitch, height: stripHeight, alignItems: "center", justifyContent: "center" },
  image: { width: pitch - 5, height: 34, borderRadius: 3, backgroundColor: "#e4e6ea" },
  focus: { ...StyleSheet.absoluteFill, borderRadius: 3, borderWidth: 1.25, borderColor: viewerBlue },
  preview: { ...StyleSheet.absoluteFill, backgroundColor: "#fff", overflow: "hidden" },
});

export function centerIndex(x: number, count: number) {
  return Math.max(0, Math.min(count - 1, Math.round(x / pitch)));
}

// One native scroll value drives the lens and the full-width preview pages.
// React only updates the small window of mounted photos at half-pitch crossings.
export function useFilmstripOffset(index: number) {
  return useAnimatedValue(Math.max(0, index) * pitch);
}

// A distant pager cell may not be mounted when scrolling ends. Only let
// the chosen cell release its preview, even if another photo finishes late.
export function useFilmstripHandoff() {
  const [pending, waitFor] = useState<string | null>(null);
  const presented = useCallback(() => {
    waitFor(current => current === pending ? null : current);
  }, [pending]);
  useEffect(() => {
    if (pending == null) return;
    // Never cover retry UI indefinitely if native image delivery stalls.
    const timer = setTimeout(presented, 2000);
    return () => clearTimeout(timer);
  }, [pending, presented]);
  return { pending, waitFor, presented };
}

export function pageTranslation(index: number, width: number, first: boolean, last: boolean) {
  const stride = width + Math.min(40, width * 0.1);
  return {
    inputRange: [(index - 1) * pitch, index * pitch, (index + 1) * pitch],
    // At the ends (including a fast fling outrunning JS), keep an image
    // on screen until the window catches up. Off-screen pages stay clipped.
    outputRange: [first ? 0 : stride, 0, last ? 0 : -stride],
    extrapolate: "clamp" as const,
  };
}

function PreviewPage({ index, first, last, width, offset, source, fallback, device, center }: {
  index: number; first: boolean; last: boolean; width: number; offset: Animated.Value;
  source?: ImageSource; fallback?: ImageSource; device: boolean; center: boolean;
}) {
  const { t } = useTranslation();
  const x = useMemo(() => offset.interpolate(pageTranslation(index, width, first, last)),
    [offset, index, width, first, last]);
  const [failure, setFailure] = useState<{ uri?: string; retried: boolean }>();
  const failed = failure && failure.uri === source?.uri;
  const image = failed ? (failure.retried ? undefined : fallback) : source;
  const displayedUri = useRef(image?.uri);
  useLayoutEffect(() => { displayedUri.current = image?.uri; }, [image?.uri]);
  return <Animated.View importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { transform: [{ translateX: x }] }]}>
    {image ? <Image testID={center ? "filmstrip-preview-image" : undefined} source={image} contentFit="contain"
      priority={center ? "high" : "normal"} transition={0} recyclingKey={image.uri} onError={() => {
        if (displayedUri.current === image.uri) setFailure({ uri: source?.uri, retried: !!failed });
      }}
      cachePolicy={device ? "memory" : "memory-disk"} allowDownscaling style={StyleSheet.absoluteFill} />
    : <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Text testID={center ? "filmstrip-preview-unavailable" : undefined} style={{ color: "#64676e", textAlign: "center" }}>
          {t(device ? "fusion.local.unavailable" : "fusion.media.failed")}
        </Text>
      </View>}
  </Animated.View>;
}

export function FilmstripPreview<T extends Frame>({ slides, activeIndex, previewIndex, width, offset, source, local, waiting = false }: {
  slides: T[]; activeIndex: number; previewIndex: number | null; width: number; offset: Animated.Value;
  source: (slide: T, skipCache?: boolean) => ImageSource | undefined; local?: boolean; waiting?: boolean;
}) {
  const center = previewIndex ?? activeIndex;
  const dragging = previewIndex != null;
  const opacity = useAnimatedValue(0);
  const previous = useRef<string | undefined>(undefined);
  const key = slides[center]?.key;
  useLayoutEffect(() => {
    if (dragging || previous.current == null || previous.current !== key) {
      previous.current = dragging ? key : undefined;
      opacity.setValue(dragging ? 1 : 0);
      return;
    }
    if (waiting) return;
    previous.current = undefined;
    // The destination has drawn its image or reached the retry UI.
    const handoff = Animated.timing(opacity, {
      toValue: 0, duration: 95, useNativeDriver: true, isInteraction: false,
    });
    handoff.start();
    return () => handoff.stop();
  }, [dragging, key, opacity, waiting]);

  // Keep the immediate neighbours warm before touch-down. Use the same
  // thumbnail sources as the strip, without starting video or live playback.
  const pages = useMemo(() => {
    const radius = dragging ? 3 : 1;
    const first = Math.max(0, center - radius);
    return slides.slice(first, center + radius + 1).map((item, i) => {
      const image = source(item);
      const device = !!local || !!item.local_uri;
      const fallback = !device && image?.uri?.startsWith("file://") ? source(item, true) : undefined;
      return { key: item.key, index: first + i, source: image, fallback, device };
    });
  }, [center, dragging, slides, source, local]);

  return <Animated.View pointerEvents="none" testID={dragging ? "filmstrip-preview" : undefined}
    accessibilityElementsHidden style={[styles.preview, { opacity }]}>
    {pages.map(({ key: id, ...page }, i) => (
      <PreviewPage key={id} {...page} width={width} offset={offset} first={i === 0} last={i === pages.length - 1}
        center={dragging && page.index === center} />
    ))}
  </Animated.View>;
}

const Thumbnail = memo(function Thumbnail({ item, index, total, selected, source, id, local, choose, offset }: {
  offset: Animated.Value; item: Frame; index: number; total: number; selected: boolean; id: string; local?: boolean;
  source: (index: number, skipCache?: boolean) => ImageSource | undefined; choose: (index: number) => void;
}) {
  // Drive the lens on the native scroll clock. The layout pitch never
  // changes, so enlarging the centre frame cannot displace the scroll target.
  const lens = useMemo(() => {
    const inputRange = [(index - 1) * pitch, index * pitch, (index + 1) * pitch];
    return {
      scale: offset.interpolate({ inputRange, outputRange: [1, 1.2, 1], extrapolate: "clamp" }),
      opacity: offset.interpolate({ inputRange, outputRange: [0, 1, 0], extrapolate: "clamp" }),
    };
  }, [index, offset]);
  const image = useMemo(() => source(index), [source, index]);
  const [badUri, setBadUri] = useState<string>();
  const cachedFile = !local && !item.local_uri && image?.uri?.startsWith("file://") ? image.uri : undefined;
  const fallback = cachedFile && badUri === cachedFile ? source(index, true) : undefined;
  return <Pressable testID={id + "-" + item.key} accessibilityRole="button"
    accessibilityState={{ selected }} accessibilityLabel={String(index + 1) + " / " + total}
    onPress={() => choose(index)} style={styles.cell}>
    <Animated.View style={{ transform: [{ scale: lens.scale }] }}>
      <Image source={fallback ?? image} priority={selected ? "high" : "normal"} transition={0} recyclingKey={item.key}
        onError={cachedFile && !fallback ? () => setBadUri(cachedFile) : undefined}
        style={styles.image} contentFit="cover" cachePolicy={local || item.local_uri ? "memory" : "memory-disk"} />
      <Animated.View pointerEvents="none" style={[styles.focus, { opacity: lens.opacity }]} />
    </Animated.View>
  </Pressable>;
});

// Use one native event for the continuous lens and the discrete frame changes.
// Listening to an Animated.Value instead would add a separate async round trip.
function ScrollTrack({ offset, onOffset, ...props }: ComponentPropsWithRef<typeof Animated.FlatList<Frame>> & {
  offset: Animated.Value; onOffset: (x: number) => void;
}) {
  const scroll = useMemo(() => Animated.event<NativeScrollEvent>(
    [{ nativeEvent: { contentOffset: { x: offset } } }],
    { useNativeDriver: true, listener: event => onOffset(event.nativeEvent.contentOffset.x) },
  ), [offset, onOffset]);
  return <Animated.FlatList<Frame> {...props} onScroll={scroll} />;
}

export function ThumbnailStrip<T extends Frame>({
  slides, activeIndex, source, onSelect, onPreview, local, offset, disabled = false,
}: {
  slides: T[]; activeIndex: number; source: (slide: T, skipCache?: boolean) => ImageSource | undefined;
  onSelect: (index: number) => void; onPreview: (index: number | null) => void;
  local?: boolean; disabled?: boolean; offset: Animated.Value;
}) {
  const list = useRef<Animated.FlatList<Frame>>(null);
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width);
  const edge = Math.max(0, (width - pitch) / 2);
  // Mount only the visible frames and a small margin, even far into an
  // album. A stable contentOffset prevents FlatList from aligning the first
  // mounted item to the left after we have already centred the selected one.
  const [start] = useState(() => {
    const radius = Math.ceil(edge / pitch) + 2;
    return {
      first: Math.max(0, activeIndex - radius),
      size: radius * 2 + 1,
      offset: { x: Math.max(0, activeIndex) * pitch, y: 0 },
    };
  });
  const dragging = useRef(false);
  const released = useRef(false);
  const center = useRef(-1);
  const [preview, setPreview] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const previous = useRef<{ index: number; width: number; key?: string } | null>(null);
  const count = slides.length;
  const sourceAt = useCallback((index: number, skipCache?: boolean) => source(slides[index], skipCache), [source, slides]);
  const activeKey = slides[activeIndex]?.key;
  const id = local ? "local-filmstrip" : "viewer-filmstrip";

  const align = useCallback((index: number, animated: boolean) => {
    if (index < 0 || index >= count || count <= 1) return;
    list.current?.scrollToOffset({ offset: pitch * index, animated });
  }, [count]);

  // Do not feed the changing preview back to the scroll view. Rebase without
  // animation when earlier pages are prepended or the viewport changes size.
  useLayoutEffect(() => {
    if (dragging.current && !disabled && previous.current?.width === width) return;
    const last = previous.current;
    previous.current = { index: activeIndex, width, key: activeKey };
    if (dragging.current) {
      clearTimeout(timer.current);
      dragging.current = false;
      setPreview(null);
      onPreview(null);
    }
    if (last && last.width === width && last.index === activeIndex && last.key === activeKey) return;
    const animated = !!last && last.width === width && last.key !== activeKey && Math.abs(last.index - activeIndex) < 12;
    if (!animated) offset.setValue(Math.max(0, activeIndex) * pitch);
    align(activeIndex, animated);
  }, [activeIndex, activeKey, align, width, disabled, onPreview, offset]);

  useEffect(() => () => {
    clearTimeout(timer.current);
    if (dragging.current) onPreview(null);
  }, [onPreview]);

  const choose = useCallback((index: number) => {
    if (disabled || !slides[index]) return;
    clearTimeout(timer.current);
    dragging.current = false;
    setPreview(null);
    onPreview(null);
    previous.current = { index, width, key: slides[index].key };
    align(index, true);
    onSelect(index);
  }, [align, disabled, onPreview, onSelect, slides, width]);

  const update = useCallback((x: number) => {
    const index = centerIndex(x, count);
    if (index === center.current) return;
    center.current = index;
    setPreview(index);
    onPreview(index);
  }, [count, onPreview]);
  const settle = useCallback(() => {
    if (dragging.current && released.current) choose(center.current);
  }, [choose]);
  // A slow drag can finish without a momentum-end callback. Never settle a
  // stationary finger until it lifts, and keep following every inertial frame.
  const afterScroll = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(settle, 120);
  }, [settle]);
  const onOffset = useCallback((value: number) => {
    if (!dragging.current) return;
    update(value);
    if (released.current) afterScroll();
  }, [afterScroll, update]);

  if (count <= 1) return null;
  return <View testID={id} style={styles.strip} onLayout={e => {
    const measured = e.nativeEvent.layout.width;
    if (measured > 0) setWidth(measured);
  }}>
    <ScrollTrack ref={list} testID={id + "-scroll"} data={slides} horizontal
      scrollEnabled={!disabled} showsHorizontalScrollIndicator={false}
      snapToInterval={pitch} decelerationRate="fast" bounces={false} overScrollMode="never"
      scrollEventThrottle={16} contentContainerStyle={{ paddingHorizontal: edge }}
      keyExtractor={s => s.key} extraData={preview ?? activeIndex} initialNumToRender={start.size}
      initialScrollIndex={start.first} contentOffset={start.offset}
      getItemLayout={(_, index) => ({ length: pitch, offset: edge + pitch * index, index })}
      onContentSizeChange={() => { if (!dragging.current) align(activeIndex, false); }}
      windowSize={5} onScrollBeginDrag={event => {
        if (disabled) return;
        clearTimeout(timer.current);
        dragging.current = true;
        released.current = false;
        center.current = -1;
        update(event.nativeEvent.contentOffset.x);
      }}
      offset={offset} onOffset={onOffset}
      onScrollEndDrag={event => {
        if (!dragging.current) return;
        update(event.nativeEvent.contentOffset.x);
        released.current = true;
        afterScroll();
      }}
      onMomentumScrollEnd={event => {
        if (!dragging.current || !released.current) return;
        update(event.nativeEvent.contentOffset.x);
        settle();
      }}
      renderItem={({ index }) => <Thumbnail offset={offset} id={id} item={slides[index]} index={index} total={count}
        selected={index === (preview ?? activeIndex)} source={sourceAt} local={local} choose={choose} />}
    />
  </View>;
}
