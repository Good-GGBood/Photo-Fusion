import { useAuthStore } from "@/stores/auth";
import { ProfileScreen } from "@/features/profile/ProfileScreen";
import { ProfileHome } from "@/features/profile/ProfileHome";

export default function ProfileRoute() {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return connected ? <ProfileScreen /> : <ProfileHome />;
}
