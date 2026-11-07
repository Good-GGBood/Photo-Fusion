import type { AppDatabase } from "@/db/types";

/** Native sync wiring remains lazy, as in the parent SyncStatusScreen. */
export async function resumeAfterReview(
  db: AppDatabase,
  userId: number | null,
): Promise<void> {
  const { runSync } = await import("@/sync/run");
  await runSync(db, { userId, reason: "manual" });
}
