import { scanConnection, type ConnectionQr } from "./connection-qr";
import { authorizeComputer } from "./secure-computer";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "expo-router";
import {
  ActivityIndicator,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { useTheme } from "@/theme";
import { loginAddress, loginErrorKey } from "./login-feedback";
import {
  confirmComputer,
  findComputers,
  localComputer,
  loginToDesktop,
  type Choices,
} from "./desktop-login";

type Mode = "saved" | "auto" | "manual" | "qr";

export function LoginScreen({ onSuccess }: { onSuccess?: () => void }) {
  const router = useRouter();
  const { t } = useTranslation();
  const theme = useTheme();
  const onLoggedIn = useAuthStore((s) => s.onLoggedIn);
  const [saved] = useState(() => {
    const address = loginAddress(useSettingsStore.getState().serverUrl ?? "");
    return "url" in address ? address.url : null;
  });
  const [mode, setMode] = useState<Mode>(
    saved && !localComputer(saved) ? "saved" : "auto",
  );
  const [server, setServer] = useState(saved ?? "");
  const [scanned, setScanned] = useState<ConnectionQr | null>(null);
  const [choices, setChoices] = useState<Choices>();
  const [preferSaved, setPreferSaved] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef<AbortController | null>(null);
  const passwordInput = useRef<TextInput>(null);

  function search(remember = false) {
    if (submitting.current) return;
    setError(null);
    setMode("auto");
    setPreferSaved(remember);
    setChoices(undefined);
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    if (mode !== "auto") return;
    const controller = new AbortController();
    void findComputers(preferSaved ? saved : null, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setChoices(result);
      },
    );
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") search(preferSaved);
    });
    return () => {
      controller.abort();
      subscription.remove();
    };
  }, [mode, attempt, saved, preferSaved]);

  useEffect(() => () => submitting.current?.abort(), []);

  const selected = mode === "auto" ? choices?.selected : undefined;
  const origin =
    mode === "qr" ? scanned?.origin : mode === "manual"
      ? server.trim()
      : mode === "saved"
        ? saved
        : selected?.origin;
  const searching = mode === "auto" && choices === undefined;
  const canSubmit = !!origin && !!username.trim() && !!password && !busy;

  async function scan(fromImage: boolean) {
    if (submitting.current) return;
    const controller = new AbortController();
    submitting.current = controller;
    setBusy(true);
    setError(null);
    try {
      const target = await scanConnection(fromImage, t("fusion.qrPrompt"));
      if (!target || controller.signal.aborted) return;
      setPassword("");
      setScanned(target);
      setMode("qr");
    } catch (reason) {
      if (controller.signal.aborted) return;
      const code = reason && typeof reason === "object" && "code" in reason ? reason.code : "";
      setError(code === "permission" ? "fusion.qrPermission" :
        code === "invalid" ? "fusion.qrInvalid" : "fusion.qrUnavailable");
      setScanned(null);
      setMode("qr");
    } finally {
      if (submitting.current === controller) submitting.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function handleSubmit() {
    if (!origin || !canSubmit || submitting.current) return;
    setError(null);
    const address = loginAddress(origin);
    if ("error" in address) {
      setError(address.error);
      return;
    }
    const controller = new AbortController();
    submitting.current = controller;
    setBusy(true);
    try {
      // The Wi-Fi connection can change while the user types. Never move a
      // pending login to a different destination or replay it after a failure.
      if (selected && !(await confirmComputer(selected, controller.signal))) {
        if (!controller.signal.aborted) {
          setChoices({ options: [] });
          setError("fusion.loginChanged");
        }
        return;
      }
      const approval = await authorizeComputer(address.url, selected?.pin,
        controller.signal, mode === "qr" ? scanned?.code : undefined);
      if (controller.signal.aborted) return;
      if (approval !== "ok") {
        setError("fusion." + approval);
        return;
      }
      const data = await loginToDesktop(
        address.url,
        username,
        password,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      await onLoggedIn(data.access, data.refresh, address.url, selected?.id);
      setPassword("");
      onSuccess?.();
    } catch (err) {
      if (!controller.signal.aborted) setError(loginErrorKey(err));
    } finally {
      submitting.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const inputStyle = {
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 48,
    fontSize: 16,
    color: theme.text,
    backgroundColor: theme.card,
  } as const;
  const note = { color: theme.muted, fontSize: 13, lineHeight: 20 };
  const link = { color: theme.brand, fontSize: 14, paddingVertical: 10 };
  const changeMode = (next: Mode) => {
    if (submitting.current) return;
    setMode(next);
    setError(null);
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 24,
          paddingVertical: 12,
          width: "100%",
          maxWidth: 520,
          alignSelf: "center",
        }}
      >
        <View style={{flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap"}}>
          <Pressable accessibilityRole="button" testID="login-local" disabled={busy}
            onPress={() => router.dismissTo("/local")}
            style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Ionicons name="chevron-back" color={theme.brand} size={18} />
            <Text style={link}>{t("fusion.local.title")}</Text>
          </Pressable>
          <LanguageSwitcher />
        </View>
        <View
          style={{
            flexGrow: 1,
            justifyContent: "center",
            gap: 12,
            paddingVertical: 12,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Ionicons name="images-outline" size={30} color={theme.brand} />
            <Text
              testID="login-title"
              style={{ fontSize: 26, fontWeight: "700", color: theme.text }}
            >
              Photo Fusion
            </Text>
          </View>
          <Text style={note}>{t("fusion.loginHint")}</Text>

          {Platform.OS === "android" ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
              <Pressable accessibilityRole="button" testID="login-scan" disabled={busy}
                onPress={() => void scan(false)}
                style={{ flexDirection: "row", alignItems: "center", justifyContent: "center",
                  minHeight: 46, paddingHorizontal: 16, gap: 8, borderRadius: 14, backgroundColor: theme.card,
                  borderWidth: 1, borderColor: theme.border }}>
                <Ionicons name="qr-code-outline" size={21} color={theme.brand} />
                <Text style={{ color: theme.brand, fontWeight: "600", fontSize: 16 }}>{t("fusion.qrScan")}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" testID="login-scan-image" disabled={busy}
                onPress={() => void scan(true)}
                style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name="image-outline" size={18} color={theme.brand} />
                <Text style={link}>{t("fusion.qrImage")}</Text>
              </Pressable>
            </View>
          ) : null}
          {mode === "manual" ? (
            <View style={{ gap: 6 }}>
              <Text style={note}>{t("login.serverUrl")}</Text>
              <TextInput
                testID="login-server"
                accessibilityLabel={t("login.serverUrl")}
                value={server}
                onChangeText={setServer}
                editable={!busy}
                placeholder="192.168.137.1:8000"
                placeholderTextColor={theme.muted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                style={inputStyle}
              />
              <View style={{ flexDirection: "row", gap: 20, flexWrap: "wrap" }}>
                <Pressable
                  accessibilityRole="button"
                  testID="login-hotspot"
                  disabled={busy}
                  onPress={() => search()}
                >
                  <Text style={link}>{t("fusion.loginHotspot")}</Text>
                </Pressable>
                {saved ? (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() =>
                      localComputer(saved) ? search(true) : changeMode("saved")
                    }
                  >
                    <Text style={link}>{t("fusion.loginUseSaved")}</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : (
            <View
              style={{ flexDirection: "row", gap: 10, alignItems: "center" }}
            >
              {searching ? (
                <ActivityIndicator size="small" color={theme.brand} />
              ) : (
                <Ionicons
                  name="desktop-outline"
                  size={20}
                  color={origin ? theme.brand : theme.muted}
                />
              )}
              <View style={{ flex: 1 }} accessibilityLiveRegion="polite">
                <Text style={note} testID="login-destination">
                  {origin
                    ? t(
                        mode === "qr" ? "fusion.qrSelected" : mode === "saved" || selected?.source === "saved"
                          ? "fusion.loginSaved"
                          : selected?.source === "lan"
                            ? "fusion.loginLan"
                            : "fusion.loginFound",
                        { server: origin },
                      )
                    : t(
                        searching
                          ? "fusion.loginSearching"
                          : mode === "qr" ? "fusion.qrRetry" : choices?.options.length
                            ? "fusion.loginChoose"
                            : "fusion.loginNotFound",
                      )}
                </Text>
                {!origin && !searching ? (
                  <Pressable
                    testID="login-retry"
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => search()}
                  >
                    <Text style={link}>{t("common.retry")}</Text>
                  </Pressable>
                ) : null}
              </View>
              <Pressable
                testID="login-change"
                accessibilityRole="button"
                disabled={busy}
                hitSlop={6}
                onPress={() => changeMode("manual")}
              >
                <Text style={link}>
                  {t(origin ? "fusion.loginChange" : "fusion.loginManual")}
                </Text>
              </Pressable>
            </View>
          )}

          {mode === "auto" &&
            choices &&
            !choices.selected &&
            choices.options.map((computer, index) => (
              <Pressable
                key={computer.origin}
                testID={"login-computer-" + index}
                accessibilityRole="button"
                disabled={busy}
                onPress={() => {
                  setChoices({ ...choices, selected: computer });
                  setError(null);
                }}
                style={{
                  borderColor: theme.border,
                  borderWidth: 1,
                  borderRadius: 12,
                  paddingHorizontal: 14,
                  minHeight: 52,
                  justifyContent: "center",
                }}
              >
                <Text
                  style={{
                    color: theme.brand,
                    fontWeight: "600",
                    fontSize: 16,
                  }}
                >
                  {t("fusion.loginComputer", {
                    id: computer.id?.slice(-6).toUpperCase() ?? "",
                  })}
                </Text>
                <Text style={note}>{computer.origin}</Text>
              </Pressable>
            ))}
          <TextInput
            testID="login-username"
            accessibilityLabel={t("login.username")}
            placeholder={t("login.username")}
            placeholderTextColor={theme.muted}
            value={username}
            onChangeText={setUsername}
            editable={!busy}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="next"
            onSubmitEditing={() => passwordInput.current?.focus()}
            style={inputStyle}
          />
          <TextInput
            ref={passwordInput}
            testID="login-password"
            accessibilityLabel={t("login.password")}
            placeholder={t("login.password")}
            placeholderTextColor={theme.muted}
            value={password}
            onChangeText={setPassword}
            editable={!busy}
            secureTextEntry
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onSubmitEditing={handleSubmit}
            style={inputStyle}
          />
          {error ? (
            <Text
              accessibilityRole="alert"
              testID="login-error"
              style={{ color: "#dc2626" }}
            >
              {t(error)}
            </Text>
          ) : null}
          <Pressable
            testID="login-submit"
            accessibilityRole="button"
            disabled={!canSubmit}
            accessibilityState={{ disabled: !canSubmit, busy }}
            onPress={handleSubmit}
            style={{
              backgroundColor: canSubmit ? theme.brand : theme.border,
              borderRadius: 12,
              minHeight: 50,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {busy ? (
              <ActivityIndicator color={theme.brand} />
            ) : (
              <Text
                style={{
                  color: canSubmit ? theme.onBrand : theme.muted,
                  fontWeight: "600",
                  fontSize: 16,
                }}
              >
                {t("login.submit")}
              </Text>
            )}
          </Pressable>
        </View>
        <View style={{ alignItems: "center", paddingVertical: 10 }}>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => router.push("/fusion-transfer")}
          >
            <Text style={link}>{t("fusion.transferLink")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => router.push("/welcome")}
          >
            <Text style={link}>{t("fusion.loginHelp")}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
