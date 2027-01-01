import "@/global.css";
import "@/i18n";
import { useEffect, useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StatusBar } from "expo-status-bar";
import { Stack } from "expo-router";
import { AppProviders } from "@/providers/AppProviders";
import { DatabaseGate } from "@/db/DatabaseGate";
import { SeedOnLogin } from "@/sync/SeedOnLogin";
import { AppChrome } from "@/components/AppChrome";
import { NotificationRouter } from "@/features/memories/NotificationRouter";
import { TagCacheInvalidation } from "@/features/tags/TagCacheInvalidation";
import { CaptureTimeCacheInvalidation } from "@/features/viewer/CaptureTimeCacheInvalidation";
import { AccountPermissionsSync } from "@/features/albums/useAccountPermissions";
import { noteInteraction } from "@/sync/activity";
import { useAuthStore } from "@/stores/auth";
import { useTheme } from "@/theme";
import { useSettingsStore } from "@/stores/settings";

/**
 * Capture-phase touch sniffer. Returning false declines the responder, so the
 * touch reaches whatever it was aimed at untouched — this only observes. It
 * covers taps, tab switches and press-and-holds; the lists report their own
 * scrolls, which native ScrollViews do not surface here.
 */
function sniffTouch(): boolean {
  noteInteraction();
  return false;
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView
      style={{ flex: 1 }}
      onStartShouldSetResponderCapture={sniffTouch}
      onMoveShouldSetResponderCapture={sniffTouch}
    >
      <AppProviders>
        <RootNavigator />
      </AppProviders>
    </GestureHandlerRootView>
  );
}

/**
 * Guest and connected sessions share the same tabs. Remote-only routes require a session.
 */
function RootNavigator() {
  const [bannerHeight, setBannerHeight] = useState(0);
  const status = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => s.userId);
  const bootstrap = useAuthStore((s) => s.bootstrap);
  const hydrateTheme = useSettingsStore(s => s.hydrateTheme);
  const theme = useTheme();

  useEffect(() => {
    void hydrateTheme();
    // Provider identity changes on logout too. Do not reload the previous
    // session while its tokens are being removed.
    if (status === "unknown") {
      void bootstrap().catch(() => {
        const auth = useAuthStore.getState();
        if (auth.status === "unknown") auth.onLoggedOut();
      });
    }
  }, [bootstrap, hydrateTheme, status]);

  if (status === "unknown") {
    return (
      <View
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: theme.background,
        }}
      >
        <ActivityIndicator color={theme.brand} />
      </View>
    );
  }

  const isAuthed = status === "authenticated" && userId !== null;

  // The mirror is opened + migrated once and provided to every route (so the
  // viewer modal, a sibling of the tabs, shares one DB). Live queries read from
  // it; the seeder runs after login.
  const screens = (
    <>
      <StatusBar style={theme.scheme === "dark" ? "light" : "dark"} />
      {isAuthed ? <SeedOnLogin /> : null}
      {isAuthed ? <AccountPermissionsSync /> : null}
      {isAuthed ? <TagCacheInvalidation /> : null}
      {isAuthed ? <CaptureTimeCacheInvalidation /> : null}
      <View style={{ flex: 1, paddingTop: isAuthed ? bannerHeight : 0, backgroundColor: theme.background }}>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="local" />
          <Stack.Screen name="welcome" />
          <Stack.Screen name="licenses" />
          <Stack.Screen name="fusion-transfer" />
          <Stack.Screen name="(tabs)" />
          <Stack.Protected guard={isAuthed}>
            <Stack.Screen name="photo/[id]" options={Platform.OS === "android"
              ? { presentation: "transparentModal", animation: "none", contentStyle: { backgroundColor: "transparent" } }
              : { presentation: "modal" }} />
            <Stack.Screen name="sharing" />
            <Stack.Screen name="memories" />
            <Stack.Screen name="share" options={{ presentation: "modal" }} />
          </Stack.Protected>
          <Stack.Protected guard={!isAuthed}>
            <Stack.Screen name="(auth)/login" />
          </Stack.Protected>
        </Stack>
      </View>
      {isAuthed ? <AppChrome onBannerHeight={setBannerHeight} /> : null}
      {isAuthed ? <NotificationRouter /> : null}
    </>
  );
  // The system gallery, pairing and first-use help work before a server account/mirror exists.
  return isAuthed ? <DatabaseGate>{screens}</DatabaseGate> : screens;
}
