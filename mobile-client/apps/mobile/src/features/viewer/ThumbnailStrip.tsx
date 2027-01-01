import { type ComponentPropsWithRef, type ReactNode, memo, useSyncExternalStore, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Animated, useAnimatedValue, Pressable, StyleSheet, Text, View, useWindowDimensions, type NativeScrollEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { Image, type ImageSource } from "expo-image";
import { useTheme, type ThemeColors } from "@/theme";
import { studioFor } from "@/theme/palettes";
import { stripHeight } from "./ViewerChrome";

const pitch = 36;
const frameRadius = { tide: 0, wisteria: 8, celadon: 6, apricot: 2 };
type Frame = { key: string; local_uri?: string | null };
const styles = StyleSheet.create({
  strip: { height: stripHeight },
  cell: { width: pitch, height: stripHeight, alignItems: "center", justifyContent: "center" },
  image: { width: pitch - 5, height: 34 },
  focus: { ...StyleSheet.absoluteFill, borderWidth: 1.25 },
  preview: { ...StyleSheet.absoluteFill, overflow: "hidden" },
});

export function centerIndex(x: number, count: number) {
  return Math.max(0, Math.min(count - 1, Math.round(x / pitch)));
}

// One native scroll value drives the lens and the full-width preview pages.
// React only updates the small window of mounted photos at half-pitch crossings.
export function useFilmstripOffset(index: number) {
  return useAnimatedValue(Math.max(0, index) * pitch);
}

// Keep the continuous scroll on the native Animated graph. Only the small
// readouts need a new index at a midpoint. The viewer itself only observes
// the start and end of the drag, not every photo that flies past.
function createCursor() {
  let index: number | null = null;
  const listeners = new Set<() => void>();
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    read: () => index,
    moving: () => index != null,
    set(next: number | null) {
      if (next === index) return;
      index = next;
      listeners.forEach(notify => notify());
    },
  };
}

type Cursor = ReturnType<typeof createCursor>;
export function FilmstripPosition({ cursor, children }: {
  cursor: Cursor; children: (index: number | null) => ReactNode;
}) {
  return children(useSyncExternalStore(cursor.subscribe, cursor.read));
}

type Tap = { key: string; index: number; from?: string };
export function useFilmstripNavigation(slides: Frame[], activeIndex: number, disabled = false) {
  const [cursor] = useState(createCursor);
  const [request, setRequest] = useState<Tap | null>(null);
  const moving = useSyncExternalStore(cursor.subscribe, cursor.moving);
  const from = slides[activeIndex]?.key;
  const cancelTap = useCallback(() => setRequest(null), []);
  const onTap = useCallback((index: number) => {
    if (disabled || !slides[index]) return;
    setRequest(index === activeIndex ? null : { index, key: slides[index].key, from });
  }, [activeIndex, disabled, from, slides]);
  const onPreview = useCallback((index: number | null) => {
    if (index !== null && !cursor.moving()) setRequest(null);
    cursor.set(index);
  }, [cursor]);
  const tap = !disabled && request && slides[request.index]?.key === request.key &&
    (from === request.from || from === request.key) ? request : null;
  // Discard a stale selection before a changed library can render it again.
  if (request && !tap) setRequest(null);
  return { cursor, onPreview, onTap, tap, cancelTap, moving: !disabled && moving };
}

// A tap jumps over unmounted pager cells. Keep the old page in place until
// the new preview has drawn, then move the pager behind that exact image.
// This cover never follows the programmatic scroll of the thumbnail row.
export function TapPreview<T extends Frame>({ item, index, source, local, waiting, onSelect, onDone }: {
  item: T; index: number; source: (item: T, skipCache?: boolean) => ImageSource | undefined;
  local?: boolean; waiting: boolean; onSelect: (index: number) => void; onDone: () => void;
}) {
  const theme = useTheme();
  const device = !!local || !!item.local_uri;
  const [retry, setRetry] = useState(false);
  const image = useMemo(() => source(item, retry), [item, retry, source]);
  const [phase, setState] = useState<"loading" | "ready" | "failed" | "committed">("loading");
  const state = phase === "loading" && !image?.uri ? "failed" : phase;
  // Do not crossfade the entire opaque layer over its identical destination.
  // On Android the background and image can receive alpha separately, which
  // shows a flash of the background halfway through an otherwise static swap.
  const visible = state === "ready" || state === "committed";
  useEffect(() => {
    if (state !== "loading") return;
    const timer = setTimeout(() => setState(s => s === "loading" ? "failed" : s), 1100);
    return () => clearTimeout(timer);
  }, [image?.uri, state]);
  useEffect(() => {
    if (state === "failed") {
      onSelect(index);
      onDone();
    } else if (state === "ready") {
      const frame = requestAnimationFrame(() => {
        onSelect(index);
        setState("committed");
      });
      return () => cancelAnimationFrame(frame);
    } else if (state === "committed" && !waiting) {
      // Leave the cover in place until the native scroll and the drawable
      // have both arrived, then remove it on a frame boundary.
      const frame = requestAnimationFrame(onDone);
      return () => cancelAnimationFrame(frame);
    }
  }, [index, onDone, onSelect, state, waiting]);

  return <View pointerEvents="none" testID="filmstrip-tap"
    style={[styles.preview, { backgroundColor: theme.background, opacity: visible ? 1 : 0 }]}>
    {image?.uri && <Image key={image.uri} testID="filmstrip-tap-image" style={StyleSheet.absoluteFill}
      source={image} contentFit="contain" priority="high" transition={0} allowDownscaling
      cachePolicy={device ? "memory" : "memory-disk"}
      onDisplay={() => setState(s => s === "loading" ? "ready" : s)}
      onError={() => {
        if (state !== "loading") return;
        if (!retry && !device) setRetry(true);
        else setState("failed");
      }} />}
  </View>;
}

