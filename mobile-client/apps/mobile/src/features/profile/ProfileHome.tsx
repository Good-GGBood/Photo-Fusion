import { useState, type ComponentProps, type ReactNode } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import { Ionicons } from "@expo/vector-icons";
import { SvgXml } from "react-native-svg";
import { useTranslation } from "react-i18next";
import { ProfileSyncNotice } from "@/components/GallerySyncBanner";
import type { LibraryStats } from "@/db/queries/counts";
import { useSettingsStore } from "@/stores/settings";
import { AVAILABLE_LOCALES } from "@/i18n";
import { openPhoneVault, phoneTools, useModelImport } from "@/features/local/PhoneSearch";
import { useTheme } from "@/theme";
import { studioFor } from "@/theme/palettes";
import { StudioArt } from "@/theme/StudioArt";
import { StatsCard } from "./StatsCard";

type IconName = ComponentProps<typeof Ionicons>["name"];
type Account = {
  name: string; stats: LibraryStats; enabled: boolean; failed: number; pending: number; logout: () => void;
};

// A small landscape fades into the account heading. It never reads the photo library.
const scene = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 204 112">' +
  '<defs><linearGradient id="ridge" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#80aedc" stop-opacity="0"/><stop offset="1" stop-color="#548fce"/></linearGradient></defs>' +
  '<circle cx="137" cy="35" r="21" fill="#ffc878"/><circle cx="137" cy="35" r="16" fill="#ffda92"/>' +
  '<path d="M10 80L72 48Q77 46 80 48L95 55L117 45L150 61L189 33L204 42V92H10Z" fill="url(#ridge)" opacity=".5"/>' +
  '<path d="M30 85L72 57L93 64L108 61L135 75L172 60L204 47V100H30Z" fill="url(#ridge)" opacity=".9"/>' +
  '<path fill="url(#ridge)" opacity=".55" d="M0 80H204V112H0Z"/>' +
  '<path d="M74 83H174M96 89h41m-25 6h31m-8 5h24" fill="none" stroke="#fff" stroke-width="2" opacity=".55" stroke-linecap="round"/>' +
  '<path d="M109 112Q130 99 157 97Q170 84 204 82V112Z" fill="#3c7bb3" opacity=".68"/>' +
  '<path d="M171 96l7-14h-4l7-16 7 16h-4l7 14zm14-4 6-14h-4l8-21 8 21h-4l5 14Z" fill="#2b669d"/>' +
  '<path d="M75 28q5 0 8 4q3-4 8-5m2-10q4 0 6 3q2-3 6-4" stroke="#4b82b0" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>';

function Heading({ account }: { account?: Account }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const studio = studioFor(theme);
  return (
    <View style={{ borderRadius: 22, backgroundColor: theme.card, overflow: "hidden" }}>
      <View style={[styles.hero, { backgroundColor: studio ? theme.card : theme.scheme === "dark" ? "#17293d" : "#e8f3ff" }]}>
        <View pointerEvents="none" accessible={false} style={styles.art} importantForAccessibility="no-hide-descendants">
          {studio ? <StudioArt studio={studio} width={206} /> : <SvgXml xml={scene} width={198} height={110} />}
        </View>
        <View style={styles.identity}>
          <View style={styles.eyebrow}>
            <Ionicons name={account ? "desktop-outline" : "phone-portrait-outline"} size={14} color={theme.brand} />
            <Text style={{ color: theme.brand, fontWeight: "600", fontSize: 12 }}>{t(account ? "fusion.hub.computer" : "fusion.hub.phone")}</Text>
          </View>
          <Text testID="profile-username" numberOfLines={1} style={{ color: theme.text, fontSize: 21, fontWeight: "700" }}>
            {account?.name ?? "Photo Fusion"}
          </Text>
          <Text testID="profile-storage" style={{ color: theme.muted, fontSize: 13 }}>
            {account ? t("profile.storage", { photos: account.stats.photos, videos: account.stats.videos }) : t("fusion.hub.localOnly")}
          </Text>
        </View>
      </View>
      {account && <StatsCard stats={account.stats} />}
    </View>
  );
}

type Action = { id: string; icon: IconName; label: string; onPress: () => void };

