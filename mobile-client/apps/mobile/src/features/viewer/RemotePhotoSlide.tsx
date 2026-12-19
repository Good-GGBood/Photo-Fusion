import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import type { ImageSource } from "expo-image";
import { useApiClient } from "@librephotos/api-client";
import { ZoomableImage } from "./ZoomableImage";
import { MediaRetry } from "./MediaRetry";
import { prepareMedia } from "./prepareMedia";

/** Preserve immediate cached rendering; retry errors through the authenticated API. */
export function RemotePhotoSlide({ base, hash, active, source, placeholder, width, height, top, onTap, overlay, testID }: {
  base: string; hash: string; active: boolean; source: ImageSource; placeholder?: ImageSource;
  width: number; height: number; top: number; onTap: () => void; overlay?: ReactNode; testID: string;
}) {
  const client = useApiClient();
  const [state, setState] = useState<{ revision: number; headers?: Record<string, string>; previousHeaders?: Record<string, string>; failed: boolean; loading: boolean }>({ revision: 0, failed: false, loading: false });
  const alive = useRef(false);
  const attempt = useRef(0);
  // Leaving invalidates the request. Only an interrupted retry needs a reset.
  if (!active && state.loading) setState({ ...state, failed: true, loading: false });
  useEffect(() => {
    alive.current = active;
    const guard = attempt;
    return () => { alive.current = false; guard.current++; };
  }, [active]);
  const retry = useCallback(async () => {
    if (!alive.current) return;
    const id = ++attempt.current;
    setState(s => ({ ...s, loading: true, failed: false }));
    try {
      const headers = await prepareMedia(client, base, hash, false);
      if (alive.current && id === attempt.current) setState(s => ({ revision: s.revision + 1, headers, previousHeaders: source.headers, failed: false, loading: false }));
    } catch {
      if (alive.current && id === attempt.current) setState(s => ({ ...s, failed: true, loading: false }));
    }
  }, [client, base, hash, source.headers]);
  const fail = useCallback(() => setState(s => ({ ...s, failed: true, loading: false })), []);
  const loaded = useCallback(() => setState(s => s.failed ? { ...s, failed: false } : s), []);
  return <View style={{ width, height }}>
    <ZoomableImage active={active} key={state.revision} source={state.headers && source.headers === state.previousHeaders ? { ...source, headers: state.headers } : source}
      placeholder={placeholder} width={width} height={height} onTap={onTap} overlay={overlay} testID={testID}
      onError={fail} onLoad={loaded} />
    {active && (state.failed || state.loading) ? <MediaRetry loading={state.loading} failed={state.failed} onRetry={() => void retry()} top={top} /> : null}
  </View>;
}