// A distant pager cell may not be mounted when scrolling ends. Only let
// the chosen cell release its preview, even if another photo finishes late.
export function useFilmstripHandoff() {
  const [pending, setPending] = useState<string | null>(null);
  const target = useRef<{ key: string; x?: number; drawn: boolean; landed: boolean } | null>(null);
  const lastX = useRef<number | undefined>(undefined);
  const waitFor = useCallback((key: string | null, x?: number) => {
    target.current = key ? { key, x, drawn: false,
      landed: x == null || (lastX.current != null && Math.abs(lastX.current - x) < 1) } : null;
    setPending(key);
  }, []);
  const onOffset = useCallback((x: number) => {
    lastX.current = x;
    const page = target.current;
    if (!page || page.x == null) return;
    page.landed = Math.abs(page.x - x) < 1;
    if (page.landed && page.drawn) waitFor(null);
  }, [waitFor]);
  const presented = useCallback(() => {
    const page = target.current;
    if (!page || page.key !== pending) return;
    page.drawn = true;
    if (page.landed) waitFor(null);
  }, [pending, waitFor]);
  useEffect(() => {
    if (pending == null) return;
    // Never cover retry UI indefinitely if native image delivery stalls.
    const timer = setTimeout(() => waitFor(null), 2000);
    return () => clearTimeout(timer);
  }, [pending, waitFor]);
  return { pending, waitFor, presented, onOffset };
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

const PreviewPage = memo(function PreviewPage({ index, first, last, width, offset, sourceAt, device, center, muted }: {
  index: number; first: boolean; last: boolean; width: number; offset: Animated.Value;
  sourceAt: (index: number, skipCache?: boolean) => ImageSource | undefined; device: boolean; center: boolean; muted: string;
}) {
  const { t } = useTranslation();
  const x = useMemo(() => offset.interpolate(pageTranslation(index, width, first, last)),
    [offset, index, width, first, last]);
  const source = useMemo(() => sourceAt(index), [sourceAt, index]);
  const [failure, setFailure] = useState<{ uri?: string; retried: boolean }>();
  const failed = failure && failure.uri === source?.uri;
  const fallback = useMemo(() => failed && !device && source?.uri?.startsWith("file://")
    ? sourceAt(index, true) : undefined, [failed, device, index, source, sourceAt]);
  const image = failed ? (failure.retried ? undefined : fallback) : source;
  const displayedUri = useRef(image?.uri);
  useLayoutEffect(() => { displayedUri.current = image?.uri; }, [image?.uri]);
  return <Animated.View importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { transform: [{ translateX: x }] }]}>
    {image ? <Image testID={center ? "filmstrip-preview-image" : undefined} source={image} contentFit="contain"
      priority="normal" transition={0} recyclingKey={image.uri} onError={() => {
        if (displayedUri.current === image.uri) setFailure({ uri: source?.uri, retried: !!failed });
      }}
      cachePolicy={device ? "memory" : "memory-disk"} allowDownscaling style={StyleSheet.absoluteFill} />
    : <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Text testID={center ? "filmstrip-preview-unavailable" : undefined} style={{ color: muted, textAlign: "center" }}>
          {t(device ? "fusion.local.unavailable" : "fusion.media.failed")}
        </Text>
      </View>}
  </Animated.View>;
});

