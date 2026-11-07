import type { FusionAccountPermissions } from "@librephotos/api-client";
import type { AppDatabase } from "@/db/types";
import { getBackupConfig } from "@/db/queries/backup";
import {
  cachedAccountPermissions,
  rememberAccountPermissions,
  NO_ACCOUNT_PERMISSIONS,
} from "@/features/albums/accountPermissions";

export type UploadPauseReason =
  | "upload_permission"
  | "upload_verification"
  | "connection_changed"
  | "backup_disabled";
export class UploadPausedError extends Error {
  constructor(readonly reason: UploadPauseReason) {
    super(reason);
    this.name = "UploadPausedError";
  }
}
type Profile = {
  id: number;
  fusion_permissions?: FusionAccountPermissions;
  fusion_permissions_revision?: string;
};

/** One fresh profile per foreground/headless run. Cached rights alone never
 * authorize a cold background transfer after the desktop revoked an account. */
export function createUploadAccess({
  db,
  scope,
  userId,
  currentScope,
  loadProfile,
}: {
  db: AppDatabase;
  scope: string;
  userId: number;
  currentScope: () => string | null;
  loadProfile: () => Promise<Profile>;
}) {
  let verified = false;
  const session = () => {
    if (currentScope() !== scope)
      throw new UploadPausedError("connection_changed");
  };
  return {
    async refresh() {
      verified = false;
      session();
      try {
        const profile = await loadProfile();
        session();
        if (profile.id !== userId)
          throw new UploadPausedError("connection_changed");
        rememberAccountPermissions(
          db,
          scope,
          profile.fusion_permissions ?? NO_ACCOUNT_PERMISSIONS,
          profile.fusion_permissions_revision,
        );
        verified = true;
        return profile;
      } catch (error) {
        session();
        if (error instanceof UploadPausedError) throw error;
        throw new UploadPausedError("upload_verification");
      }
    },
    check() {
      session();
      if (!getBackupConfig(db).enabled)
        throw new UploadPausedError("backup_disabled");
      if (!cachedAccountPermissions(db, scope).upload)
        throw new UploadPausedError("upload_permission");
      if (!verified) throw new UploadPausedError("upload_verification");
    },
  };
}

/** Cancel only this upload, leaving read-only sync and other connections alone. */
export function observeUploadAccess(
  check: () => void,
  watch: (listener: () => void) => () => void,
  parent?: AbortSignal,
) {
  const controller = new AbortController();
  const changed = () => {
    try {
      check();
    } catch {
      controller.abort();
    }
  };
  const cancel = () => controller.abort();
  const unwatch = watch(changed);
  parent?.addEventListener("abort", cancel, { once: true });
  if (parent?.aborted) cancel();
  changed();
  return {
    signal: controller.signal,
    dispose() {
      unwatch();
      parent?.removeEventListener("abort", cancel);
    },
  };
}
