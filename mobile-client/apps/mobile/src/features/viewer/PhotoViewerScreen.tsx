import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useViewerEntrance } from "./useViewerEntrance";
import { ActivityIndicator, Animated, Platform, Pressable, StatusBar, View, useWindowDimensions, type FlatList, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { usePagerDrag } from "./viewerGestures";
import { ViewerPager } from "./ViewerPager";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  bigThumbnailUrl,
  embeddedMediaUrl,
  mediaHeaders,
  photoUrl,
  squareThumbnailSmallUrl,
  squareThumbnailUrl,
  useSiteSettingsQuery,
  videoUrl,
  type People,
} from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import {
  albumsContainingPhoto,
  localAssetById,
  personIdByName,
  photoFlagsByHash,
  photoSummaryByHash,
  remotePhotoIdByHash,
  type PhotoAlbumRow,
  type PhotoFlags,
  type PhotoSummary,
  type ViewerSlide,
} from "@/db/queries/detail";
import { useMutations } from "@/mutations/useMutations";
import { useAccountPermissions } from "@/features/albums/useAccountPermissions";
import { useAuthStore } from "@/stores/auth";
import { ShareSheet } from "@/features/sharing/ShareSheet";
import { TextPromptModal } from "@/components/TextPromptModal";
import { AlbumPickerSheet } from "@/components/AlbumPickerSheet";
import type { SheetDetent } from "@/components/BottomSheet";
import { useAccessToken } from "@/hooks/use-access-token";
import { RemoteVideoSlide } from "./RemoteVideoSlide";
import { RemotePhotoSlide } from "./RemotePhotoSlide";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { serverAddress } from "@/lib/apiClient";
import { goBackOr } from "@/lib/navigation";
import { Icon } from "@/components/Icon";
import { useMotionPhoto } from "@/components/MediaBadge";
import { useToastStore } from "@/stores/toasts";
import { usePhotoDetail } from "./usePhotoDetail";
import { useAfterFirstPaint } from "./useAfterFirstPaint";
import { useViewerWindow } from "./useViewerWindow";
import { seedSlideFromParams } from "./route";
import { PhotoInfoSheet } from "./PhotoInfoSheet";
import { ViewerActionBar } from "./ViewerActionBar";
import { SendPhotos } from "@/features/sharing/SendPhotos";
import {
  FilmstripPosition, FilmstripPreview, TapPreview, ThumbnailStrip,
  useFilmstripHandoff, useFilmstripNavigation, useFilmstripOffset,
} from "./ThumbnailStrip";
import { ViewerTopBar, useViewerSurface, viewerHeading, ViewerFooter, actionHeight, headerHeight, stripHeight } from "./ViewerChrome";
import { DevicePhotoSlide } from "./DevicePhotoSlide";
import { thumbPath } from "@/sync/thumbs";
import { VideoSeeking } from "./VideoTransport";
import { VideoSlide } from "./VideoSlide";
import { LivePhotoSlide, motionPosition } from "./LivePhotoSlide";
import { FaceOverlay } from "./FaceOverlay";
import { OriginalFileSheet } from "@/features/files/OriginalFileSheet";
import { TagEditor } from "@/features/tags/TagEditor";
import { usePhotoTags } from "@/features/tags/usePhotoTags";
import { CaptureTimeEditor } from "./CaptureTimeEditor";
import { captureTimeSnapshot } from "@/db/captureTime";
import { useSettingsStore } from "@/stores/settings";

/**
 * Full-screen viewer — the mobile answer to the web lightbox (see
 * `plans/mobile-v2/07-lightbox-parity.md`).
 *
 * Pages horizontally over the current timeline context (from the mirror),
 * opening at the tapped photo. Chrome (top bar, filmstrip, action bar) toggles
 * on a single tap; the info surface is a draggable bottom sheet, because a phone
 * has no room for the web's 400px sidebar.
 *
 * The route param is *any* identity the grid can hand it: a remote photo id, an
 * image hash, or a local asset id. It used to be an image hash only, and callers
 * guarded with `if (item.imageHash)` — so tapping a camera-roll photo that had
 * not been hashed yet did literally nothing, which is why the lightbox was
 * reported as "not implemented". Local-only slides render from their
 * `ph://` / `content://` uri and say, in the sheet, why the server-side sections
 * are empty rather than showing blanks.
 *
 * ## The first frame
 *
 * Device report: "clicking on a photo to open up a lightbox takes a while".
 * Nothing on the critical path to painting the tapped photo may touch the
 * timeline. The grid seeds the route with the slide it already has (`./route`),
 * along with the neighbours already in memory. Detail requests, album reads
 * and big-image prefetch remain deferred.
 */
