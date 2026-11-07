import { useEffect, useState } from "react";
import { subscribeAccessToken, tokenStorage } from "@/lib/tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";

/**
 * Read the current access token from secure-store into React state so it can be
 * attached as an Authorization header on image requests (expo-image has no
 * cookie jar). Observe persisted refreshes even while auth status is unchanged.
 */
export function useAccessToken(version?: number): string | null {
  const status = useAuthStore(s => s.status);
  const userId = useAuthStore(s => s.userId);
  const base = useSettingsStore(s => s.serverUrl);
  const identity = JSON.stringify([base, userId, status]);
  const [value, setValue] = useState<{ identity: string; token: string | null } | null>(null);

  useEffect(() => {
    let active = true;
    let revision = 0;
    const read = () => {
      const current = ++revision;
      void Promise.resolve(tokenStorage.getAccessToken()).then(token => {
        const auth = useAuthStore.getState();
        if (active && revision === current && auth.status === status && auth.userId === userId &&
          useSettingsStore.getState().serverUrl === base) setValue({ identity, token });
      }).catch(() => { if (active && revision === current) setValue({ identity, token: null }); });
    };
    const unsubscribe = subscribeAccessToken(read);
    read();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [status, userId, base, identity, version]);

  return value?.identity === identity ? value.token : null;
}
