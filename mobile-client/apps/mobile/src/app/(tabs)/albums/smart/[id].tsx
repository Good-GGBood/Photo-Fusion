import { useLocalSearchParams } from "expo-router";
import { SmartAlbumsScreen, SmartPhotosScreen } from "@/features/smart/SmartScreen";

export default function SmartRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const value = Number(id);
  return id !== "all" && Number.isSafeInteger(value) && value > 0
    ? <SmartPhotosScreen key={value} id={value} /> : <SmartAlbumsScreen />;
}
