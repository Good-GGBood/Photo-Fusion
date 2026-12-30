import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, Alert, AppState, NativeModules, Platform, Pressable, Text, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { ApiError, embeddedMediaUrl, endpoints, mediaHeaders, photoUrl, videoUrl } from "@librephotos/api-client";
import { useTheme } from "@/theme";
import { tokenStorage } from "@/lib/tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import type { SelectableItem } from "@/features/selection/reducer";

type Photo = Pick<SelectableItem, "photoId" | "imageHash" | "localUri" | "type">;
type PhotoBridge = {
  createMotionPreview?: (id: string) => Promise<{id: string; uri: string}>;
  releaseMotionPreview?: (id: string) => void;
  hasMotionClip?: (mediaId: string) => Promise<boolean>;
  prepare: (id: string, sources: string[], videos: boolean[], origin: string | null, authorization: string | null) => Promise<number[]>;
  finish: (id: string, includeLive: boolean, clips: string[], origin: string | null, authorization: string | null) => Promise<void>;
  show: (id: string, title: string) => Promise<void>;
  cancel: (id: string) => void;
};
declare module "react-native" {
  interface NativeModulesStatic {
    PhotoFusionSend?: PhotoBridge;
  }
}
type Props = { items: Photo[]; allowRemote?: boolean; iconOnly?: boolean; viewerTint?: string; motion?: boolean };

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
  const { items, allowRemote } = props;
  if (Platform.OS !== "android" || !items.length ||
      (!allowRemote && items.some(i => i.photoId || !i.localUri))) return null;
  const selection = JSON.stringify(items.map(i => [i.photoId, i.localUri, i.imageHash, i.type]));
  return <SendButton key={selection} {...props} />;
}

function SendButton({ items, allowRemote, iconOnly, viewerTint, motion }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const active = useRef<string | null>(null);
  const [includeLive, setIncludeLive] = useState(false);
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
    const include = includeLive;
    setIncludeLive(false);
    setBusy(true);
    try {
      if (!bridge) throw { code: "unavailable" };
      if (items.length > 100) throw { code: "limit" };
      const needsServer = items.some(item => !item.localUri);
      const account = needsServer && allowRemote ? currentFileScope() : null;
      const origin = account?.apiRoot.replace(/\/api$/, "") ?? null;
      const sameAccount = () => !account || (useAuthStore.getState().status === "authenticated" &&
        sameFileScope(currentFileScope(), account));
      if (needsServer && (!origin?.startsWith("https://") || !sameAccount())) throw { code: "denied" };
      const sources = items.map(item => {
        if (item.localUri && /^(file|content):\/\//.test(item.localUri)) return item.localUri;
        if (!item.localUri && origin && item.imageHash && /^[A-Za-z0-9_-]+$/.test(item.imageHash))
          return item.type === "video" ? videoUrl(origin, item.imageHash) : photoUrl(origin, item.imageHash);
        throw { code: "missing" };
      });
      const auth = account ? await authorize(account) : null;
      if (active.current !== id) return;
      if ((account && !auth) || !sameAccount()) throw { code: "denied" };
      const embedded = new Set(await bridge.prepare(id, sources, items.map(i => i.type === "video"), origin, auth));
      if (active.current !== id) return;
      if (!sameAccount()) throw { code: "denied" };
      const clips = items.map(() => "");
      // The desktop sync list labels some paired Live Photos as plain images.
      // Only trust a companion explicitly linked by the selected photo's detail.
      if (include && account && origin) {
        const client = fusionFileClient(account);
        const pending = items.map((item, index) => ({ item, index })).filter(({ item, index }) =>
          !item.localUri && item.type !== "video" && !embedded.has(index));
        for (let start = 0; start < pending.length; start += 3) {
          if (active.current !== id) return;
          if (!sameAccount()) throw { code: "denied" };
          await Promise.all(pending.slice(start, start + 3).map(async ({ item, index }) => {
            if (!item.imageHash) throw { code: "missing" };
            const detail = await endpoints.fetchPhotoDetails(client, item.imageHash)
              .catch(() => { throw { code: "network" }; });
            if (detail.image_hash !== item.imageHash || detail.video) throw { code: "missing" };
            const clip = detail.embedded_media.find(media => media.type === "video");
            if (clip) {
              if (clip.id.length > 256 || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)?$/.test(clip.id))
                throw { code: "format" };
              clips[index] = embeddedMediaUrl(origin, clip.id);
            }
          }));
        }
      }
      if (active.current !== id) return;
      if (!sameAccount()) throw { code: "denied" };
      const needsClip = include && clips.some(Boolean);
      const clipAuth = needsClip && account ? await authorize(account) : null;
      if (active.current !== id) return;
      if (!sameAccount() || (needsClip && !clipAuth)) throw { code: "denied" };
      await bridge.finish(id, include, clips, origin, clipAuth);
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

  const tint = viewerTint ?? (iconOnly ? "white" : theme.brand);
  if (busy) {
    return (
      <Pressable testID="cancel-send" accessibilityRole="button"
        accessibilityLabel={t("selection.cancel")}
        accessibilityHint={t("fusion.sendPhotos.preparing", { total: items.length })}
        onPress={cancel} style={{ flexDirection: "row", gap: 6, minHeight: 44, minWidth: 54,
          alignItems: "center", justifyContent: "center", paddingHorizontal: 6 }}>
        <ActivityIndicator color={tint} size="small" />
        <Ionicons name="close" size={21} color={tint} />
      </Pressable>
    );
  }

  // Offer a per-send choice without pre-reading every file while the user selects
  // or swipes. The native bridge applies it only to images with a motion clip.
  return (
    <View style={{ flexDirection: viewerTint ? "row-reverse" : "row", alignItems: "center", gap: viewerTint ? 0 : 6 }}>
      {(motion ?? items.some(item => item.type !== "video")) ? (
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: includeLive }}
          accessibilityLabel={t("fusion.sendPhotos.live")} accessibilityHint={t("fusion.sendPhotos.liveHint")}
          testID="send-live" onPress={() => setIncludeLive(value => !value)}
          style={{ flexDirection: "row", gap: 5, minHeight: 44, minWidth: 44,
            paddingHorizontal: 5, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={includeLive ? "checkmark-circle" : "ellipse-outline"} size={20}
            color={includeLive || iconOnly ? tint : theme.muted} />
          <Text maxFontSizeMultiplier={1.2} style={{ color: includeLive || iconOnly ? tint : theme.text,
            fontSize: viewerTint ? 12 : 14, fontWeight: includeLive ? "600" : "400" }}>
            {t(viewerTint ? "fusion.sendPhotos.live" : "fusion.sendPhotos.motion")}
          </Text>
        </Pressable>
      ) : null}
      <Pressable
        accessibilityRole="button" accessibilityLabel={t("fusion.sendPhotos.title")}
        testID="send-photos" onPress={() => void send()}
        style={{ flexDirection: "row", gap: 5, minWidth: 44, minHeight: 44, borderRadius: 16,
          paddingHorizontal: iconOnly ? 0 : 14, alignItems: "center", justifyContent: "center",
          backgroundColor: iconOnly ? "transparent" : theme.brand }}
      >
        <Ionicons name={viewerTint ? "share-outline" : "paper-plane-outline"} size={iconOnly ? 25 : 18} color={iconOnly ? tint : theme.onBrand} />
        {!iconOnly ? <Text style={{ color: theme.onBrand, fontWeight: "600" }}>{t("fusion.sendPhotos.button")}</Text> : null}
      </Pressable>
    </View>
  );
}
