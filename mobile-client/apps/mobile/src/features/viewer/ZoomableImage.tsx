import { boundedPan } from "./viewerGestures";
import { MotionPreview, type MotionSource } from "./MotionPreview";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { Image, type ImageSource } from "expo-image";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

const MAX_SCALE = 6;
const DOUBLE_TAP_SCALE = 2.5;

/**
 * A pinch-and-double-tap zoomable photo for the viewer pager (doc 05: "Swipe
 * pager, zoom, video" — zoom was missing from the viewer entirely).
 *
 * Two things are deliberate:
 *
 *  - **Panning is enabled only while zoomed in.** An always-on pan gesture
 *    would swallow the horizontal swipe that turns the page. The shared scale
 *    drives a `zoomed` state flag via `runOnJS`, and `Gesture.Pan().enabled()`
 *    reacts to it, so at 1x the pager owns horizontal movement again.
 *  - **The single tap stays a plain `Pressable`**, not a tap gesture. It is the
 *    accessible, testable path (RNTL can press it), and it composes fine with
 *    the pinch/pan gestures wrapped around it.
 */
export function ZoomableImage({
  active,
  source,
  preview,
  revision,
  width,
  height,
  onTap,
  motion,
  overlay,
  testID,
  onError,
  onDisplay,
  memoryOnly = false,
}: {
  memoryOnly?: boolean;
  active: boolean;
  source?: ImageSource;
  // Keep the preview inside the same gesture surface through native retries.
  preview?: ReactNode;
  revision?: number;
  width: number;
  height: number;
  onTap?: () => void;
  motion?: MotionSource;
  /**
   * Decoration drawn in the image's own coordinate space (the face box). It
   * lives inside the transformed container so it tracks pinch and pan instead of
   * drifting off the face the moment the user zooms in.
   */
  overlay?: ReactNode;
  testID?: string;
  onError?: () => void;
  onDisplay?: () => void;
}) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const aspect = useSharedValue(0);
  const [zoomed, setZoomed] = useState(false);

  const [held, setHeld] = useState(false);
  const stop = () => setHeld(false);
  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .onUpdate((e) => {
        scale.set(Math.min(MAX_SCALE, Math.max(1, savedScale.value * e.scale)));
      })
      .onEnd(() => {
        if (scale.value <= 1.01) {
          scale.set(withTiming(1));
          savedScale.set(1);
          translateX.set(withTiming(0));
          translateY.set(withTiming(0));
          runOnJS(setZoomed)(false);
          return;
        }
        const pos = boundedPan(translateX.value, translateY.value, scale.value, width, height, aspect.value);
        translateX.set(pos.x);
        translateY.set(pos.y);
        savedScale.set(scale.value);
        runOnJS(setZoomed)(true);
      });

    const pan = Gesture.Pan()
      .enabled(zoomed)
      .onChange((e) => {
        const pos = boundedPan(translateX.value + e.changeX, translateY.value + e.changeY,
          scale.value, width, height, aspect.value);
        translateX.set(pos.x);
        translateY.set(pos.y);
      });

    const doubleTap = Gesture.Tap()
      .numberOfTaps(2)
      .onEnd(() => {
        if (scale.value > 1.01) {
          scale.set(withTiming(1));
          savedScale.set(1);
          translateX.set(withTiming(0));
          translateY.set(withTiming(0));
          runOnJS(setZoomed)(false);
          return;
        }
        scale.set(withTiming(DOUBLE_TAP_SCALE));
        savedScale.set(DOUBLE_TAP_SCALE);
        runOnJS(setZoomed)(true);
      });

    return Gesture.Simultaneous(pinch, pan, doubleTap);
  }, [aspect, height, savedScale, scale, translateX, translateY, width, zoomed]);

  // Re-clamp during a pinch, when the source resolves, and when the
  // controls change the available viewport without a new pan event.
  const animatedStyle = useAnimatedStyle(() => {
    const pos = boundedPan(translateX.value, translateY.value, scale.value, width, height, aspect.value);
    return { transform: [{ translateX: pos.x }, { translateY: pos.y }, { scale: scale.value }] };
  });

  // A retained neighbour must not keep a zoomed-in crop on the next visit.
  if (!active && zoomed) setZoomed(false);
  if (held && (!motion || !active || zoomed)) setHeld(false);
  useEffect(() => {
    if (active) return;
    scale.set(1);
    savedScale.set(1);
    translateX.set(0);
    translateY.set(0);
  }, [active, scale, savedScale, translateX, translateY]);

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[{ width, height, alignItems: "center", justifyContent: "center" }, animatedStyle]}
      >
        <Pressable onPress={onTap} style={{ width, height }}
          onLongPress={active && motion && !zoomed ? () => setHeld(true) : undefined}
          delayLongPress={245} onPressOut={stop} onTouchEnd={stop} onTouchCancel={stop}>
          {preview}
          <Image
            key={revision}
            testID={testID}
            style={{ width, height }}
            source={source}
            onLoad={({ source: loaded }) => {
              if (loaded.width > 0 && loaded.height > 0) aspect.set(loaded.width / loaded.height);
            }}
            onError={onError}
            onDisplay={onDisplay}
            priority={active ? "high" : "normal"}
            contentFit="contain"
            cachePolicy={memoryOnly ? "memory" : "disk"}
            transition={0}
          />
          {held && motion && active && <MotionPreview {...motion} stop={stop} />}
          {overlay ? (
            <View pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width, height }}>
              {overlay}
            </View>
          ) : null}
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
}
