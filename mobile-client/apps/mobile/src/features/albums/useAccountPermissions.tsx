import { useEffect } from "react";
import { AppState } from "react-native";
import {
  useUserSelfDetailsQuery,
  type FusionAccountPermissions,
} from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import {
  accountPermissionsSnapshot,
  cachedAccountPermissions,
  rememberAccountPermissions,
  NO_ACCOUNT_PERMISSIONS,
} from "./accountPermissions";

export function useAccountPermissions(): FusionAccountPermissions {
  const user = useAuthStore((s) => s.userId),
    server = useSettingsStore((s) => s.serverUrl);
  const scope = JSON.stringify([server, user]);
  return useReactiveQuery(
    (db) => cachedAccountPermissions(db, scope),
    [scope],
    ["app_meta"],
  );
}

/** One account-scoped observer at the app root; no credentials are cached. */
export function AccountPermissionsSync() {
  const db = useDb(),
    userId = useAuthStore((s) => s.userId),
    server = useSettingsStore((s) => s.serverUrl);
  const { data, refetch } = useUserSelfDetailsQuery(userId ?? undefined);
  const scope = JSON.stringify([server, userId]);
  const cached = useReactiveQuery(accountPermissionsSnapshot, [], ["app_meta"]);
  useEffect(() => {
    if (!data || data.id !== userId) return;
    rememberAccountPermissions(
      db,
      scope,
      data.fusion_permissions ?? NO_ACCOUNT_PERMISSIONS,
      data.fusion_permissions_revision,
    );
  }, [db, data, userId, scope, cached]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refetch();
    });
    return () => subscription.remove();
  }, [refetch]);
  return null;
}
