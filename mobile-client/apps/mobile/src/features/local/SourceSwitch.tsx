import { createContext, useContext, useState, type ReactNode } from "react";
import { Animated, PanResponder, Platform, Pressable, Text, Vibration, View, type GestureResponderEvent } from "react-native";
import { useTranslation } from "react-i18next";
import { useTheme } from "@/theme";
import { useDb } from "@/db/provider";
import { getMeta, setMeta } from "@/db/queries/app-meta";

const scopes = ["phone", "both", "library"] as const;
export type Scope = typeof scopes[number];
const key = "gallery.scope.v1";
export const nextTap = (from: Scope, to: Scope): Scope => from === to ? "both" : to;
export function dragPosition(from: Scope, dx: number) {
  return scopes.indexOf(from) + Math.min(1, Math.max(-1, dx / 28)) * (
    (from === "phone" && dx < 0) || (from === "library" && dx > 0) ? 0 : 1);
}
export function swipeScope(from: Scope, dx: number, dy: number) {
  if (Math.abs(dx) < 14 || Math.abs(dx) < 1.4 * Math.abs(dy)) return from;
  return scopes[Math.min(2, Math.max(0, scopes.indexOf(from) + Math.sign(dx)))];
}

type Choice = { scope: Scope; term?: string; similar?: string };
type Top = (fn: () => void) => () => void;
const Source = createContext<(Choice & { registerTop?: Top; choose: (scope: Scope, term?: string, similar?: string) => void }) | null>(null);
export const useSource = () => useContext(Source);

export function SourceProvider({ children, registerTop }: { children: ReactNode; registerTop?: Top }) {
  const db = useDb();
  const [state, set] = useState<Choice>(() => {
    const value = getMeta(db, key);
    return { scope: value === "phone" || value === "both" ? value : "library" };
  });
  function choose(scope: Scope, term?: string, similar?: string) {
    if (scope === state.scope && term === undefined && !similar) return;
    set({ scope, term, similar });
    try { setMeta(db, key, scope); } catch { /* Keep switching possible when storage is full. */ }
  }
  return <Source.Provider value={{ ...state, choose, registerTop }}>{children}</Source.Provider>;
}

export function SourceSwitch() {
  const source = useSource();
  if (!source) return null;
  return <Control key={source.scope} scope={source.scope} choose={source.choose} />;
}

function Control({ scope, choose }: { scope: Scope; choose: (value: Scope) => void }) {
  const theme = useTheme();
  const { t, i18n } = useTranslation();
  const zh = i18n.language?.startsWith("zh");
  const width = zh ? 76 : 112;
  const side = (width - 4) / 2;
  const [position] = useState(() => new Animated.Value(scopes.indexOf(scope)));
  const [preview, show] = useState(scope);
  function commit(next: Scope) {
    position.setValue(scopes.indexOf(next));
    show(next);
    if (scope !== next) {
      choose(next);
      if (Platform.OS === "android") Vibration.vibrate(8);
    }
  }
  const [gesture] = useState(() => createGesture(scope, position, show, commit));
  const [highlights] = useState(() => [
    position.interpolate({ inputRange: [0, 1, 2], outputRange: [1, 1, 0] }),
    position.interpolate({ inputRange: [0, 1, 2], outputRange: [0, 1, 1] }),
  ]);
  return (
    <View testID="gallery-source" {...gesture.panHandlers}
      style={{ width: width + 16, marginHorizontal: -8, height: 44, flexDirection: "row", alignItems: "center" }}>
      <View pointerEvents="none" style={{ position: "absolute", left: 8, right: 8, top: 9, bottom: 9,
        borderRadius: 13, backgroundColor: theme.muted + "17" }}>
        {highlights.map((opacity, side) => (
          <Animated.View key={side} style={{ position: "absolute", top: 0, bottom: 0, opacity,
            borderRadius: 13, backgroundColor: theme.brand + "16", left: side * width / 2, width: width / 2,
            ...(preview === "both" ? side === 0 ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 }
              : { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 } : {}) }} />
        ))}
      </View>
      {scopes.map(value => {
        const middle = value === "both";
        const lit = preview === value || preview === "both";
        const label = t("fusion.source." + value);
        return <Pressable key={value} testID={"source-" + value} accessibilityRole="button"
          accessibilityLabel={label} accessibilityState={{ selected: scope === value }}
          accessibilityHint={t("fusion.source.hint")}
          onPress={() => gesture.tap(value)}
          style={{ height: 44, width: middle ? 20 : side, alignItems: "center", justifyContent: "center" }}>
          {middle ? <View pointerEvents="none" style={{ width: 10, height: 10, alignItems: "center", justifyContent: "center", opacity: .52 }}>
            <View style={{ width: 1, height: 9, backgroundColor: theme.muted }} />
            {preview === "both" && <View testID="source-cross" style={{ position: "absolute", height: 1, width: 9, backgroundColor: theme.muted }} />}
          </View> : <Text numberOfLines={1} allowFontScaling={false} adjustsFontSizeToFit
            style={{ fontSize: 13, fontWeight: lit ? "700" : "400", color: lit ? theme.brand : theme.muted,
              transform: [{ translateX: value === "phone" ? 7 : -7 }] }}>{label}</Text>}
        </Pressable>;
      })}
    </View>
  );
}

function createGesture(scope: Scope, position: Animated.Value, show: (s: Scope) => void, commit: (s: Scope) => void) {
  let touch = { x: 0, y: 0, cancelled: false };
  function distance({ nativeEvent: e }: GestureResponderEvent) {
    return { dx: e.pageX - touch.x, dy: e.pageY - touch.y };
  }
  // Capture horizontal drags from the child press targets. A vertical drag
  // cancels the tap, even when it never leaves the button's hit rectangle.
  const pan = PanResponder.create({
    // A responder grant resets gestureState.dx. Keep the original finger
    // location so even a quick swipe on the narrow divider counts in full.
    onStartShouldSetPanResponderCapture: ({ nativeEvent: e }) => {
      touch = { x: e.pageX, y: e.pageY, cancelled: false };
      return false;
    },
    onMoveShouldSetPanResponderCapture: event => {
      const g = distance(event);
      if (Math.abs(g.dy) > 7 && Math.abs(g.dy) >= Math.abs(g.dx)) touch.cancelled = true;
      return !touch.cancelled && Math.abs(g.dx) >= 7 && Math.abs(g.dx) > Math.abs(g.dy) * 1.4;
    },
    onPanResponderGrant: () => { touch.cancelled = true; },
    onPanResponderMove: event => {
      const p = dragPosition(scope, distance(event).dx);
      position.setValue(p);
      show(scopes[Math.round(p)]);
    },
    onPanResponderRelease: event => {
      const { dx, dy } = distance(event);
      commit(swipeScope(scope, dx, dy));
    },
    onPanResponderTerminate: () => commit(scope),
  });
  return {
    panHandlers: pan.panHandlers,
    tap(value: Scope) { if (!touch.cancelled) commit(nextTap(scope, value)); },
  };
}
