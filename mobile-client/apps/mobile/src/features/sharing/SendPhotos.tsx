import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, AppState, Modal, NativeModules, Platform, Pressable, Text, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { ApiError, endpoints, mediaHeaders, photoUrl } from "@librephotos/api-client";
import { useTheme } from "@/theme";
import { tokenStorage } from "@/lib/tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import type { SelectableItem } from "@/features/selection/reducer";

type Photo = Pick<SelectableItem, "photoId" | "imageHash" | "localUri" | "type">;
type PhotoBridge = {
  prepare: (id: string, sources: string[], origin: string | null, authorization: string | null) => Promise<void>;
  show: (id: string, title: string) => Promise<void>;
  cancel: (id: string) => void;
};
declare module "react-native" {
  interface NativeModulesStatic {
    PhotoFusionSend?: PhotoBridge;
  }
}
type Props = { items: Photo[]; allowRemote?: boolean; iconOnly?: boolean };

// Ask the same scoped client used by sync to refresh an expired session and
// verify the live share permission before requesting any computer originals.
async function authorize(scope: NonNullable<ReturnType<typeof currentFileScope>>) {
  const user = await endpoints.fetchUserSelfDetails(fusionFileClient(scope), scope.ownerId)
    .catch((error: unknown) => {
      const denied = error instanceof ApiError && [401, 403, 409].includes(error.status);
      throw { code: denied ? "denied" : "network" };
    });
  if (user.id !== scope.ownerId || !user.fusion_permissions?.share ||
      !sameFileScope(currentFileScope(), scope)) throw { code: "denied" };
  return mediaHeaders(await tokenStorage.getAccessToken()).Authorization ?? null;
}

const errors = ["network", "format", "missing", "denied", "space", "limit", "busy", "unavailable"];
let sequence = 0;

/** A file send is independent of Photo Fusion's existing share links. */
export function SendPhotos(props: Props) {
  const { items, allowRemote, iconOnly } = props;
  if (Platform.OS !== "android" || !items.length ||
      (iconOnly && items.every(i => i.type === "video")) ||
      (!allowRemote && items.some(i => i.photoId || !i.localUri))) return null;
  const selection = JSON.stringify(items.map(i => [i.photoId, i.localUri, i.imageHash]));
  return <SendButton key={selection} {...props} />;
}

function SendButton({ items, allowRemote, iconOnly }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const active = useRef<string | null>(null);
  const bridge = NativeModules.PhotoFusionSend;
  useEffect(() => () => {
    const id = active.current;
    active.current = null;
    if (id) bridge?.cancel(id);
  }, [bridge]);

  function cancel() {
    const id = active.current;
    active.current = null;
    if (id) bridge?.cancel(id);
    setBusy(false);
  }

  async function send() {
    if (active.current) return;
    const id = String(++sequence);
    active.current = id;
    setBusy(true);
    try {
      if (!bridge) throw { code: "unavailable" };
      if (items.length > 100) throw { code: "limit" };
      if (items.some(i => i.type === "video")) throw { code: "format" };
      const needsServer = items.some(item => !item.localUri);
      const account = needsServer && allowRemote ? currentFileScope() : null;
      const origin = account?.apiRoot.replace(/\/api$/, "") ?? null;
      const sameAccount = () => !account || (useAuthStore.getState().status === "authenticated" &&
        sameFileScope(currentFileScope(), account));
      if (needsServer && (!origin?.startsWith("https://") || !sameAccount())) throw { code: "denied" };
      const sources = items.map(item => {
        if (item.localUri && /^(file|content):\/\//.test(item.localUri)) return item.localUri;
        if (!item.localUri && origin && item.imageHash && /^[A-Za-z0-9_-]+$/.test(item.imageHash))
          return photoUrl(origin, item.imageHash);
        throw { code: "missing" };
      });
      const auth = account ? await authorize(account) : null;
      if (active.current !== id) return;
      if ((account && !auth) || !sameAccount()) throw { code: "denied" };
      await bridge.prepare(id, sources, origin, auth);
      if (active.current !== id) return;
      if (!sameAccount()) throw { code: "denied" };
      if (AppState.currentState === "background") throw { code: "cancelled" };
      await bridge.show(id, t("fusion.sendPhotos.title"));
    } catch (error) {
      if (active.current !== id) return;
      bridge?.cancel(id);
      const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
      if (code !== "cancelled") Alert.alert(t("fusion.sendPhotos.failed"),
        t("fusion.sendPhotos." + (errors.includes(code) ? code : "unavailable")));
    } finally {
      if (active.current === id) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <>
      <Pressable
        accessibilityRole="button" accessibilityLabel={t("fusion.sendPhotos.title")}
        accessibilityState={{ disabled: busy }} disabled={busy}
        testID="send-photos" onPress={() => void send()}
        style={{ flexDirection: "row", gap: 5, minWidth: 44, minHeight: 44, borderRadius: 16,
          paddingHorizontal: iconOnly ? 0 : 15, alignItems: "center", justifyContent: "center",
          backgroundColor: iconOnly ? "transparent" : theme.brand }}
      >
        <Ionicons name="paper-plane-outline" size={iconOnly ? 22 : 18} color={iconOnly ? "white" : theme.onBrand} />
        {!iconOnly ? <Text style={{ color: theme.onBrand, fontWeight: "600" }}>{t("fusion.sendPhotos.button")}</Text> : null}
      </Pressable>
      {busy ? (
        <Modal transparent visible onRequestClose={cancel}>
          <View style={{ flex: 1, backgroundColor: "#0006", alignItems: "center", justifyContent: "center" }}>
            <View style={{ padding: 20, borderRadius: 20, alignItems: "center", gap: 12, backgroundColor: theme.card }}>
              <ActivityIndicator color={theme.brand} />
              <Text style={{ color: theme.text }}>{t("fusion.sendPhotos.preparing", { total: items.length })}</Text>
              <Pressable testID="cancel-send" accessibilityRole="button" onPress={cancel}
                style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 18 }}>
                <Text style={{ color: theme.brand, fontWeight: "600" }}>{t("selection.cancel")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
      ) : null}
    </>
  );
}
