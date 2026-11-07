import { useCallback } from "react";
import { useDb } from "@/db/provider";
import { cachedAccountPermissions } from "@/features/albums/accountPermissions";
import { useAccountPermissions } from "@/features/albums/useAccountPermissions";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { useToastStore } from "@/stores/toasts";
import i18n from "@/i18n";

/** Review stays readable; every edit rechecks its original computer/account. */
export function usePeopleEditAccess() {
  const db = useDb();
  const user = useAuthStore(s => s.userId);
  const status = useAuthStore(s => s.status);
  const server = useSettingsStore(s => s.serverUrl);
  const permissions = useAccountPermissions();
  const scope = JSON.stringify([server, user]);
  const allowed = status === "authenticated" && permissions.edit;
  const check = useCallback(() => {
    const auth = useAuthStore.getState();
    const current = JSON.stringify([useSettingsStore.getState().serverUrl, auth.userId]);
    if (auth.status === "authenticated" && current === scope && cachedAccountPermissions(db, scope).edit)
      return true;
    useToastStore.getState().push({ level: "error", message: i18n.t("fusion.operationNotAllowed") });
    return false;
  }, [db, scope]);
  // Losing permission unmounts open choices. A later grant starts a fresh review.
  return { allowed, check, identity: JSON.stringify([scope, status, allowed]) };
}

export type PeopleEditAccess = ReturnType<typeof usePeopleEditAccess>;
