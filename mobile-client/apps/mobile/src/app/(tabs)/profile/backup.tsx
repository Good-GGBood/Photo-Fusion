import { useAuthStore } from "@/stores/auth";
import { BackupScreen } from "@/features/backup/BackupScreen";
import { GuestBackup } from "@/features/profile/GuestPages";

export default function BackupRoute() {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return connected ? <BackupScreen /> : <GuestBackup />;
}