function Shortcut({ id, icon, label, onPress, color, badge, hint }: Action & { color: string; badge?: number; hint?: string }) {
  const theme = useTheme();
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityLabel={[label, hint, badge || null].filter(Boolean).join(", ")}
      onPress={onPress} android_ripple={{ color: theme.border }} style={styles.shortcut}>
      <View style={[styles.tile, { backgroundColor: color + (theme.scheme === "dark" ? "26" : "16") }]}>
        <Ionicons name={icon} size={24} color={color} />
        {!!badge && <View style={[styles.badge, { backgroundColor: theme.brand }]}>
          <Text style={{ color: theme.onBrand, fontSize: 11, fontWeight: "700" }}>{badge > 99 ? "99+" : badge}</Text>
        </View>}
      </View>
      <Text style={[styles.caption, { color: theme.text }]}>{label}</Text>
    </Pressable>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={[styles.section, { color: theme.muted }]}>{title}</Text>
      <View style={{ borderRadius: 18, overflow: "hidden", backgroundColor: theme.card }}>{children}</View>
    </View>
  );
}

function Row({ id, icon, label, onPress, last, expanded, value }: Action & {
  last?: boolean; expanded?: boolean; value?: string;
}) {
  const theme = useTheme();
  return (
    <Pressable testID={id} accessibilityRole="button" accessibilityState={expanded == null ? undefined : { expanded }}
      onPress={onPress} android_ripple={{ color: theme.border }} style={styles.row}>
      <Ionicons name={icon} color={theme.brand} size={20} />
      <View style={[styles.line, { borderColor: theme.border, borderBottomWidth: last || expanded ? 0 : StyleSheet.hairlineWidth }]}>
        <Text style={{ flex: 1, color: theme.text, fontSize: 15, fontWeight: "500" }}>{label}</Text>
        {!!value && <Text style={{ color: theme.muted, fontSize: 13 }}>{value}</Text>}
        <Ionicons name={expanded == null ? "chevron-forward" : expanded ? "chevron-up" : "chevron-down"} color={theme.muted} size={16} />
      </View>
    </Pressable>
  );
}

