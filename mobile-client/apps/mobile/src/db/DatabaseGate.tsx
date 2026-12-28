/**
 * Opens the SQLite database, applies migrations (with the wipe-and-reseed
 * fallback), and only then renders the app behind a DbProvider. Mounted inside
 * the authenticated area so the mirror is always migrated before any live query
 * runs. The expo-sqlite change listener is bridged to the provider's reactive
 * `subscribe` contract here.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { addDatabaseChangeListener, type SQLiteDatabase } from "expo-sqlite";
import { isScrolling } from "@/sync/activity";
import { useTheme } from "@/theme";
import { openConnectionDb } from "./open-connection";
import { connectionKey } from "./connection-scope";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { DbProvider, type DbChangeSubscribe } from "./provider";
import type { AppDatabase } from "./types";

/**
 * Bridge expo-sqlite's change events to the provider's `subscribe` contract.
 *
 * This is `sqlite3_update_hook` underneath, so it fires once per changed ROW.
 * The table name is forwarded so the hub can skip queries that do not read it;
 * the coalescing itself happens in db/live-query, not here.
 */
function makeSubscribe(_sqlite: SQLiteDatabase): DbChangeSubscribe {
  return (listener) => {
    const sub = addDatabaseChangeListener((event) => listener(event.tableName));
    return () => sub.remove();
  };
}

export function DatabaseGate({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const owner = useAuthStore(s => s.userId), server = useSettingsStore(s => s.serverUrl);
  const key = connectionKey(server, owner);
  const [handle, setHandle] = useState<{ key: string; db: AppDatabase; subscribe: DbChangeSubscribe } | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const { db, sqlite } = await openConnectionDb(key);
      if (!active) return;
      setHandle({ key, db, subscribe: makeSubscribe(sqlite) });
    })().catch(() => {
      if (active) setErrorKey(key);
    });
    return () => {
      active = false;
    };
  }, [key, attempt]);

  if (!handle || handle.key !== key) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: theme.background }}>
        {errorKey === key ? (
          <>
            <Text accessibilityRole="alert" style={{ color: theme.text }}>
              {i18n.language?.startsWith("zh") ? "暂时无法打开本地图库" : "Unable to open the local library"}
            </Text>
            <Pressable testID="database-retry" accessibilityRole="button" style={{ padding: 16 }}
              onPress={() => { setErrorKey(null); setAttempt(value => value + 1); }}>
              <Text style={{ color: theme.brand }}>{t("common.retry")}</Text>
            </Pressable>
          </>
        ) : <ActivityIndicator color={theme.brand} />}
      </View>
    );
  }

  return (
    // `defer` holds live-query re-runs back while the user is *scrolling*: a
    // background write must not reflow the list under their finger. Deliberately
    // scroll rather than any touch — a tap that favourites a photo is itself a
    // write, and deferring that flush would leave the user's own action
    // un-reflected. The hub caps the wait, so progress still shows either way.
    <DbProvider db={handle.db} subscribe={handle.subscribe} defer={isScrolling}>
      {children}
    </DbProvider>
  );
}
