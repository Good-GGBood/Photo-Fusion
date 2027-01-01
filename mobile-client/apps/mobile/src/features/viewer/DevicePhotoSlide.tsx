import { type ComponentProps, useEffect, useState } from "react";
import { View } from "react-native";
import { MediaRetry } from "./MediaRetry";
import { ZoomableImage } from "./ZoomableImage";

/** Shared by the phone viewer and device files in the combined pager. */
export function DevicePhotoSlide({ top, onPresented, ...props }: ComponentProps<typeof ZoomableImage> & { top: number; onPresented?: () => void }) {
  const [{ phase, revision }, setLoad] = useState<{
    phase: "waiting" | "visible" | "failed"; revision: number;
  }>({ phase: "waiting", revision: 0 });
  useEffect(() => {
    if (props.active && phase !== "waiting") onPresented?.();
  }, [props.active, phase, onPresented]);
  const finish = (next: "visible" | "failed") => {
    setLoad(load => load.revision === revision ? { revision, phase: next } : load);
  };
  useEffect(() => {
    if (!props.active || phase !== "waiting") return;
    const timer = setTimeout(() => {
      setLoad(load => load.revision === revision && load.phase === "waiting" ? { revision, phase: "failed" } : load);
    }, 8000);
    return () => clearTimeout(timer);
  }, [props.active, phase, revision]);
  return (
    <View style={{ width: props.width, height: props.height }}>
      <ZoomableImage {...props} memoryOnly revision={revision}
        onDisplay={() => finish("visible")} onError={() => finish("failed")} />
      {props.active && phase !== "visible" ? (
        <MediaRetry local loading={phase === "waiting"} failed={phase === "failed"} top={top}
          onRetry={() => setLoad(load => ({ phase: "waiting", revision: load.revision + 1 }))} />
      ) : null}
    </View>
  );
}
