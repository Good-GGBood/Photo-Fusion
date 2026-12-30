import { type ComponentProps, useEffect, useState } from "react";
import { View } from "react-native";
import { MediaRetry } from "./MediaRetry";
import { ZoomableImage } from "./ZoomableImage";

/** Shared by the phone viewer and device files in the combined pager. */
export function DevicePhotoSlide({ top, ...props }: ComponentProps<typeof ZoomableImage> & { top: number }) {
  const [phase, setPhase] = useState<"waiting" | "visible" | "failed">("waiting");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!props.active || phase !== "waiting") return;
    const timer = setTimeout(() => setPhase("failed"), 8000);
    return () => clearTimeout(timer);
  }, [props.active, phase, revision]);
  return (
    <View style={{ width: props.width, height: props.height }}>
      <ZoomableImage {...props} memoryOnly revision={revision}
        onDisplay={() => setPhase("visible")} onError={() => setPhase("failed")} />
      {props.active && phase !== "visible" ? (
        <MediaRetry local loading={phase === "waiting"} failed={phase === "failed"} top={top}
          onRetry={() => { setPhase("waiting"); setRevision(n => n + 1); }} />
      ) : null}
    </View>
  );
}
