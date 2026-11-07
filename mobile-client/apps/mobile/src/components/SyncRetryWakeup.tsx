import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { useDb, useReactiveQuery } from "@/db/provider";
import { useAuthStore } from "@/stores/auth";
import { useSyncStore } from "@/stores/sync";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { nextOutboxAttemptAt } from "@/mutations/outbox";
import { nextJobDueAt } from "@/sync/jobs/queue";
import { runSync } from "@/sync/run";

/** Foreground timer for durable retry deadlines; the OS owns background scheduling. */
export function SyncRetryWakeup() {
  const db = useDb(),
    userId = useAuthStore((s) => s.userId),
    running = useSyncStore((s) => s.running),
    online = useOnlineStatus();
  const [active, setActive] = useState(
    AppState.currentState !== "background" &&
      AppState.currentState !== "inactive",
  );
  const due = useReactiveQuery(
    (d) => {
      const values = [nextOutboxAttemptAt(d), nextJobDueAt(d)].filter(
        (v): v is number => v !== null,
      );
      return values.length ? Math.min(...values) : null;
    },
    [],
    ["outbox", "job_queue"],
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) =>
      setActive(state === "active"),
    );
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (userId === null || !online || !active || running || due === null)
      return;
    const timer = setTimeout(
      () => {
        void runSync(db, { userId, reason: "foreground", resumePending: true });
      },
      Math.max(1000, due - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [db, userId, online, active, running, due]);
  return null;
}
