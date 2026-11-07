import type { FusionAccountPermissions } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { rememberAccountPermissions } from "@/features/albums/accountPermissions";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";

/** Explicit authorized-account fixture; production never imports this module. */
export const TEST_PERMISSIONS: FusionAccountPermissions = {
  upload: true,
  edit: true,
  delete: true,
  share: true,
};
export function grantTestAccount(
  db: AppDatabase,
  permissions: FusionAccountPermissions = TEST_PERMISSIONS,
) {
  useAuthStore.setState({ status: "authenticated", userId: 1 });
  useSettingsStore.setState({ serverUrl: "https://test.local" });
  rememberAccountPermissions(
    db,
    JSON.stringify(["https://test.local", 1]),
    permissions,
    "fixture",
  );
}
