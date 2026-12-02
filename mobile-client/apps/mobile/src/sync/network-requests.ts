/**
 * Bound native network waits without racing a second copy of a mutation.
 * SDK 57 installs expo/fetch, which can resolve before its response body has
 * finished. Keep metadata bodies inside the same deadline/abort scope. Expo
 * file upload tasks use cancelAsync instead.
 */
export const API_TIMEOUT_MS = 30_000;
export const UPLOAD_IDLE_TIMEOUT_MS = 60_000;

/** A native fetch transport failure, distinct from an HTTP or application error. */
export class NetworkTransportError extends Error {
  constructor() {
    super("Network connection failed; queued changes are retained");
    this.name = "NetworkTransportError";
  }
}

export function isNetworkInterruption(error: unknown): boolean {
  return (
    error instanceof NetworkTransportError ||
    error instanceof NetworkUnavailableError ||
    error instanceof NetworkTimeoutError
  );
}

export class NetworkUnavailableError extends Error {
  constructor() {
    super("Network connection lost; queued changes are retained");
    this.name = "NetworkUnavailableError";
  }
}

export class NetworkTimeoutError extends Error {
  constructor() {
    super("Network request timed out; queued changes are retained");
    this.name = "NetworkTimeoutError";
  }
}

function cancelledError(): Error {
  const error = new Error("Network request cancelled");
  error.name = "AbortError";
  return error;
}

type Scope = {
  signal: AbortSignal;
  isActive: () => boolean;
  /** Reset an inactivity deadline only when actual bytes advance. */
  touch: () => void;
};

export class NetworkRequests {
  private connected: boolean | undefined;
  private pending = new Set<() => void>();

  isOffline(): boolean {
    return this.connected === false;
  }

  forgetConnection(): void {
    this.connected = undefined;
  }
  /** Signing out cancels old traffic without pretending the LAN is offline. */
  cancelPending(): void {
    for (const stop of this.pending) stop();
  }

  setConnected(connected: boolean | null | undefined): void {
    // Internet reachability is deliberately irrelevant to a LAN server.
    if (typeof connected !== "boolean") return;
    this.connected = connected;
    if (!connected) for (const stop of this.pending) stop();
  }

  async run<T>(
    action: (scope: Scope) => Promise<T>,
    {
      signal,
      timeoutMs = API_TIMEOUT_MS,
    }: { signal?: AbortSignal | null; timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.isOffline()) throw new NetworkUnavailableError();
    if (signal?.aborted) throw cancelledError();
    const controller = new AbortController();
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let rejectWait: (error: Error) => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      rejectWait = reject;
    });
    const stop = (error: Error) => {
      if (!active) return;
      active = false;
      // Reject before aborting: some native implementations reject synchronously.
      rejectWait(error);
      controller.abort();
    };
    const offline = () => stop(new NetworkUnavailableError());
    const abort = () => stop(cancelledError());
    const touch = () => {
      if (!active) return;
      clearTimeout(timer);
      timer = setTimeout(() => stop(new NetworkTimeoutError()), timeoutMs);
    };
    this.pending.add(offline);
    signal?.addEventListener("abort", abort, { once: true });
    touch();
    try {
      return await Promise.race([
        action({ signal: controller.signal, touch, isActive: () => active }),
        interrupted,
      ]);
    } finally {
      active = false;
      clearTimeout(timer);
      this.pending.delete(offline);
      signal?.removeEventListener("abort", abort);
    }
  }
}

export const networkRequests = new NetworkRequests();

/** No automatic mutation retry here: the durable outbox owns that decision. */
export const networkFetch: typeof fetch = (input, init) =>
  networkRequests.run(
    async ({ signal }) => {
      try {
        const response = await globalThis.fetch(input, { ...init, signal });
        const bytes = await response.arrayBuffer().catch((error: unknown) => {
          // SDK 57's didFailWithError body event throws a plain Error, unlike
          // the FetchError used before response headers arrive.
          if (!signal.aborted) throw new NetworkTransportError();
          throw error;
        });
        const buffered = new Response(
          [204, 205, 304].includes(response.status) ? null : bytes,
          {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          },
        );
        Object.defineProperty(buffered, "url", { value: response.url });
        Object.defineProperty(buffered, "redirected", {
          value: response.redirected,
        });
        return buffered;
      } catch (error) {
        // RN rejects TypeError; the pinned Expo FetchError extends Error and
        // prefixes native errors with "fetch failed: " (including Java socket errors).
        // Do not classify an HTTP rejection or a cancelled session as transport loss.
        if (
          !signal.aborted &&
          (error instanceof TypeError ||
            (error instanceof Error &&
              error.message.startsWith("fetch failed: ")))
        )
          throw new NetworkTransportError();
        throw error;
      }
    },
    {
      signal:
        init?.signal ?? (input instanceof Request ? input.signal : undefined),
    },
  );
