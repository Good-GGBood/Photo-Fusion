import { useMemo } from "react";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";

/** Keep review requests on the account and computer on which they were opened. */
export function usePeopleClient() {
  const owner = useAuthStore(state => state.userId), server = useSettingsStore(state => state.serverUrl);
  const scope = useMemo(() => owner && server ? currentFileScope() : null, [owner, server]);
  return useMemo(() => scope ? fusionFileClient(scope) : null, [scope]);
}
