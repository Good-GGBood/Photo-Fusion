/** @jest-environment node */
import { createForegroundWakeup } from "../foreground";
import { createThrottle } from "../throttle";

const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(100_000); });
afterEach(() => { jest.useRealTimers(); });

it("coalesces rapid resumes into one trailing pull without another foreground event", async () => {
  const fire = jest.fn(), waitForIdle = jest.fn(async () => {});
  const wake = createForegroundWakeup({ isAllowed: () => true, fire, waitForIdle });
  wake.request(); await flush(); expect(fire).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1000); wake.request(); wake.request();
  jest.advanceTimersByTime(58_999); await flush(); expect(fire).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1); await flush(); expect(fire).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0); wake.dispose();
});

it("waits for an existing drain rather than joining its already-pulled snapshot", async () => {
  let release = () => {};
  const fire = jest.fn(); const idle = new Promise<void>(resolve => { release = resolve; });
  const wake = createForegroundWakeup({ isAllowed: () => true, fire, waitForIdle: () => idle });
  wake.request(); await flush(); expect(fire).not.toHaveBeenCalled();
  jest.advanceTimersByTime(60_000); wake.request();
  release(); await flush(); expect(fire).toHaveBeenCalledTimes(1); wake.dispose();
});

it("disposal rejects an idle waiter and clears the later timer", async () => {
  let release = () => {};
  const fire = jest.fn(); const idle = new Promise<void>(resolve => { release = resolve; });
  const wake = createForegroundWakeup({ isAllowed: () => true, fire, waitForIdle: () => idle });
  wake.request(); wake.request(); expect(jest.getTimerCount()).toBe(1);
  wake.dispose(); release(); jest.advanceTimersByTime(60_000); await flush(); expect(fire).not.toHaveBeenCalled(); expect(jest.getTimerCount()).toBe(0);
});

it("does not run a delayed pull while backgrounded, offline or a different session", async () => {
  let allowed = true; const fire = jest.fn();
  const wake = createForegroundWakeup({ isAllowed: () => allowed, fire, waitForIdle: async () => {} });
  wake.request(); await flush(); wake.request(); allowed = false; wake.pause();
  jest.advanceTimersByTime(60_000); await flush(); expect(fire).toHaveBeenCalledTimes(1);
  wake.request(); expect(jest.getTimerCount()).toBe(0);
  allowed = true; wake.request(); await flush(); expect(fire).toHaveBeenCalledTimes(2); wake.dispose();
});

it("rechecks the session after an asynchronous idle wait", async () => {
  let allowed = true, release = () => {}; const fire = jest.fn();
  const idle = new Promise<void>(resolve => { release = resolve; });
  const wake = createForegroundWakeup({ isAllowed: () => allowed, fire, waitForIdle: () => idle });
  wake.request(); allowed = false; release(); await flush(); expect(fire).not.toHaveBeenCalled(); wake.dispose();
});

it("a backwards wall-clock adjustment does not strand the throttle for an hour", () => {
  const throttle = createThrottle(60_000); expect(throttle.tryRun(100_000)).toBe(true);
  expect(throttle.remaining(101_000)).toBe(59_000); expect(throttle.remaining(10_000)).toBe(0); expect(throttle.tryRun(10_000)).toBe(true);
});
