import { useMemo } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter, type Href } from "expo-router";
import { Image } from "expo-image";
import { mediaHeaders, squareThumbnailUrl } from "@librephotos/api-client";
import { Icon } from "@/components/Icon";
import { useAccessToken } from "@/hooks/use-access-token";
import { serverAddress } from "@/lib/apiClient";
import { useTheme } from "@/theme";
import type { OfflineSearchResult, SearchAlbumHit, SearchPersonHit } from "@/db/queries/search";
import { SectionLabel } from "./SearchPresentation";

const ALBUM_HREF: Record<SearchAlbumHit["kind"], (id: number) => Href> = {
  user: id => `/albums/user/${id}`,
  auto: id => `/albums/events/${id}`,
  thing: id => `/albums/things/${id}`,
  place: id => `/albums/places/${id}`,
  tag: id => `/albums/tags/${id}`,
};

/** Split the flat offline album hits into the frontend's result groups. */
function groupAlbumHits(albums: SearchAlbumHit[]) {
  return {
    albums: albums.filter(a => a.kind === "user" || a.kind === "auto"),
    places: albums.filter(a => a.kind === "place"),
    things: albums.filter(a => a.kind === "thing"),
    tags: albums.filter(a => a.kind === "tag"),
  };
}

/**
 * The mirror-backed result groups (people / albums / places / things / tags).
 * Always rendered from SQLite, online or off, so they answer with no latency.
 * `capHeight` bounds them to a slice of the viewport when a photo grid sits
 * below, so the grid never gets squeezed off screen.
 */
export function MirrorMatches({ offline, capHeight = true }: { offline: OfflineSearchResult; capHeight?: boolean }) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const groups = useMemo(() => groupAlbumHits(offline.albums), [offline.albums]);
  const hasAny =
    offline.people.length + groups.albums.length + groups.places.length + groups.things.length + groups.tags.length > 0;
  if (!hasAny) return null;

  const body = (
    <>
      {offline.people.length > 0 ? <PeopleStrip people={offline.people} /> : null}
      <AlbumStrip sectionKey="albums" title={t("search.sectionAlbums")} hits={groups.albums} />
      <AlbumStrip sectionKey="places" title={t("search.sectionPlaces")} hits={groups.places} />
      <AlbumStrip sectionKey="things" title={t("search.sectionThings")} hits={groups.things} />
      <AlbumStrip sectionKey="tags" title={t("search.sectionTags")} hits={groups.tags} />
    </>
  );

  if (!capHeight) return <View testID="search-groups">{body}</View>;
  return (
    <ScrollView testID="search-groups" style={{ maxHeight: Math.round(height * 0.38) }}>
      {body}
    </ScrollView>
  );
}

function PeopleStrip({ people }: { people: SearchPersonHit[] }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const router = useRouter();
  const token = useAccessToken();
  const base = serverAddress();
  const headers = useMemo(() => mediaHeaders(token), [token]);

  return (
    <View>
      <SectionLabel title={t("search.sectionPeople")} count={people.length} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 12 }}
      >
        {people.map(p => (
          <Pressable
            key={p.id}
            testID={`search-person-${p.id}`}
            accessibilityRole="button"
            accessibilityLabel={p.name ?? t("faces.unknown")}
            onPress={() => router.push(`/albums/people/${p.id}`)}
            style={{ alignItems: "center", width: 72 }}
          >
            {p.cover_photo_hash ? (
              <Image
                style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: theme.card }}
                source={{ uri: squareThumbnailUrl(base, p.cover_photo_hash), headers }}
                contentFit="cover"
                cachePolicy="disk"
              />
            ) : (
              <View
                style={{
                  width: 64,
                  height: 64,
                  borderRadius: 32,
                  backgroundColor: theme.card,
                  borderWidth: 1,
                  borderColor: theme.border,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon name="people" size={24} color={theme.muted} />
              </View>
            )}
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: 12, marginTop: 4 }}>
              {p.name ?? t("faces.unknown")}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

function AlbumStrip({
  sectionKey,
  title,
  hits,
}: {
  sectionKey: string;
  title: string;
  hits: SearchAlbumHit[];
}) {
  const theme = useTheme();
  const router = useRouter();
  if (hits.length === 0) return null;

  return (
    <View testID={`search-group-${sectionKey}`}>
      <SectionLabel title={title} count={hits.length} />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
      >
        {hits.map(a => (
          <Pressable
            key={`${a.kind}-${a.id}`}
            testID={`search-album-${a.kind}-${a.id}`}
            accessibilityRole="button"
            accessibilityLabel={a.title}
            onPress={() => router.push(ALBUM_HREF[a.kind](a.id))}
            style={{
              minHeight: 44,
              justifyContent: "center",
              paddingHorizontal: 14,
              borderRadius: 22,
              backgroundColor: theme.card,
              borderWidth: 1,
              borderColor: theme.border,
            }}
          >
            <Text numberOfLines={1} style={{ color: theme.text, fontSize: 14, maxWidth: 200 }}>
              {a.title}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

