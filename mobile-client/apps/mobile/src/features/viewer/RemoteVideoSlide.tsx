import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { useApiClient } from "@librephotos/api-client";
import { VideoSlide } from "./VideoSlide";
import { MediaRetry } from "./MediaRetry";
import { prepareMedia } from "./prepareMedia";

/** Only mounted for a visible remote video. Freeze headers during playback. */
export function RemoteVideoSlide({ base, hash, uri, posterUri, headers, width, height, top, chrome = true, onTap }: {
  base: string; hash: string; uri: string; posterUri: string; headers: Record<string, string>;
  width: number; height: number; top: number; chrome?: boolean; onTap: () => void;
}) {
  const client = useApiClient();
  const [session, setSession] = useState<Record<string, string> | null>(null);
  const [loading, setLoading] = useState(AppState.currentState === "active" || AppState.currentState === null);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const attempt = useRef(0);
  const alive = useRef(false);
  const prepare = useCallback(async () => {
    const id = ++attempt.current;
    setSession(null); setLoading(true); setFailed(false);
    try {
      const fresh = await prepareMedia(client, base, hash, true);
      if (alive.current && id === attempt.current) { setSession(fresh); }
    } catch {
      if (alive.current && id === attempt.current) { setSession(null); setLoading(false); setFailed(true); }
    }
  }, [client, base, hash]);
  useEffect(() => {
    alive.current = true;
    const guard = attempt;
    void Promise.resolve().then(() => {
      if (alive.current && (AppState.currentState === "active" || AppState.currentState === null)) void prepare();
    });
    const app = AppState.addEventListener("change", next => {
      if (next !== "active") { attempt.current++; setSession(null); setLoading(false); }
    });
    return () => { alive.current = false; guard.current++; app.remove(); };
  }, [prepare]);
  const fail = useCallback((time: number) => {
    setPosition(time); attempt.current++; setSession(null); setLoading(false); setFailed(true);
  }, []);
  // A successful metadata request does not guarantee the stream will start.
  // Bound each wait and invalidate a late response before allowing another try.
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => {
      attempt.current++; setSession(null); setLoading(false); setFailed(true);
    }, 8000);
    return () => clearTimeout(timer);
  }, [loading, session]);
  const background = useCallback((time: number) => {
    setPosition(time); attempt.current++; setSession(null); setLoading(false);
  }, []);
  return <View style={{ width, height }}>
    <VideoSlide uri={uri} posterUri={posterUri} headers={session ?? headers} width={width} height={height}
      active={session !== null} chrome={chrome} testID={`viewer-video-${hash}`} onTap={session ? onTap : loading ? undefined : () => void prepare()}
      onFirstFrame={() => setLoading(false)} onError={fail} onBackground={background} initialPosition={position} />
    {!session || loading ? <MediaRetry loading={loading} failed={failed} onRetry={() => void prepare()} top={top} /> : null}
  </View>;
}
