import { useEffect, useState, type ReactNode } from "react";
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
  placeholder,
  width,
  height,
  onTap,
  overlay,
  testID,
  onError,
  onLoad,
  memoryOnly = false,
}: {
  memoryOnly?: boolean;
  active: boolean;
  source: ImageSource;
  /**
   * The grid tile the user just tapped, if it has one. expo-image already has
   * it decoded from the grid, so it paints on the first frame while the
   * full-size source is still coming off disk or the network — the difference
   * between "instant" and "a beat of black".
   */
  placeholder?: ImageSource;
  width: number;
  height: number;
  onTap?: () => void;
  /**
   * Decoration drawn in the image's own coordinate space (the face box). It
   * lives inside the transformed container so it tracks pinch and pan instead of
   * drifting off the face the moment the user zooms in.
   */
  overlay?: ReactNode;
  testID?: string;
  onError?: () => void;
  onLoad?: () => void;
}) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedX = useSharedValue(0);
  const savedY = useSharedValue(0);
  const [zoomed, setZoomed] = useState(false);

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = Math.min(MAX_SCALE, Math.max(1, savedScale.value * e.scale));
    })
    .onEnd(() => {
      if (scale.value <= 1.01) {
        scale.value = withTiming(1);
        savedScale.value = 1;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedX.value = 0;
        savedY.value = 0;
        runOnJS(setZoomed)(false);
        return;
      }
      savedScale.value = scale.value;
      runOnJS(setZoomed)(true);
    });

  const pan = Gesture.Pan()
    .enabled(zoomed)
    .onUpdate((e) => {
      translateX.value = savedX.value + e.translationX;
      translateY.value = savedY.value + e.translationY;
    })
    .onEnd(() => {
      savedX.value = translateX.value;
      savedY.value = translateY.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      if (scale.value > 1.01) {
        scale.value = withTiming(1);
        savedScale.value = 1;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedX.value = 0;
        savedY.value = 0;
        runOnJS(setZoomed)(false);
        return;
      }
      scale.value = withTiming(DOUBLE_TAP_SCALE);
      savedScale.value = DOUBLE_TAP_SCALE;
      runOnJS(setZoomed)(true);
    });

  const gesture = Gesture.Simultaneous(pinch, pan, doubleTap);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  // A retained neighbour must not keep a zoomed-in crop on the next visit.
  if (!active && zoomed) setZoomed(false);
  useEffect(() => {
    if (active) return;
    scale.set(1);
    savedScale.set(1);
    translateX.set(0);
    translateY.set(0);
    savedX.set(0);
    savedY.set(0);
  }, [active, scale, savedScale, translateX, translateY, savedX, savedY]);

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[{ width, height, alignItems: "center", justifyContent: "center" }, animatedStyle]}
      >
        <Pressable onPress={onTap} style={{ width, height }}>
          <Image
            testID={testID}
            style={{ width, height }}
            source={source}
            onError={onError}
            onLoad={onLoad}
            placeholder={placeholder}
            placeholderContentFit="contain"
            contentFit="contain"
            cachePolicy={memoryOnly ? "memory" : "disk"}
            transition={0}
          />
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
