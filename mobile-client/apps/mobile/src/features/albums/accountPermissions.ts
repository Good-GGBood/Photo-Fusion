import { FusionAccountPermissions } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { getMeta, setMeta } from "@/db/queries/app-meta";
import { isRecord, parseJson } from "@/lib/guards";
import { accessChanged } from "@/db/access-events";

const KEY = "fusion_account_permissions";
export const NO_ACCOUNT_PERMISSIONS: FusionAccountPermissions = {
  upload: false,
  edit: false,
  delete: false,
  share: false,
};

export function accountPermissionsSnapshot(db: AppDatabase): string | null {
  return getMeta(db, KEY);
}

export function cachedAccountPermissions(
  db: AppDatabase,
  scope: string,
): FusionAccountPermissions {
  try {
    const raw = getMeta(db, KEY);
    const saved = raw ? parseJson(raw) : null;
    if (!isRecord(saved) || saved.scope !== scope)
      return NO_ACCOUNT_PERMISSIONS;
    const parsed = FusionAccountPermissions.safeParse(saved.permissions);
    return parsed.success ? parsed.data : NO_ACCOUNT_PERMISSIONS;
  } catch {
    return NO_ACCOUNT_PERMISSIONS;
  }
}

export function rememberAccountPermissions(
  db: AppDatabase,
  scope: string,
  permissions: FusionAccountPermissions,
  revision?: string,
): void {
  const snapshot = JSON.stringify({ scope, permissions, revision });
  if (getMeta(db, KEY) !== snapshot) {
    setMeta(db, KEY, snapshot);
    accessChanged(db);
  }
}