export function PhotoViewerScreen() {
  const params = useLocalSearchParams<{
    id: string;
    vc?: string;
    computerOnly?: string;
    computerWindow?: string;
    browse?: string;
    editTime?: string;
    timeReviewId?: string;
    editTags?: string;
    tagReviewId?: string;
  }>();
  const routeId = params.id;
  // Frozen for the life of this screen instance: the viewer is opened at one
  // photo and pages from there, so a param identity change must not re-key the
  // pager.
  const [id] = useState(routeId);
  const [seed] = useState(() => seedSlideFromParams(params));
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const db = useDb();
  const token = useAccessToken();
  const base = serverAddress();
  const mutations = useMutations();
  const permissions = useAccountPermissions();
  const ownerId = useAuthStore((s) => s.userId);
  const isOnline = useOnlineStatus();
  const insets = useSafeAreaInsets();
  const pushToast = useToastStore((s) => s.push);
  const { width, height: available } = useWindowDimensions();
  const headers = useMemo(() => mediaHeaders(token), [token]);

  const [seeking, lockPager] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [sharingPhoto, setSharingPhoto] = useState<string | null>(null);
  const [viewerFocused, setViewerFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setViewerFocused(true);
      return () => setViewerFocused(false);
    }, []),
  );
  const [detent, setDetent] = useState<SheetDetent>("hidden");
  const [currentKey, setCurrentKey] = useState<string | undefined>(undefined);
  const [pickingAlbum, setPickingAlbum] = useState(false);
  const [editingTimestamp, setEditingTimestamp] = useState(params.editTime === "1");
  const [timeReviewId] = useState(() => { const n = Number(params.timeReviewId); return Number.isSafeInteger(n) && n > 0 ? n : undefined; });
  const connectionServer = useSettingsStore(s => s.serverUrl);
  const timeIdentity = JSON.stringify([connectionServer, ownerId, permissions.edit]);
  const [previousTimeIdentity, setPreviousTimeIdentity] = useState(timeIdentity);
  if (previousTimeIdentity !== timeIdentity) {
    setPreviousTimeIdentity(timeIdentity);
    setEditingTimestamp(false);
  }
  const [renamingPerson, setRenamingPerson] = useState<People | null>(null);
  const [highlightedFace, setHighlightedFace] = useState<number | null>(null);
  const [originalFile, setOriginalFile] = useState<{
    photoId: string;
    imageHash: string;
  } | null>(null);
  const [tagEditing, setTagEditing] = useState(params.editTags === "1");
  const [tagReviewId] = useState(() => {
    const value = Number(params.tagReviewId);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  });

  const listRef = useRef<FlatList<ViewerSlide>>(null);
  const { pending, waitFor, presented, onOffset } = useFilmstripHandoff();
  const selectedFrame = useRef<string | null>(null);
  const [pagerLoaded, setPagerLoaded] = useState(false);
  const onPagerLayout = useCallback(() => setPagerLoaded(true), []);
  const [pagerContentWidth, setPagerContentWidth] = useState(0);
  const onPagerContentSizeChange = useCallback((value: number) => setPagerContentWidth(value), []);
  const lastPagerOffset = useRef(0);
  const pendingRestore = useRef<{
    offset: number;
    nativeConfirmed: boolean;
    completed: boolean;
    finish: () => void;
  } | null>(null);
  const onPagerScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = event.nativeEvent.contentOffset.x;
    lastPagerOffset.current = offset;
    onOffset(offset);
    const pending = pendingRestore.current;
    if (pending) {
      pending.nativeConfirmed = Math.abs(offset - pending.offset) < 1;
      if (pending.nativeConfirmed && pending.completed) pending.finish();
    }
  }, [onOffset]);
  const ready = useAfterFirstPaint();

  // Pager context: a window of the timeline (mirror) *around* the tapped photo,
  // extended as the user swipes. The first render reuses the grid window.
  const [currentIndex, setCurrentIndex] = useState(0);
  const { slides, restoreIndex, restored } = useViewerWindow({
    id: id ?? "",
    seed,
    currentIndex,
    computerOnly: params.computerOnly === "1",
    windowToken: typeof params.computerWindow === "string" ? params.computerWindow : undefined,
    browseKey: typeof params.browse === "string" ? params.browse : undefined,
    context: typeof params.vc === "string" ? params.vc : undefined,
  });

  const current = useMemo(
    () =>
      slides.find((s) => s.key === currentKey) ??
      slides[restoreIndex ?? currentIndex] ??
      slides[0],
    [slides, currentKey, currentIndex, restoreIndex],
  );
  const hash = current?.image_hash ?? null;
  const stripIndex = slides.indexOf(current);
  const { theme, backgroundColor, barStyle } = useViewerSurface(chromeVisible, current?.type === "video");
  const entry = useViewerEntrance(Platform.OS === "android" && current && current.type !== "video" ? current.key : null,
    restoreIndex != null);
  const firstPresented = entry.presented;
  const { cursor, onPreview, onTap, tap, cancelTap, moving: scrubbing } =
    useFilmstripNavigation(slides, stripIndex, restoreIndex != null || !viewerFocused);
  const drag = usePagerDrag(listRef, width, slides, scrubbing || restoreIndex != null);
  const thumbnail = useCallback((slide: ViewerSlide, skipCache = false) => {
    const file = slide.local_uri ?? (!skipCache && slide.remote_id ? thumbPath(db, slide.remote_id) : null);
    return file ? { uri: file } : slide.image_hash && headers.Authorization
      ? { uri: squareThumbnailSmallUrl(base, slide.image_hash), headers } : undefined;
  }, [base, db, headers]);
  // A square grid thumbnail crops the edges. For a tap, match the full
  // page's aspect and cache key, falling back to the tile when offline.
  const tapSource = useCallback((slide: ViewerSlide, fallback = false) =>
    !fallback && slide.type !== "video" && slide.image_hash && !slide.local_uri && headers.Authorization
      ? sourceFor(slide, base, headers) : thumbnail(slide), [base, headers, thumbnail]);
  const stripOffset = useFilmstripOffset(stripIndex);
  const chooseFrame = useCallback((index: number) => {
    if (restoreIndex != null || !slides[index]) return;
    waitFor(slides[index].type === "video" ? null : slides[index].key, index * width);
    selectedFrame.current = slides[index].key;
    listRef.current?.scrollToIndex({ index, animated: false });
    setCurrentKey(slides[index].key);
    setCurrentIndex(index);
  }, [restoreIndex, slides, waitFor, width]);

  const onViewableItemsChanged = useCallback(
    ({
      viewableItems,
    }: {
      viewableItems: { key?: string | number | null; index?: number | null }[];
    }) => {
      // Delayed native callbacks may still use the indices from before a
      // prepend. Never change the action target on an ambiguous swipe.
      if (restoreIndex !== null || viewableItems.length !== 1) return;
      const { key, index } = viewableItems[0];
      if (typeof index !== "number" || typeof key !== "string" || slides[index]?.key !== key) return;
      if (selectedFrame.current && key !== selectedFrame.current) return;
      selectedFrame.current = null;
      setCurrentKey(key);
      setCurrentIndex(index);
    },
    [restoreIndex, slides],
  );

  /**
   * The window grows at both ends, and growth at the *start* shifts every index
   * under the pager. Exact fixed-width offsets avoid cell-measurement races.
   * Wait for the native content to be scrollable, then confirm the actual
   * native offset before releasing the seed-to-window or prepend guard.
   */
  useLayoutEffect(() => {
    if (restoreIndex == null || !pagerLoaded || pagerContentWidth + 1 < (restoreIndex + 1) * width) return;
    const target = restoreIndex;
    let active = true;
    const pending = {
      offset: target * width,
      nativeConfirmed: Math.abs(lastPagerOffset.current - target * width) < 1,
      completed: false,
      finish: () => {
        if (!active) return;
        pendingRestore.current = null;
        selectedFrame.current = null;
        setCurrentKey(slides[target]?.key);
        setCurrentIndex(target);
        restored();
      },
    };
    pendingRestore.current = pending;
    function restore() {
      try {
        const list = listRef.current;
        if (!list) return;
        list.scrollToIndex({ index: target, animated: false });
        if (active) {
          pending.completed = true;
          if (pending.nativeConfirmed) pending.finish();
        }
      } catch (error) {
        if (active) console.warn("Viewer index restoration failed", error);
      }
    }
    const frame = requestAnimationFrame(() => { void restore(); });
    return () => {
      active = false;
      if (pendingRestore.current === pending) pendingRestore.current = null;
      cancelAnimationFrame(frame);
    };
  }, [restoreIndex, restored, pagerLoaded, pagerContentWidth, slides, width]);

  // A new slide is a new subject: a face box from the previous photo would be
  // drawn over an unrelated one.
  const [facePhotoKey, setFacePhotoKey] = useState(currentKey);
  if (facePhotoKey !== currentKey) {
    setFacePhotoKey(currentKey);
    setHighlightedFace(null);
  }

  /* ---- data ------------------------------------------------------------ */

  // Server-side rows exist only for photos the server knows about; a local-only
  // asset gets its metadata from the camera roll instead.
  const flags = useReactiveQuery<PhotoFlags | null>(
    (d) => (hash ? photoFlagsByHash(d, hash) : null),
    [hash],
  );
  const summary = useReactiveQuery<PhotoSummary | null>(
    (d) => (hash ? photoSummaryByHash(d, hash) : null),
    [hash],
  );
  const indexed = useReactiveQuery(
    (d) => (current?.local_id ? localAssetById(d, current.local_id.replace(/^device-/, "")) : null),
    [current?.local_id],
  );
  // Device metadata can be newer than the sync index or missing from it.
  const local = useMemo(() => {
    if (!current?.local_uri || !current.deviceId) return indexed;
    const same = indexed?.uri === current.local_uri ? indexed : null;
    return {
      id: current.deviceId, uri: current.local_uri, type: current.type,
      name: current.fileName || same?.name || null,
      created_at: current.timestamp ?? (same?.created_at || null),
      width: same?.width ?? null, height: same?.height ?? null, duration_ms: same?.duration_ms ?? null,
    };
  }, [current, indexed]);
  // Album membership is sheet content, never first-frame content: a two-table
  // UNION for a surface the user has not opened yet.
  const albums = useReactiveQuery<PhotoAlbumRow[]>(
    (d) => (ready && summary ? albumsContainingPhoto(d, summary.id) : []),
    [ready, summary?.id],
  );

  // Deferred: this reads the cached payload off disk and runs it through zod,
  // then fetches over the network. None of that belongs in a mount render.
  const detail = usePhotoDetail(
    ready && flags ? (hash ?? undefined) : undefined,
  );
  const photoTags = usePhotoTags(
    ready ? summary?.id : undefined,
    detent !== "hidden",
  );
  // Site settings decide whether the server wants maps shown at all — the same
  // `map_tile_provider === "none"` switch the web frontend honours.
  const settings = useSiteSettingsQuery();
  const mapsDisabled = settings.data?.map_tile_provider === "none";

  /* ---- neighbour preloading -------------------------------------------- */

  // The web lightbox preloads prev/main/next; mobile widens that to ±2 because
  // a swipe is faster and cheaper to start than a click. expo-image's disk cache
  // makes the work durable, so this doubles as offline warming. Deferred: it is
  // work for the *next* photo, and it competes with decoding this one.
  useEffect(() => {
    if (!ready || !headers.Authorization) return;
    const index = slides.findIndex((s) => s.key === current?.key);
    if (index < 0) return;
    const urls = [index - 2, index - 1, index + 1, index + 2].flatMap((i) => {
      const s: ViewerSlide | undefined = slides[i];
      return s && !s.local_uri && s.image_hash
        ? [bigThumbnailUrl(base, s.image_hash)]
        : [];
    });
    if (urls.length === 0) return;
    // Guarded: the jest expo-image stub has no prefetch, and neither does an
    // older runtime — preloading is an optimization, never a requirement.
    void Image.prefetch?.(urls, { cachePolicy: "disk", headers });
  }, [ready, slides, current?.key, base, headers]);

  /* ---- mutations ------------------------------------------------------- */

  const toggleFavorite = useCallback(() => {
    if (hash && flags) mutations.favorite([hash], flags.is_favorite === 0);
  }, [hash, flags, mutations]);
  const toggleHide = useCallback(() => {
    if (hash && flags) mutations.hide([hash], flags.hidden === 0);
  }, [hash, flags, mutations]);
  const toggleTrash = useCallback(() => {
    if (hash && flags) mutations.trash([hash], flags.in_trashcan === 0);
  }, [hash, flags, mutations]);
  const rate = useCallback(
    (r: number) => {
      if (hash) mutations.rate(hash, r);
    },
    [hash, mutations],
  );
  const saveCaption = useCallback(
    (caption: string) => {
      if (hash) mutations.caption(hash, caption);
    },
    [hash, mutations],
  );
  const removeFromAlbum = useCallback(
    (album: PhotoAlbumRow) => {
      if (hash && summary) {
        try {
          mutations.removeFromAlbum(
            album.id,
            album.title,
            [summary.id],
            [hash],
          );
        } catch {
          pushToast({ level: "error", message: t("fusion.albumReadOnly") });
        }
      }
    },
    [hash, summary, mutations, pushToast, t],
  );
  const renamePerson = useCallback(
    (name: string) => {
      const person = renamingPerson;
      setRenamingPerson(null);
      if (!person) return;
      const personId = personIdByName(db, person.name);
      if (personId == null) {
        // Renaming needs the mirrored person row: the outbox payload is keyed by
        // person id, and the face payload only carries a name.
        pushToast({ level: "error", message: t("viewer.renameUnavailable") });
        return;
      }
      mutations.renamePerson(personId, name);
    },
    [renamingPerson, db, mutations, pushToast, t],
  );

  /* ---- online-only actions --------------------------------------------- */

  const openShare = useCallback(() => {
    if (hash && permissions.share) setSharingPhoto(hash);
  }, [hash, permissions.share]);

  /* ---- navigation ------------------------------------------------------ */

  const openPhoto = useCallback(
    (imageHash: string) => {
      const index = slides.findIndex((s) => s.image_hash === imageHash);
      if (index >= 0) {
        // Already in this pager's window — scroll rather than stack a screen.
        listRef.current?.scrollToIndex({ index, animated: true });
        setCurrentKey(slides[index].key);
        setCurrentIndex(index);
        return;
      }
      router.push(`/photo/${imageHash}`);
    },
    [slides, router],
  );

  const openPerson = useCallback(
    (name: string) => {
      const personId = personIdByName(db, name);
      if (personId != null) router.push(`/(tabs)/albums/people/${personId}`);
      else router.push(`/(tabs)/search?q=${encodeURIComponent(name)}`);
    },
    [db, router],
  );

  const openAlbum = useCallback(
    (album: PhotoAlbumRow) => {
      router.push(
        album.kind === "user"
          ? `/(tabs)/albums/user/${album.id}`
          : `/(tabs)/albums/events/${album.id}`,
      );
    },
    [router],
  );

  /* ---- render ---------------------------------------------------------- */

  const captureTime = useReactiveQuery(d => summary ? captureTimeSnapshot(d, summary.id) : null, [summary?.id], ["app_meta"]);
  const computerTimeLabel = captureTime ? (captureTime.wall_clock ? `${captureTime.wall_clock.replace("T", " ")} UTC${captureTime.utc_offset}` : t("viewer.withoutTimestamp")) : undefined;
  const timestamp = summary ? summary.timestamp : current?.timestamp ?? (local?.created_at || null);
  const heading = viewerHeading(summary?.search_location || local?.name || current?.fileName, timestamp,
    i18n.language, t("viewer.withoutTimestamp"), computerTimeLabel);
  const sheetOpen = detent !== "hidden";
  const controls = chromeVisible && !sheetOpen;
  const sideInset = Math.max(insets.left, insets.right);
  const strip = slides.length > 1 && available >= 400;
  const top = chromeVisible ? insets.top + headerHeight : 0;
  const canSend = Platform.OS === "android" && !!current && (current.remote_id ? permissions.share : !!current.local_uri);
  const actions = canSend || !!flags && (permissions.edit || permissions.delete || permissions.share);
  const bottom = controls ? insets.bottom + (actions ? actionHeight : 0) + (strip ? stripHeight : 0) : 0;
  const height = Math.max(1, available - top - bottom);
  const deviceId = current?.deviceId ?? current?.local_id?.replace(/^device-/, "");
  const motion = useMotionPhoto(current && { ...current, localUri: current.local_uri, deviceId });
  const hasCompanion = hash && detail.detail?.image_hash === hash && !detail.detail.video &&
    detail.detail.embedded_media.some(m => m.type === "video");

  const toggleChrome = useCallback(() => setChromeVisible(v => !v), []);
  const renderSlide = useCallback(
    ({ item }: { item: ViewerSlide }) => {
      const active = viewerFocused && !scrubbing && item.key === current?.key;
      return <GalleryPage item={item} active={active} db={db} base={base} headers={headers}
        width={width} height={height} controls={controls} toggleChrome={toggleChrome}
        detent={detent} landing={item.key === pending} onPresented={item.key === pending ? presented : active ? firstPresented : undefined}
        slideDetail={active && item.image_hash && detail.detail?.image_hash === item.image_hash ? detail.detail : undefined}
        highlightedFace={active ? highlightedFace : null} deviceId={active ? deviceId : undefined}
        motion={active && motion} hasCompanion={active && !!hasCompanion} />;
    },
    [current?.key, viewerFocused, scrubbing, pending, presented, firstPresented, db, base, headers,
      width, height, highlightedFace, detail.detail, detent, controls, motion, hasCompanion, deviceId, toggleChrome],
  );

  // The expanded window can draw its first row before scrollToIndex is
  // acknowledged. Keep the tapped item over that transient offset.
  const anchor = restoreIndex != null && restoreIndex > 0 ? slides[restoreIndex] : null;
  const anchorFile = anchor?.local_uri ?? (anchor?.remote_id ? thumbPath(db, anchor.remote_id) : null);
  const anchorSource = anchorFile ? { uri: anchorFile }
    : anchor?.image_hash && headers.Authorization ? { uri: squareThumbnailUrl(base, anchor.image_hash), headers } : null;

  return (
    <Animated.View testID="viewer-entrance" pointerEvents={entry.waiting ? "none" : "auto"}
      style={{ flex: 1, opacity: entry.opacity, backgroundColor }}>
      <StatusBar barStyle={barStyle} />
      <View style={{ position: "absolute", left: 0, top, width, height }}>
      <VideoSeeking.Provider value={lockPager}>
        <ViewerPager scrollEnabled={!seeking}
          ref={listRef}
          testID="viewer-pager"
          initialScrollIndex={restoreIndex ?? 0}
          data={slides}
          width={width}
          onLayout={onPagerLayout}
          onContentSizeChange={onPagerContentSizeChange}
          onScrollBeginDrag={event => {
            cancelTap();
            waitFor(null);
            selectedFrame.current = null;
            drag.onScrollBeginDrag?.(event);
          }}
          onScrollEndDrag={drag.onScrollEndDrag}
          onScroll={event => {
            drag.onScroll?.(event);
            onPagerScroll(event);
          }}
          scrollEventThrottle={restoreIndex != null ? 16 : 32}
          overScrollMode="never"
          keyExtractor={(s) => s.key}
          onViewableItemsChanged={onViewableItemsChanged}
          renderItem={renderSlide}
        />
      </VideoSeeking.Provider>
      {controls && strip && stripIndex >= 0 && restoreIndex == null && (!entry.waiting || scrubbing) && <FilmstripPosition cursor={cursor}>{position =>
        <FilmstripPreview waiting={pending === current?.key} slides={slides} activeIndex={stripIndex} previewIndex={position}
          width={width} offset={stripOffset} source={thumbnail} />
      }</FilmstripPosition>}
      {tap && <TapPreview key={tap.key} item={slides[tap.index]} index={tap.index} source={tapSource}
        waiting={pending === tap.key} onSelect={chooseFrame} onDone={cancelTap} />}
      {anchor ? (
        <View key={anchor.key} testID="viewer-anchor" pointerEvents="none"
          style={{ position: "absolute", width, height, backgroundColor, justifyContent: "center" }}>
          <ActivityIndicator color={chromeVisible ? theme.brand : "#fff"} />
          {anchorSource ? (
            <Image source={anchorSource} contentFit="contain" transition={0}
              style={{ position: "absolute", width, height }} cachePolicy={anchorFile ? "memory" : "disk"} />
          ) : null}
        </View>
      ) : null}

      </View>
      {chromeVisible && <FilmstripPosition cursor={cursor}>{position => {
        const i = position ?? tap?.index;
        const preview = i == null || restoreIndex != null ? undefined : slides[i];
        const label = preview ? viewerHeading(preview.fileName, preview.timestamp,
          i18n.language, t("viewer.withoutTimestamp")) : heading;
        return <ViewerTopBar {...label} topInset={insets.top} sideInset={sideInset}
          onClose={() => goBackOr(router, "/(tabs)/photos")}
          right={<Pressable testID="viewer-info" accessibilityLabel={t("viewer.info")} accessibilityRole="button"
            accessibilityState={{ selected: sheetOpen }}
            style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
            onPress={() => setDetent(sheetOpen ? "hidden" : "peek")}>
            <Icon name="info" size={24} color={theme.brand} />
          </Pressable>} />;
      }}</FilmstripPosition>}

      {controls && <ViewerFooter bottomInset={insets.bottom} sideInset={sideInset} scrubbing={scrubbing || !!tap} actions={actions && <>
        {viewerFocused && canSend && current && (
          <SendPhotos iconOnly viewerTint={theme.brand} motion={motion || !!hasCompanion}
            allowRemote={permissions.share} items={[{
              photoId: current.remote_id, imageHash: current.image_hash,
              localUri: current.local_uri, type: current.type,
            }]} />
        )}
        {flags && <ViewerActionBar
          isFavorite={flags.is_favorite === 1}
          hidden={flags.hidden === 1}
          inTrashcan={flags.in_trashcan === 1}
          isPublic={flags.is_public === 1}
          rating={flags.rating}
          isOnline={isOnline}
          bottomInset={0}
          onToggleFavorite={toggleFavorite}
          onToggleHide={toggleHide}
          onToggleTrash={toggleTrash}
          onShare={openShare}
          permissions={permissions}
          onRate={rate}
        />}
      </>}>
        {strip && <ThumbnailStrip slides={slides} activeIndex={tap?.index ?? stripIndex} offset={stripOffset}
          disabled={restoreIndex != null} source={thumbnail} onTap={onTap} onPreview={onPreview} onSelect={chooseFrame} />}
      </ViewerFooter>}

      <PhotoInfoSheet
        origin={current?.local_uri ? current.remote_id ? "shared" : "local" : "remote"}
        detent={detent}
        permissions={permissions}
        ownerId={ownerId}
        onDetentChange={setDetent}
        summary={summary}
        local={local}
        detail={detail.detail}
        detailLoading={detail.isLoading}
        fromCache={detail.fromCache}
        albums={albums}
        serverAddress={base}
        headers={headers}
        isOnline={isOnline}
        mapsDisabled={mapsDisabled}
        onSaveCaption={saveCaption}
        computerTimeLabel={computerTimeLabel}
        timeEditAvailable={isOnline || !!captureTime}
        onEditTimestamp={() => setEditingTimestamp(true)}
        onAddToAlbum={() => setPickingAlbum(true)}
        onRemoveFromAlbum={removeFromAlbum}
        onOpenAlbum={openAlbum}
        onRenamePerson={setRenamingPerson}
        onOpenPerson={openPerson}
        onReviewFaces={() => router.push("/(tabs)/profile/faces")}
        onHighlightFace={setHighlightedFace}
        highlightedFace={highlightedFace}
        onSearch={(term) =>
          router.push(`/(tabs)/search?q=${encodeURIComponent(term)}`)
        }
        onOpenPhoto={openPhoto}
        onOriginalFile={
          summary
            ? () => {
                setDetent("hidden");
                setOriginalFile({
                  photoId: summary.id,
                  imageHash: summary.image_hash,
                });
              }
            : undefined
        }
        tags={
          summary
            ? {
                tags: photoTags.tags,
                loading: photoTags.loading,
                pending: photoTags.pending,
                error: photoTags.error,
                canEdit: permissions.edit && photoTags.canEdit,
                needsReview: photoTags.needsReview,
                onEdit: () => {
                  setDetent("hidden");
                  setTagEditing(true);
                },
                onReview: () => router.push("/(tabs)/profile/sync"),
                onOpenTag: (tagId) =>
                  router.push(`/(tabs)/albums/tags/${tagId}`),
              }
            : undefined
        }
      />

      <ShareSheet
        visible={sharingPhoto !== null && permissions.share}
        imageHashes={sharingPhoto ? [sharingPhoto] : []}
        onClose={() => setSharingPhoto(null)}
      />
      {originalFile ? (
        <OriginalFileSheet
          key={originalFile.photoId}
          {...originalFile}
          onClose={() => setOriginalFile(null)}
        />
      ) : null}
      {tagEditing && permissions.edit && summary ? (
        <TagEditor
          key={summary.id}
          photoId={summary.id}
          imageHash={summary.image_hash}
          reviewId={tagReviewId}
          onClose={() => setTagEditing(false)}
        />
      ) : null}

      {editingTimestamp && permissions.edit && summary ? <CaptureTimeEditor
        key={JSON.stringify([connectionServer, ownerId, summary.id])}
        photoId={summary.id} imageHash={summary.image_hash} reviewId={timeReviewId}
        onClose={() => setEditingTimestamp(false)} /> : null}

      <TextPromptModal
        visible={renamingPerson !== null && permissions.edit}
        title={t("mutations.renamePerson")}
        placeholder={t("mutations.personName")}
        initialValue={renamingPerson?.name ?? ""}
        submitLabel={t("common.save")}
        testID="viewer-rename-person-prompt"
        onSubmit={renamePerson}
        onCancel={() => setRenamingPerson(null)}
      />

      <AlbumPickerSheet
        visible={pickingAlbum && permissions.edit}
        onPick={(album) => {
          setPickingAlbum(false);
          if (hash) {
            const photoId = remotePhotoIdByHash(db, hash);
            if (photoId)
              mutations.addToAlbum(album.id, album.title, [photoId], [hash]);
          }
        }}
        onCreate={(title_) => {
          setPickingAlbum(false);
          if (hash) {
            const photoId = remotePhotoIdByHash(db, hash);
            mutations.createAlbum(title_, photoId ? [photoId] : []);
          }
        }}
        onCancel={() => setPickingAlbum(false)}
      />
    </Animated.View>
  );
}

