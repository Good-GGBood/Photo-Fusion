import { useLocalSearchParams } from "expo-router";
import { OnlineAlbumDetailScreen } from "@/features/albums/OnlineAlbumDetailScreen";
import {PlaceMapScreen} from '@/features/places/PlaceMapScreen';

/** The place overview stays a map; numeric ids open the corresponding grid. */
export default function PlacesAlbumRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (id === "all" || id === undefined) {
    return <PlaceMapScreen/>;
  }
  return <OnlineAlbumDetailScreen kind="place" id={id} />;
}
