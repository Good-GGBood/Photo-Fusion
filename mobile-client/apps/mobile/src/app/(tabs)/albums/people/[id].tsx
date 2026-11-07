import { useLocalSearchParams } from "expo-router";
import { PeopleScreen } from "@/features/albums/PeopleScreen";
import { PersonPhotosScreen } from "@/features/faces/PersonPhotosScreen";

/**
 * People: `all` shows the mirrored people grid (from SQLite). A specific person
 * id opens the same native person's paged photos and its saved offline snapshot.
 */
export default function PeopleAlbumRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  if (id === "all" || id === undefined) return <PeopleScreen />;
  const person = Number(id);
  if (!Number.isSafeInteger(person) || person <= 0) return <PeopleScreen />;
  return <PersonPhotosScreen id={person} />;
}
