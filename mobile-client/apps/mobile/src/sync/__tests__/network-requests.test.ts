/** @jest-environment node */
import {
  NetworkRequests,
  NetworkTimeoutError,
  NetworkUnavailableError,
} from "../network-requests";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("aborts the native signal and releases a request even if native cancellation never settles", async () => {
  const requests = new NetworkRequests();
  let nativeSignal: AbortSignal | undefined;
  const pending = requests.run(({ signal }) => {
    nativeSignal = signal;
    return new Promise<never>(() => {});
  });
  const result = expect(pending).rejects.toBeInstanceOf(NetworkTimeoutError);
  await jest.advanceTimersByTimeAsync(30_000);
  await result;
  expect(nativeSignal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it("disconnect aborts concurrent requests and refuses new work until a known connection returns", async () => {
  const requests = new NetworkRequests();
  const signals: AbortSignal[] = [];
  const action = ({ signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    return new Promise<never>(() => {});
  };
  const a = requests.run(action);
  const b = requests.run(action);
  const result = Promise.all([
    expect(a).rejects.toBeInstanceOf(NetworkUnavailableError),
    expect(b).rejects.toBeInstanceOf(NetworkUnavailableError),
  ]);
  requests.setConnected(false);
  await result;
  await expect(requests.run(action)).rejects.toBeInstanceOf(
    NetworkUnavailableError,
  );
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  requests.setConnected(undefined);
  expect(requests.isOffline()).toBe(true);
  requests.setConnected(true);
  await expect(requests.run(async () => "LAN server reachable")).resolves.toBe(
    "LAN server reachable",
  );
  expect(jest.getTimerCount()).toBe(0);
});

it("an advancing upload renews the idle deadline, while repeated progress does not do so automatically", async () => {
  const requests = new NetworkRequests();
  let touch = () => {};
  const pending = requests.run(
    (scope) => {
      touch = scope.touch;
      return new Promise<never>(() => {});
    },
    { timeoutMs: 60_000 },
  );
  const result = expect(pending).rejects.toBeInstanceOf(NetworkTimeoutError);
  await jest.advanceTimersByTimeAsync(59_000);
  touch();
  await jest.advanceTimersByTimeAsync(59_000);
  expect(jest.getTimerCount()).toBe(1);
  await jest.advanceTimersByTimeAsync(1_000);
  await result;
  touch();
  expect(jest.getTimerCount()).toBe(0);
});

it("caller cancellation releases a native task promptly and does not cancel the next request", async () => {
  const requests = new NetworkRequests();
  const controller = new AbortController();
  let nativeSignal: AbortSignal | undefined;
  const pending = requests.run(
    ({ signal }) => {
      nativeSignal = signal;
      return new Promise<never>(() => {});
    },
    { signal: controller.signal },
  );
  const result = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await result;
  expect(nativeSignal?.aborted).toBe(true);
  await expect(requests.run(async () => 42)).resolves.toBe(42);
  expect(jest.getTimerCount()).toBe(0);
});

it("an already cancelled operation never starts and a completed operation removes its listener", async () => {
  const requests = new NetworkRequests();
  const controller = new AbortController();
  const action = jest.fn(async () => "ok");
  const remove = jest.spyOn(controller.signal, "removeEventListener");
  await expect(
    requests.run(action, { signal: controller.signal }),
  ).resolves.toBe("ok");
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  controller.abort();
  await expect(
    requests.run(action, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(action).toHaveBeenCalledTimes(1);
});

it("a late native success cannot turn a timed-out mutation into a success or retry it implicitly", async () => {
  const requests = new NetworkRequests();
  let complete = () => {};
  const action = jest.fn(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  const pending = requests.run(action);
  const result = expect(pending).rejects.toBeInstanceOf(NetworkTimeoutError);
  await jest.advanceTimersByTimeAsync(30_000);
  await result;
  complete();
  await Promise.resolve();
  expect(action).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it("forgetting a signed-out session allows the login form to probe a new connection", async () => {
  const requests = new NetworkRequests();
  requests.setConnected(false);
  requests.forgetConnection();
  await expect(requests.run(async () => "login")).resolves.toBe("login");
});
