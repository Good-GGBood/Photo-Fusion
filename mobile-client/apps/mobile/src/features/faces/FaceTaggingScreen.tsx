import { useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Image } from "expo-image";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  endpoints,
  faceKeys,
  mediaHeaders,
  UNKNOWN_PERSON_NAME,
  ApiError,
  type ApiClient,
  type FusionPeopleReview,
  type PersonFace,
} from "@librephotos/api-client";
import { useAccessToken } from "@/hooks/use-access-token";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { serverAddress } from "@/lib/apiClient";
import { useToastStore } from "@/stores/toasts";
import { faceImageUrl } from "./faceImage";
import { AssignNameSheet } from "./AssignNameSheet";
import { goBackOr } from "@/lib/navigation";
import { useTheme } from "@/theme";
import { useDb } from "@/db/provider";
import { nextAlbumOperation } from "@/mutations/albums";
import { useAuthStore } from "@/stores/auth";
import { notifyOutboxWrite } from "@/sync/triggers";
import { usePeopleClient } from "./usePeopleClient";
import { usePeopleEditAccess, type PeopleEditAccess } from "./usePeopleEditAccess";

type Tab = "inferred" | "unknown";

/**
 * Face tagging (Profile → Faces, online-only, doc 05). A touch-first review:
 *   - "Suggested": inferred faces with a suggested name — accept (labelFaces to
 *     the suggestion) or reject (label back to unknown) inline.
 *   - "Unknown": unlabeled faces — multi-select and assign a name (autocompletes
 *     the mirrored person list). Analysis runs in the computer gallery.
 */
export function FaceTaggingScreen({ client: suppliedClient }: { client?: ApiClient } = {}) {
  const access = usePeopleEditAccess();
  return <FaceTaggingContent key={access.identity} suppliedClient={suppliedClient} access={access} />;
}

function FaceTaggingContent({ suppliedClient, access }: { suppliedClient?: ApiClient; access: PeopleEditAccess }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const scopedClient = usePeopleClient();
  const client = suppliedClient ?? scopedClient;
  const db = useDb();
  const queryClient = useQueryClient();
  const token = useAccessToken();
  const base = serverAddress();
  const isOnline = useOnlineStatus();
  const headers = useMemo(() => mediaHeaders(token), [token]);
  const pushToast = useToastStore((s) => s.push);

  const [tab, setTab] = useState<Tab>("inferred");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [assigning, setAssigning] = useState(false);
  const [busy, setBusy] = useState(false);

  const query = useInfiniteQuery({
    queryKey: [...faceKeys.personFaces(), "review", client?.resolveBaseUrl(), tab],
    enabled: isOnline && client !== null,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => {
      if (!client) return Promise.reject(new Error(t("fusion.people.connection")));
      return endpoints.fetchFaces(client, { person: 0, inferred: tab === "inferred", page: pageParam });
    },
    getNextPageParam: (last, _pages, page) => last.next ? page + 1 : undefined,
  });
  const faces = query.data?.pages.flatMap(page => page.results) ?? [];

  const refresh = () => void queryClient.invalidateQueries({ queryKey: faceKeys.personFaces() });

  const runLabel = async (faceIds: number[], name: string, personId?: number) => {
    if (!client || !isOnline || busy || !access.check()) return;
    setBusy(true);
    try {
      const shown = faces.filter(face => faceIds.includes(face.id));
      if (shown.length !== faceIds.length) throw new Error(t("fusion.people.changed"));
      const stamps = Object.fromEntries(shown.flatMap(face => typeof face.fusion_revision === "string" ? [[face.id, face.fusion_revision]] : []));
      const review: FusionPeopleReview & { personId?: number } = {};
      if (Object.keys(stamps).length === shown.length) {
        review.fusion_preconditions = { faces: stamps };
        review.fusion_operation_id = db.transaction(tx => nextAlbumOperation(tx));
      }
      if (personId !== undefined) {
        const person = await endpoints.fetchFusionPerson(client, personId);
        if (!access.check()) return;
        if (person.name !== name) throw new Error(t("fusion.people.changed"));
        review.personId = personId;
        review.fusion_preconditions = { ...review.fusion_preconditions, persons: { [personId]: person.fusion_revision } };
      }
      if (!access.check()) return;
      await endpoints.labelFaces(client, faceIds, name, review);
      if (!access.check()) return;
      pushToast({
        level: "info",
        message: name === UNKNOWN_PERSON_NAME ? t("faces.rejected") : t("faces.assigned", { name }),
      });
      setSelected(new Set());
      notifyOutboxWrite({ db, getUserId: () => useAuthStore.getState().userId });
      refresh();
    } catch (error) {
      pushToast({ level: "error", message: error instanceof ApiError ? error.serverMessage ?? t("common.error") : error instanceof Error ? error.message : t("common.error") });
      refresh();
    } finally {
      setBusy(false);
    }
  };

  const toggleSelect = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const switchTab = (next: Tab) => {
    setTab(next);
    setSelected(new Set());
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingTop: 12, gap: 12 }}>
        <Pressable testID="faces-back" onPress={() => goBackOr(router, "/profile")} hitSlop={8}>
          <Text style={{ color: theme.brand, fontSize: 16 }}>‹</Text>
        </Pressable>
        <Text style={{ fontSize: 22, fontWeight: "700", color: theme.text, flex: 1 }}>{t("faces.title")}</Text>

      </View>

      <Text testID="faces-desktop-analysis" style={{ color: theme.muted, paddingHorizontal: 16, paddingTop: 12 }}>{t("fusion.people.desktopAnalysis")}</Text>
      {!access.allowed ? <Text testID="faces-readonly" style={{ color: theme.muted, paddingHorizontal: 16, paddingTop: 12 }}>{t("fusion.people.readOnly")}</Text> : null}
      <View style={{ flexDirection: "row", backgroundColor: theme.card, borderRadius: 10, padding: 4, margin: 16 }}>
        {(["inferred", "unknown"] as const).map((key) => (
          <Pressable
            key={key}
            testID={`faces-tab-${key}`}
            onPress={() => switchTab(key)}
            style={{ flex: 1, paddingVertical: 8, borderRadius: 8, backgroundColor: tab === key ? theme.background : "transparent", alignItems: "center" }}
          >
            <Text style={{ color: tab === key ? theme.text : theme.muted, fontWeight: "600" }}>
              {key === "inferred" ? t("faces.inferred") : t("faces.unknown")}
            </Text>
          </Pressable>
        ))}
      </View>

      {!isOnline ? (
        <View testID="faces-offline" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32 }}>
          <Text style={{ color: theme.muted }}>{t("faces.online")}</Text>
        </View>
      ) : query.isLoading ? (
        <View testID="faces-loading" style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={theme.brand} />
        </View>
      ) : (
        <FlatList
          testID="faces-grid"
          data={faces}
          numColumns={3}
          keyExtractor={(f) => String(f.id)}
          contentContainerStyle={{ padding: 8 }}
          onEndReached={() => { if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); }}
          ListHeaderComponent={query.isError ? <Text testID="faces-error" accessibilityRole="alert" style={{ padding: 16, color: theme.text }}>{t("fusion.people.failed")}</Text> : null}
          ListFooterComponent={query.hasNextPage ? <Pressable testID="faces-more" disabled={query.isFetchingNextPage} onPress={() => void query.fetchNextPage()} style={{ padding: 16 }}><Text style={{ color: theme.brand }}>{t("fusion.smart.more")}</Text></Pressable> : null}
          ListEmptyComponent={
            <View testID="faces-empty" style={{ padding: 32, alignItems: "center" }}>
              <Text style={{ color: theme.muted }}>
                {query.isError ? t("fusion.people.failed") : tab === "inferred" ? t("faces.noInferred") : t("faces.noUnknown")}
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <FaceCard
              face={item}
              tab={tab}
              base={base}
              headers={headers}
              theme={theme}
              busy={busy}
              editable={access.allowed}
              selected={selected.has(item.id)}
              onToggle={() => { if (access.check()) toggleSelect(item.id); }}
              onAccept={() => item.person_name && void runLabel([item.id], item.person_name, item.person ?? undefined)}
              onReject={() => void runLabel([item.id], UNKNOWN_PERSON_NAME)}
            />
          )}
        />
      )}

      {access.allowed && tab === "unknown" && selected.size > 0 ? (
        <View
          testID="faces-action-bar"
          style={{ position: "absolute", left: 0, right: 0, bottom: 0, backgroundColor: theme.card, borderTopColor: theme.border, borderTopWidth: 1, padding: 16, paddingBottom: 28, flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
        >
          <Text style={{ color: theme.text, fontWeight: "700" }}>{t("faces.selectCount", { count: selected.size })}</Text>
          <Pressable
            testID="faces-assign"
            onPress={() => { if (access.check()) setAssigning(true); }}
            disabled={busy}
            style={{ backgroundColor: theme.brand, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 }}
          >
            <Text style={{ color: theme.onBrand, fontWeight: "700" }}>{t("faces.assignName")}</Text>
          </Pressable>
        </View>
      ) : null}

      <AssignNameSheet
        visible={access.allowed && assigning}
        onAssign={(name, personId) => {
          setAssigning(false);
          void runLabel([...selected], name, personId);
        }}
        onCancel={() => setAssigning(false)}
      />
    </SafeAreaView>
  );
}

