import { useAuthStore } from "@/stores/auth";
import { SettingsScreen } from "@/features/settings/SettingsScreen";
import { GuestSettings } from "@/features/profile/GuestPages";

export default function SettingsRoute() {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return connected ? <SettingsScreen /> : <GuestSettings />;
}
