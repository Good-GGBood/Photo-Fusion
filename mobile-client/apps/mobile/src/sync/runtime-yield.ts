import { AppState } from "react-native";
import { createAdaptiveYield } from "./activity";

/** React Native pauses JS timers in the background; never park an OS task on one. */
export function foregroundSleep(ms: number): Promise<void> {
  if (AppState.currentState !== "active") return Promise.resolve();
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let subscription: ReturnType<typeof AppState.addEventListener> | undefined;
    const finish = () => {
      if (timer !== undefined) clearTimeout(timer);
      subscription?.remove();
      resolve();
    };
    subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") finish();
    });
    timer = setTimeout(finish, ms);
    // Also cover a transition between the initial check and subscription.
    if (AppState.currentState !== "active") finish();
  });
}

let interactionHoldMs = 0;
/** Cumulative deliberate holds; per-job differences exclude scrolling from sizing. */
export function runtimeInteractionHoldMs(): number { return interactionHoldMs; }
export const runtimeYield = createAdaptiveYield({
  sleep: foregroundSleep,
  onHold: (ms) => { interactionHoldMs += ms; },
});
