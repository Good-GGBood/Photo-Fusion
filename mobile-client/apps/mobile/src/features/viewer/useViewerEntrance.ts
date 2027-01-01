import { useCallback, useEffect, useState } from "react";
import { Animated, useAnimatedValue } from "react-native";

// The grid remains underneath a transparent screen. The native page must be
// centered AND its own drawable presented before the white chrome can appear.
// Use the same entrance for a motion photo's still. Never wait for the clip.
export function useViewerEntrance(photoKey: string | null, restoring = false) {
  const [initial] = useState(photoKey);
  const [opened, setOpened] = useState(initial == null);
  const opacity = useAnimatedValue(initial == null ? 1 : 0);
  const waiting = !opened && initial === photoKey;
  const reveal = useCallback(() => setOpened(true), []);
  const presented = waiting && !restoring ? reveal : undefined;

  useEffect(() => {
    if (!waiting) return;
    // A stalled network request must still expose the viewer and its retry UI.
    const timer = setTimeout(reveal, 1250);
    return () => clearTimeout(timer);
  }, [waiting, reveal]);

  useEffect(() => {
    if (waiting || initial == null) return;
    const fade = Animated.timing(opacity, {
      toValue: 1, duration: 120, useNativeDriver: true, isInteraction: false,
    });
    fade.start();
    return () => fade.stop();
  }, [waiting, initial, opacity]);
  return { opacity, waiting, presented };
}