export function ProfileHome({ account }: { account?: Account }) {
  const router = useRouter();
  const theme = useTheme();
  const { t } = useTranslation();
  const { importing, importModels } = useModelImport();
  const locale = useSettingsStore(s => s.locale);
  const [help, setHelp] = useState(false);
  const dark = theme.scheme === "dark";
  const trouble = () => Alert.alert(t("fusion.local.unavailable"));
  const connect = () => router.push("/login");
  const settings = () => router.push("/profile/settings");
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={["top"]}>
      <ScrollView testID="profile-scroll" contentContainerStyle={styles.page} showsVerticalScrollIndicator={false}>
        <View style={styles.title}>
          <Text accessibilityRole="header" style={{ color: theme.text, fontSize: 26, fontWeight: "700" }}>{t("tabs.profile")}</Text>
          <Pressable testID="profile-settings-link" onPress={settings} accessibilityRole="button" accessibilityLabel={t("profile.settings")}
            android_ripple={{ color: theme.border }} style={styles.gear}>
            <Ionicons name="settings-outline" color={theme.text} size={23} />
          </Pressable>
        </View>
        <Heading account={account} />
        <View style={styles.shortcuts}>
          <Shortcut id="profile-backup" icon="cloud-upload-outline" label={t("tabs.backup")} color={theme.brand}
            onPress={() => router.push("/profile/backup")} badge={account?.failed}
            hint={account ? t(account.enabled ? "fusion.hub.on" : "fusion.hub.off") : undefined} />
          {account ? (
            <Shortcut id="sync-status-link" icon="sync-outline" label={t("profile.syncStatus")} color={dark ? "#54d9b2" : "#008464"}
              onPress={() => router.push("/profile/sync")} badge={account.pending} />
          ) : (
            <Shortcut id="local-account" icon="desktop-outline" label={t("fusion.local.connect")} color={dark ? "#54d9b2" : "#008464"} onPress={connect} />
          )}
          <Shortcut id="profile-fusion-transfer" icon="paper-plane-outline" label={t("fusion.hub.transfer")} color={dark ? "#ffb474" : "#bc5b0e"}
            onPress={() => router.push("/fusion-transfer")} />
        </View>
        {account && <ProfileSyncNotice />}
        {(account || phoneTools) && (
          <Group title={t("fusion.hub.library")}>
            {phoneTools && <Row id="profile-vault" icon="lock-closed-outline" label={t("fusion.phone.vault")}
              onPress={() => openPhoneVault(trouble)} last={!account} />}
            {account && <>
              <Row id="profile-sharing-link" icon="people-outline" label={t("profile.sharing")} onPress={() => router.push("/sharing")} />
              <Row id="profile-faces-link" icon="scan-outline" label={t("profile.faces")} onPress={() => router.push("/profile/faces")} />
              <Row id="profile-server-link" icon="pulse-outline" label={t("fusion.mobileSettings.tasks")} last onPress={() => router.push("/profile/server")} />
            </>}
          </Group>
        )}
        <Group title={t("fusion.hub.preferences")}>
          <Row id="profile-appearance" icon="color-palette-outline" label={t("fusion.hub.appearance")} onPress={settings}
            value={AVAILABLE_LOCALES.find(item => item.code === locale)?.label} />
          {phoneTools && <Row id="profile-models" icon="cube-outline"
            label={t(importing ? "fusion.phone.getting" : "fusion.hub.models")} onPress={() => void importModels()} />}
          <Row id="local-permissions" icon="images-outline" label={t("fusion.local.settings")} onPress={() => void Linking.openSettings().catch(trouble)} />
          <Row id="local-help" icon="help-circle-outline" label={t("fusion.hub.help")} expanded={help} onPress={() => setHelp(!help)} />
          {help && <View style={styles.help}>
            {["help1", "help2", "help3", "help4"].map(key => (
              <Text key={key} style={{ color: theme.muted, lineHeight: 21 }}>{t("fusion." + key)}</Text>
            ))}
          </View>}
          <Row id="profile-licenses" icon="document-text-outline" label={t("fusion.licenses")} last onPress={() => router.push("/licenses")} />
        </Group>
        {account && <Pressable testID="logout-button" accessibilityRole="button" onPress={account.logout}
          android_ripple={{ color: theme.border }} style={[styles.logout, { backgroundColor: theme.card }]}>
          <Text style={{ color: dark ? "#ff9898" : "#c03932", fontWeight: "600", fontSize: 15 }}>{t("profile.logout")}</Text>
        </Pressable>}
        <Text style={{ textAlign: "center", fontSize: 12, color: theme.muted }}>Photo Fusion  {Constants.expoConfig?.version}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { paddingHorizontal: 16, paddingTop: 4, paddingBottom: 24, gap: 16, width: "100%", maxWidth: 640, alignSelf: "center" },
  title: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: -8 },
  gear: { minHeight: 44, minWidth: 44, borderRadius: 22, overflow: "hidden", marginRight: -8, alignItems: "center", justifyContent: "center" },
  hero: { minHeight: 108, justifyContent: "center", overflow: "hidden" },
  art: { position: "absolute", bottom: 0, right: 0 },
  identity: { width: "65%", paddingLeft: 18, paddingVertical: 15, gap: 5 },
  eyebrow: { flexDirection: "row", gap: 6, alignItems: "center" },
  shortcuts: { flexDirection: "row", paddingVertical: 0 },
  shortcut: { flex: 1, alignItems: "center", gap: 7, paddingHorizontal: 2, borderRadius: 14, overflow: "hidden", paddingTop: 4, paddingBottom: 4 },
  caption: { fontSize: 14, fontWeight: "500", textAlign: "center" },
  tile: { width: 46, height: 46, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: -4, right: -10, borderRadius: 12, paddingHorizontal: 5, minWidth: 18, minHeight: 18, alignItems: "center", justifyContent: "center" },
  section: { fontWeight: "600", fontSize: 13, marginLeft: 5 },
  row: { paddingLeft: 16, gap: 13, flexDirection: "row", alignItems: "center", minHeight: 50 },
  line: { flex: 1, minHeight: 50, paddingVertical: 10, paddingRight: 13, alignItems: "center", flexDirection: "row", gap: 8 },
  help: { gap: 6, paddingLeft: 48, paddingRight: 16, paddingBottom: 14 },
  logout: { minHeight: 48, borderRadius: 16, alignItems: "center", justifyContent: "center" },
});