function FaceCard({
  face,
  tab,
  base,
  headers,
  theme,
  busy,
  editable,
  selected,
  onToggle,
  onAccept,
  onReject,
}: {
  face: PersonFace;
  tab: Tab;
  base: string;
  headers: Record<string, string>;
  theme: ReturnType<typeof useTheme>;
  busy: boolean;
  editable: boolean;
  selected: boolean;
  onToggle: () => void;
  onAccept: () => void;
  onReject: () => void;
}) {
  const { t } = useTranslation();
  const uri = faceImageUrl(base, face);
  const isInferred = tab === "inferred";

  return (
    <View style={{ flex: 1 / 3, padding: 4 }}>
      <Pressable testID={`face-${face.id}`} disabled={!editable} onPress={isInferred || !editable ? undefined : onToggle}>
        <Image
          style={{ width: "100%", aspectRatio: 1, borderRadius: 8, backgroundColor: theme.card, borderWidth: selected ? 3 : 0, borderColor: theme.brand }}
          source={uri ? { uri, headers } : undefined}
          contentFit="cover"
          cachePolicy="disk"
        />
      </Pressable>
      {isInferred ? (
        <>
          <Text numberOfLines={1} style={{ color: theme.text, fontSize: 11, marginTop: 2 }}>
            {face.person_name ?? "—"}
          </Text>
          {face.person_label_probability == null ? <Text testID={`face-unconfirmed-${face.id}`} style={{ color: theme.muted, fontSize: 11 }}>{t("fusion.people.unconfirmed")}</Text> : null}
          {editable ? <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
            <Pressable testID={`face-reject-${face.id}`} onPress={onReject} disabled={busy} hitSlop={6}>
              <Text style={{ color: "#dc2626", fontWeight: "700" }}>✗</Text>
            </Pressable>
            <Pressable testID={`face-accept-${face.id}`} onPress={onAccept} disabled={busy} hitSlop={6}>
              <Text style={{ color: "#16a34a", fontWeight: "700" }}>✓</Text>
            </Pressable>
          </View> : null}
        </>
      ) : null}
    </View>
  );
}
