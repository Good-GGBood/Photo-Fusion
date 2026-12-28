import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiClientProvider } from "@librephotos/api-client";
import { I18nextProvider } from "react-i18next";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";
import i18n from "@/i18n";
import { apiClient } from "@/lib/apiClient";
import { useSettingsStore } from "@/stores/settings";
import { useAuthStore } from "@/stores/auth";

/**
 * App-wide providers, mounted once at the router root:
 *   - QueryClientProvider: TanStack Query cache (server state)
 *   - ApiClientProvider:   injects the configured api-client into every hook
 *   - I18nextProvider:     i18n scaffold
 * The theme is consumed per-screen via `useTheme()` rather than a provider.
 */
export function makeQueryClient(connection = ""): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5 * 60 * 1000,
        retry: 1,
        meta: { photoFusionConnection: connection },
      },
    },
  });
}

export function AppProviders({ children }: { children: ReactNode }) {
  const server = useSettingsStore(s => s.serverUrl), owner = useAuthStore(s => s.userId), status = useAuthStore(s => s.status);
  const queryClient = useMemo(() => makeQueryClient(JSON.stringify([server, owner, status])), [server, owner, status]);
  useEffect(() => () => { void queryClient.cancelQueries(); queryClient.clear(); }, [queryClient]);
  const [languageReady, setLanguageReady] = useState(false);
  useEffect(() => {
    let mounted = true;
    void useSettingsStore.getState().hydrateLocale().catch(() => undefined).finally(() => { if (mounted) setLanguageReady(true); });
    return () => { mounted = false; };
  }, []);
  if (!languageReady) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator /></View>;
  return (
    <QueryClientProvider key={JSON.stringify([server, owner, status])} client={queryClient}>
      <ApiClientProvider client={apiClient}>
        <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}
