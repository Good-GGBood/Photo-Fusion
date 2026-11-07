/** A coalesced trailing wake-up, using the existing foreground rate limit. */
import { createThrottle, FOREGROUND_THROTTLE_MS } from "./throttle";

type Options = {
  isAllowed: () => boolean;
  waitForIdle: () => Promise<void>;
  fire: () => void;
};

export function createForegroundWakeup(options: Options) {
  const throttle = createThrottle(FOREGROUND_THROTTLE_MS);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let generation = 0;
  function pause(): void {
    generation += 1;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }
  function request(): void {
    if (disposed || !options.isAllowed()) return;
    if (!throttle.tryRun()) {
      if (timer === null) {
        timer = setTimeout(() => { timer = null; request(); }, throttle.remaining());
      }
      return;
    }
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const current = ++generation;
    // Joining an older drain would lose this pull if its photo page already
    // ran. Wait for it to release the queue, then start one fresh pass.
    void options.waitForIdle().then(() => {
      if (!disposed && current === generation && options.isAllowed()) options.fire();
    }).catch(() => {
      // The shared runner reports its errors; a future runtime event can retry.
    });
  }
  return {
    request,
    pause,
    dispose(): void { disposed = true; pause(); },
  };
}
