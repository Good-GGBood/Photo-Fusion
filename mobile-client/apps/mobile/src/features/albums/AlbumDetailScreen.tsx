import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { sql } from "drizzle-orm";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { browseKey, browseRows } from "@/features/layout/browse";
import { useBrowse } from "@/features/layout/useBrowse";
import { LayoutPicker } from "@/features/layout/LayoutPicker";
import { MirrorGrid, type GridItem } from "@/components/MirrorGrid";
import { TextPromptModal } from "@/components/TextPromptModal";
import { useReactiveQuery } from "@/db/provider";
import type { AppDatabase } from "@/db/types";
import type { PhotoTileRow } from "@/db/queries/filters";
import { tileRowToItem } from "@/features/photos/FilterScreen";
import { useGridSelection } from "@/features/selection/useGridSelection";
import { useMutations } from "@/mutations/useMutations";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import { photoRoute } from "@/features/viewer/route";
import { goBackOr } from "@/lib/navigation";
import { ShareSheet } from "@/features/sharing/ShareSheet";
import { useAccountPermissions } from "./useAccountPermissions";
import { useAuthStore } from "@/stores/auth";
import { useToastStore } from "@/stores/toasts";

/** One album's photos (user or auto), rendered from mirrored membership. */
export function AlbumDetailScreen({
  title,
  query,
  album,
}: {
  title: string;
  query: (db: AppDatabase) => PhotoTileRow[];
  /** When present + kind==='user', unlocks rename + remove-from-album. */
  album?: { id: number; kind: "user" | "auto" };
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();
  const mutations = useMutations();
  const permissions = useAccountPermissions(),
    ownerId = useAuthStore((s) => s.userId),
    toast = useToastStore((s) => s.push);
  // Only a user album can be renamed and have photos removed.
  const userAlbumId = album?.kind === "user" ? album.id : undefined;
  const editable = useReactiveQuery(
    (db) => {
      if (userAlbumId === undefined) return false;
      const row = db.get(
        sql`SELECT locked,owner_id FROM user_album WHERE id=${userAlbumId}`,
      ) as { locked: number; owner_id: number | null } | undefined;
      return row?.locked === 0 && row.owner_id === ownerId;
    },
    [userAlbumId, ownerId],
  );
  const canEdit = editable && permissions.edit,
    canShare = userAlbumId !== undefined && permissions.share;

  const { browse, change } = useBrowse();
  const [original, setOriginal] = useState(true);
  const items = useReactiveQuery(
    (db) => browseRows(query(db), browse, original).map(tileRowToItem),
    [album?.id, album?.kind, browse, original],
  );
  // Live album title (so a rename reflects immediately).
  const liveTitle = useReactiveQuery(
    (db) =>
      album?.id !== undefined
        ? ((
            db.get(
              album.kind === "user"
                ? sql`SELECT title FROM user_album WHERE id = ${album.id}`
                : sql`SELECT title FROM auto_album WHERE id = ${album.id}`,
            ) as { title: string } | undefined
          )?.title ?? title)
        : title,
    [album?.id, album?.kind, title],
  );

  const selection = useGridSelection(
    {},
    userAlbumId !== undefined && canEdit
      ? { albumId: userAlbumId, title: liveTitle }
      : undefined,
  );
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);

  const openPhoto = useCallback(
    (item: GridItem) => {
      if (selection.active) {
        selection.toggle(item);
        return;
      }
      // Never a dead tap: a camera-roll asset has no image hash until it is
      // hashed, and the old `if (item.imageHash)` guard silently swallowed the
      // press so the viewer looked unimplemented. The viewer resolves a remote
      // id, an image hash, or a local asset id — and the tile it already has
      // rides along so the viewer can paint before it queries anything.
      router.push(photoRoute(item, items));
    },
    [router, selection, items],
  );

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: theme.background }}
      edges={["top"]}
    >
      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 12,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <Pressable
          testID="album-back"
          accessibilityRole="button"
          onPress={() =>
            goBackOr(
              router,
              album?.kind === "auto"
                ? "/albums/events/all"
                : "/albums/user/all",
            )
          }
          style={{ marginRight: 12 }}
        >
          <Text style={{ color: theme.brand }}>{t("placesMap.back")}</Text>
        </Pressable>
        <Text
          testID="album-detail-title"
          numberOfLines={1}
          style={{
            fontSize: 22,
            fontWeight: "700",
            color: theme.text,
            flex: 1,
          }}
        >
          {liveTitle}
        </Text>
        <LayoutPicker compact browse={browse} original={original} onChange={(next, keepOrder) => {
          if (next.filter !== browse.filter) selection.clear();
          setOriginal(!!keepOrder);
          change(next);
        }} />
        {canShare ? (
          <Pressable
            testID="album-share-button"
            onPress={() => setSharing(true)}
            style={{ marginRight: 16 }}
          >
            <Text style={{ color: theme.brand }}>
              {t("fusion.sharing.albumShare")}
            </Text>
          </Pressable>
        ) : null}
        {userAlbumId !== undefined && canEdit ? (
          <Pressable
            testID="album-rename-button"
            onPress={() => setRenaming(true)}
            hitSlop={8}
          >
            <Text style={{ color: theme.brand, fontWeight: "600" }}>
              {t("mutations.rename")}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {userAlbumId !== undefined && !canEdit ? (
        <Text
          testID="album-read-only"
          style={{
            color: theme.muted,
            paddingHorizontal: 16,
            paddingBottom: 8,
          }}
        >
          {t("fusion.albumReadOnly")}
        </Text>
      ) : null}
      <View style={{ flex: 1 }}>
        <MirrorGrid key={browseKey(browse) + String(original)}
          items={items}
          serverAddress={base}
          accessToken={token}
          onPressItem={openPhoto}
          onLongPressItem={selection.enter}
          selectionActive={selection.active}
          isSelected={selection.isSelected}
          ListEmptyComponent={
            <View
              testID="album-empty"
              style={{ padding: 32, alignItems: "center" }}
            >
              <Text style={{ color: theme.muted }}>
                {t(browse.filter === "all" ? "albumDetail.empty" : "fusion.browse.empty")}
              </Text>
            </View>
          }
        />
      </View>
      {selection.overlay}
      {canShare ? (
        <ShareSheet
          visible={sharing}
          albumId={userAlbumId}
          onClose={() => setSharing(false)}
        />
      ) : null}
      {userAlbumId !== undefined && canEdit ? (
        <TextPromptModal
          visible={renaming}
          title={t("mutations.renameAlbum")}
          initialValue={liveTitle}
          submitLabel={t("mutations.rename")}
          testID="album-rename-prompt"
          onSubmit={(value) => {
            setRenaming(false);
            if (value && value !== liveTitle) {
              try {
                mutations.renameAlbum(userAlbumId, value);
              } catch {
                toast({ level: "error", message: t("fusion.albumReadOnly") });
              }
            }
          }}
          onCancel={() => setRenaming(false)}
        />
      ) : null}
    </SafeAreaView>
  );
}