export function FilmstripPreview<T extends Frame>({ slides, activeIndex, previewIndex, width, offset, source, local, waiting = false }: {
  slides: T[]; activeIndex: number; previewIndex: number | null; width: number; offset: Animated.Value;
  source: (slide: T, skipCache?: boolean) => ImageSource | undefined; local?: boolean; waiting?: boolean;
}) {
  const theme = useTheme();
  const center = previewIndex ?? activeIndex;
  const dragging = previewIndex != null;
  const opacity = useAnimatedValue(0);
  const visible = useRef(false);
  const key = slides[center]?.key;
  useLayoutEffect(() => {
    if (dragging) {
      if (!visible.current) opacity.setValue(1);
      visible.current = true;
      return;
    }
    if (!visible.current || waiting) return;
    visible.current = false;
    opacity.setValue(0);
  }, [dragging, key, opacity, waiting]);

  // Keep seven pages warm across touch-down and release. Move the window
  // in small batches. A midpoint never reopens the surviving neighbours.
  const sourceAt = useCallback((index: number, skipCache?: boolean) =>
    source(slides[index], skipCache), [source, slides]);
  const anchor = Math.round(center / 3) * 3;
  const first = Math.max(0, anchor - 3);
  const end = Math.min(slides.length, anchor + 4);
  return <Animated.View pointerEvents="none" testID={dragging ? "filmstrip-preview" : undefined}
    accessibilityElementsHidden style={[styles.preview, { backgroundColor: theme.background, opacity }]}>
    {slides.slice(first, end).map((item, i) => (
      <PreviewPage key={item.key} index={first + i} sourceAt={sourceAt} muted={theme.muted} device={!!local || !!item.local_uri}
        width={width} offset={offset} first={i === 0} last={first + i === end - 1}
        center={dragging && first + i === center} />
    ))}
  </Animated.View>;
}

const Thumbnail = memo(function Thumbnail({ item, index, total, selectedByPager, cursor, source, id, local, choose, offset, theme, radius }: {
  theme: ThemeColors; radius: number;
  offset: Animated.Value; item: Frame; index: number; total: number; selectedByPager: boolean; cursor: Cursor; id: string; local?: boolean;
  source: (index: number, skipCache?: boolean) => ImageSource | undefined; choose: (index: number) => void;
}) {
  const selected = useSyncExternalStore(cursor.subscribe, () => cursor.read() == null ? selectedByPager : cursor.read() === index);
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
        style={[styles.image, { borderRadius: radius, backgroundColor: theme.border }]} contentFit="cover" cachePolicy={local || item.local_uri ? "memory" : "memory-disk"} />
      <Animated.View pointerEvents="none" style={[styles.focus, { opacity: lens.opacity, borderRadius: radius, borderColor: theme.brand }]} />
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
  slides, activeIndex, source, onSelect, onPreview, local, offset, disabled = false, onTap,
}: {
  slides: T[]; activeIndex: number; source: (slide: T, skipCache?: boolean) => ImageSource | undefined;
  onSelect: (index: number) => void; onTap?: (index: number) => void; onPreview: (index: number | null) => void;
  local?: boolean; disabled?: boolean; offset: Animated.Value;
}) {
  const theme = useTheme();
  const studio = studioFor(theme);
  const radius = studio ? frameRadius[studio] : 3;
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
  const [selection] = useState(createCursor);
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
      selection.set(null);
      onPreview(null);
    }
    if (last && last.width === width && last.index === activeIndex && last.key === activeKey) return;
    const animated = !!last && last.width === width && last.key !== activeKey && Math.abs(last.index - activeIndex) < 12;
    if (!animated) offset.setValue(Math.max(0, activeIndex) * pitch);
    align(activeIndex, animated);
  }, [activeIndex, activeKey, align, width, disabled, onPreview, offset, selection]);

  useEffect(() => () => {
    clearTimeout(timer.current);
    if (dragging.current) onPreview(null);
  }, [onPreview]);

  const choose = useCallback((index: number, settled = false) => {
    if (disabled || !slides[index]) return;
    clearTimeout(timer.current);
    dragging.current = false;
    selection.set(null);
    onPreview(null);
    previous.current = { index, width, key: slides[index].key };
    align(index, true);
    if (!settled && onTap) onTap(index);
    else onSelect(index);
  }, [align, disabled, onPreview, onSelect, onTap, selection, slides, width]);

  const update = useCallback((x: number) => {
    const index = centerIndex(x, count);
    if (index === center.current) return;
    center.current = index;
    selection.set(index);
    onPreview(index);
  }, [count, onPreview, selection]);
  const settle = useCallback(() => {
    if (dragging.current && released.current) choose(center.current, true);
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
  return <View testID={id} style={[styles.strip, { backgroundColor: theme.background }]} onLayout={e => {
    const measured = e.nativeEvent.layout.width;
    if (measured > 0) setWidth(measured);
  }}>
    <ScrollTrack ref={list} testID={id + "-scroll"} data={slides} horizontal
      scrollEnabled={!disabled} showsHorizontalScrollIndicator={false}
      snapToInterval={pitch} decelerationRate="fast" bounces={false} overScrollMode="never"
      scrollEventThrottle={16} contentContainerStyle={{ paddingHorizontal: edge }}
      keyExtractor={s => s.key} extraData={activeIndex} initialNumToRender={start.size}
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
      renderItem={({ index }) => <Thumbnail theme={theme} radius={radius} offset={offset} id={id} item={slides[index]} index={index} total={count}
        selectedByPager={index === activeIndex} cursor={selection} source={sourceAt} local={local} choose={choose} />}
    />
  </View>;
}
