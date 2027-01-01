import type { MotionSource } from "./MotionPreview";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { squareThumbnailUrl, useApiClient } from "@librephotos/api-client";
import { ZoomableImage } from "./ZoomableImage";
import { MediaRetry } from "./MediaRetry";
import { prepareMedia } from "./prepareMedia";

type Load = {
  revision: number;
  headers?: Record<string, string>;
  previousHeaders?: Record<string, string>;
  phase: "waiting" | "visible" | "failed" | "preparing";
};

/** The cached tile and the large photo are independent native requests. */
export function RemotePhotoSlide({ base, hash, active, source, cachedUri, width, height, top, onTap, motion, overlay, testID, landing, onPresented }: {
  base: string; hash: string; active: boolean; source: ImageSource; cachedUri?: string | null;
  width: number; height: number; top: number; onTap: () => void; motion?: MotionSource; overlay?: ReactNode; testID: string; landing?: boolean; onPresented?: () => void;
}) {
  const client = useApiClient();
  const [state, setState] = useState<Load>({ revision: 0, phase: "waiting" });
  const [badFile, setBadFile] = useState<string>();
  const [previewVisible, setPreviewVisible] = useState(false);
  const alive = useRef(false);
  const attempt = useRef(0);
  const { revision, phase } = state;
  useEffect(() => {
    // The filmstrip already covers the pager. Avoid flashing a square crop
    // between that preview and its matching full-aspect image.
    if (active && ((!landing && previewVisible) || phase === "visible" || phase === "failed")) onPresented?.();
  }, [active, phase, previewVisible, landing, onPresented]);
  const headers = state.headers && source.headers === state.previousHeaders ? state.headers : source.headers;
  const authorized = !!headers?.Authorization;
  const file = cachedUri?.startsWith("file://") && cachedUri !== badFile ? cachedUri : null;
  const previewSource = file ? { uri: file } : authorized ? { uri: squareThumbnailUrl(base, hash), headers } : undefined;

  if (!active && phase === "preparing") setState({ ...state, phase: "failed" });
  useEffect(() => {
    alive.current = active;
    const guard = attempt;
    return () => { alive.current = false; guard.current++; };
  }, [active]);

  // Some native network requests stay pending for minutes. Offer retry without
  // cancelling a late successful display, even if the OS still reports Wi-Fi.
  useEffect(() => {
    if (!active || (phase !== "waiting" && phase !== "preparing")) return;
    const timer = setTimeout(() => {
      attempt.current++;
      setState(s => s.phase === phase && s.revision === revision ? { ...s, phase: "failed" } : s);
    }, 8000);
    return () => clearTimeout(timer);
  }, [active, phase, revision]);

  const retry = useCallback(async () => {
    if (!alive.current) return;
    const id = ++attempt.current;
    setState(s => ({ ...s, phase: "preparing" }));
    try {
      const fresh = await prepareMedia(client, base, hash, false);
      if (alive.current && id === attempt.current) {
        setState(s => ({ revision: s.revision + 1, headers: fresh, previousHeaders: source.headers, phase: "waiting" }));
      }
    } catch {
      if (alive.current && id === attempt.current) setState(s => ({ ...s, phase: "failed" }));
    }
  }, [client, base, hash, source.headers]);

  const fail = () => setState(s => s.revision === revision && s.phase !== "preparing" ? { ...s, phase: "failed" } : s);
  const displayed = () => {
    if (phase === "preparing") attempt.current++;
    setState(s => s.revision === revision ? { ...s, phase: "visible" } : s);
  };
  const preview = phase !== "visible" && previewSource ? (
    <Image
      testID={testID + "-preview"}
      style={StyleSheet.absoluteFill}
      source={previewSource}
      contentFit="contain"
      cachePolicy={file ? "memory" : "disk"}
      transition={0}
      onDisplay={() => setPreviewVisible(true)}
      onError={() => {
        setPreviewVisible(false);
        if (file) setBadFile(file);
      }}
    />
  ) : null;
  return <View style={{ width, height }}>
    <ZoomableImage active={active} revision={revision} source={authorized ? { ...source, headers } : undefined}
      preview={preview} width={width} height={height} onTap={onTap} motion={motion} overlay={overlay} testID={testID}
      onError={fail} onDisplay={displayed} />
    {active && phase !== "visible" && (phase !== "waiting" || !previewVisible) ? (
      <MediaRetry loading={phase !== "failed"} failed={phase === "failed"} preview={previewVisible}
        onRetry={() => void retry()} top={top} />
    ) : null}
  </View>;
}