/** Does this photo's file animate? Its big thumbnail would be a still frame. */
function isAnimated(paths: readonly string[] | undefined): boolean {
  return !!paths?.some((path) => path.toLowerCase().endsWith(".gif"));
}

// Keep neighbouring native image and gesture views intact. Metadata, flags
// and the info sheet can change independently of a stationary neighbour.
const GalleryPage = memo(function GalleryPage({
  item, active, db, base, headers, width, height, controls, toggleChrome, detent, landing, onPresented,
  slideDetail, highlightedFace, deviceId, motion, hasCompanion,
}: {
  item: ViewerSlide; active: boolean; db: ReturnType<typeof useDb>; base: string;
  headers: Record<string, string>; width: number; height: number; controls: boolean;
  toggleChrome: () => void; detent: SheetDetent; landing: boolean; onPresented?: () => void;
  slideDetail?: ReturnType<typeof usePhotoDetail>["detail"]; highlightedFace: number | null;
  deviceId?: string; motion: boolean; hasCompanion: boolean;
}) {
  if (item.type === "video" && item.local_uri) {
    return (
      <VideoSlide
        testID={`viewer-video-${item.key}`}
        uri={item.local_uri}
        headers={{}}
        posterUri={null}
        width={width}
        height={height}
        active={active && detent === "hidden"}
        chrome={controls} onTap={toggleChrome}
      />
    );
  }
  if (item.type === "video" && item.image_hash && !item.local_uri) {
    const cached = item.remote_id ? thumbPath(db, item.remote_id) : null;
    const posterUri = cached?.startsWith("file://") ? cached : squareThumbnailUrl(base, item.image_hash);
    if (active && detent === "hidden")
      return (
        <RemoteVideoSlide
          key={base + item.key}
          base={base}
          hash={item.image_hash}
          uri={videoUrl(base, item.image_hash)}
          posterUri={posterUri}
          headers={headers}
          width={width}
          height={height}
          top={10}
          chrome={controls} onTap={toggleChrome}
        />
      );
    return (
      <VideoSlide
        testID={`viewer-video-${item.image_hash}`}
        uri={videoUrl(base, item.image_hash)}
        posterUri={posterUri}
        headers={headers}
        width={width}
        height={height}
        active={false}
        chrome={controls} onTap={toggleChrome}
      />
    );
  }

  const face =
    highlightedFace != null
      ? slideDetail?.people?.find((p) => p.face_id === highlightedFace)
      : undefined;

  const imageProps = {
    onPresented,
    motion: active && detent === "hidden" && (motion || hasCompanion)
      ? { deviceId: item.local_uri ? deviceId : undefined, hash: item.image_hash, base } : undefined,
    testID: `viewer-image-${item.image_hash ?? item.key}`,
    width,
    height,
    onTap: toggleChrome,
    source: sourceFor(
      item,
      base,
      headers,
      isAnimated(slideDetail?.image_path),
    ),
    overlay:
      face && item.image_hash ? (
        <FaceOverlay
          testID="viewer-face-overlay"
          location={face.location}
          faceSpace={{
            uri: bigThumbnailUrl(base, item.image_hash),
            headers,
          }}
          boxWidth={width}
          boxHeight={height}
        />
      ) : null,
  };
  // Paging changes focus, never the parent or key of a loaded image.
  // Replacing it here drops the native drawable even on a disk cache hit.
  const image =
    item.image_hash && !item.local_uri ? (
      <RemotePhotoSlide
        key={JSON.stringify([base, item.key, item.image_hash])}
        base={base}
        hash={item.image_hash}
        landing={landing}
        cachedUri={item.remote_id ? thumbPath(db, item.remote_id) : null}
        active={active}
        top={10}
        {...imageProps}
      />
    ) : (
      <DevicePhotoSlide key={item.local_uri ?? item.key} active={active} top={10} {...imageProps} />
    );
  // Use the resource's own ID and require detail identity to match this slide.
  // A late detail response must never play the previous photo's companion.
  const clip =
    slideDetail && detent === "hidden" && !slideDetail.video
      ? slideDetail.embedded_media.find(
          (m) =>
            m.type === "video" &&
            /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/.test(m.id) &&
            m.id.length <= 256,
        )
      : undefined;
  return (
    <LivePhotoSlide
      base={base}
      photoHash={item.image_hash}
      uri={clip ? embeddedMediaUrl(base, clip.id) : undefined}
      width={width}
      height={height}
      {...motionPosition(width, height, item.aspectRatio)}
      motion={active && motion}
      visible={controls}
    >
      {image}
    </LivePhotoSlide>
  );
});

/**
 * Local-first image source: the camera-roll file when we have it (instant, no
 * network, and the only option for a photo not yet uploaded), the server's big
 * thumbnail otherwise.
 *
 * `original` switches to the originals endpoint, which is how an animated GIF
 * actually animates — the big thumbnail is one frame. Only ever set for the
 * active slide, because originals are full-size files and a pager window holds
 * hundreds of them.
 */
function sourceFor(
  slide: ViewerSlide,
  base: string,
  headers: Record<string, string>,
  original = false,
) {
  if (slide.local_uri) return { uri: slide.local_uri };
  if (!slide.image_hash) return { uri: "" };
  const wantsOriginal = original;
  const url = wantsOriginal
    ? photoUrl(base, slide.image_hash)
    : bigThumbnailUrl(base, slide.image_hash);
  return { uri: url, headers };
}
