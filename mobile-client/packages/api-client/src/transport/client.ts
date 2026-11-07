import { decodeJwtExp, isExpiryClose } from "./jwt";
import type {
  ApiClient,
  ApiClientConfig,
  RequestOptions,
  ResponseType,
  TokenSupplier,
} from "./types";

/**
 * Thrown for any non-ok HTTP response so callers/hooks can branch on status.
 *
 * `message` is an internal English string. Only `serverMessage` may be shown to
 * a user, and it is only set when the backend actually sent a readable error.
 * `serverCode` is the backend's machine-readable reason (`weak_password`,
 * `model_downloading`, ...): branch on it or on `status`, never on message text.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly endpoint: string;
  readonly body: unknown;
  readonly serverMessage: string | null;
  readonly serverCode: string | null;

  constructor(
    status: number,
    endpoint: string,
    message: string,
    body?: unknown,
    serverMessage: string | null = null,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.endpoint = endpoint;
    this.body = body;
    this.serverMessage = serverMessage;
    this.serverCode = extractServerCode(body);
  }
}

/** The entries of the backend's error envelope, `{"errors": [...]}`. */
function errorEntries(body: unknown): unknown[] {
  if (!body || typeof body !== "object" || !("errors" in body)) return [];
  const errors: unknown = body.errors;
  return Array.isArray(errors) ? errors : [];
}

/**
 * Pull a human readable message out of a DRF error body: the first
 * `errors[].message` (the backend's custom exception handler; in DEBUG it
 * appends a long auth help paragraph as a later entry, which is not for
 * users), else a string `detail`. Null when there is none.
 */
export function extractServerMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const detail = "detail" in body ? body.detail : undefined;
  for (const error of errorEntries(body)) {
    const message =
      typeof error === "object" && error !== null && "message" in error
        ? error.message
        : undefined;
    if (typeof message === "string" && message) return message;
  }
  return typeof detail === "string" && detail ? detail : null;
}

/**
 * The `code` of the first entry of a DRF error body (`{"errors": [{"field",
 * "message", "code"}]}`, see apps/backend/api/views/exception_handler.py).
 * Null when the body has none.
 */
export function extractServerCode(body: unknown): string | null {
  const [first] = errorEntries(body);
  const code =
    typeof first === "object" && first !== null && "code" in first
      ? first.code
      : undefined;
  if (typeof code === "string" && code) return code;
  // The desktop compatibility middleware exposes the same code directly.
  const flat = typeof body === "object" && body !== null && "code" in body ? body.code : null;
  return typeof flat === "string" && flat ? flat : null;
}

/**
 * The id of the job that made a job trigger fail because it is already queued
 * or running (a 409 with code `job_already_running`, whose entry carries the
 * job's `job_id`), so the caller can follow that job instead of reporting an
 * error. Null for any other failure.
 */
export function runningJobId(error: unknown): string | null {
  if (
    !(error instanceof ApiError) ||
    error.serverCode !== "job_already_running"
  )
    return null;
  const [first] = errorEntries(error.body);
  const jobId =
    typeof first === "object" && first !== null && "job_id" in first
      ? first.job_id
      : undefined;
  return typeof jobId === "string" && jobId ? jobId : null;
}

/**
 * A successful response's body, read the way `responseType` asks: "auto" picks
 * by Content-Type (JSON, a file as a Blob, else text).
 */
async function readBody(
  response: Response,
  responseType: ResponseType,
): Promise<unknown> {
  if (responseType === "blob") return response.blob();
  if (responseType === "text") return response.text();

  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return response.json();
  }
  if (
    contentType.includes("application/octet-stream") ||
    contentType.includes("application/zip") ||
    contentType.includes("application/x-zip-compressed")
  ) {
    return response.blob();
  }
  return response.text();
}

function isFormData(value: unknown): value is FormData {
  return typeof FormData !== "undefined" && value instanceof FormData;
}

/**
 * Build the injectable, React-free fetch transport with a single-flight refresh
 * interceptor. Adapted from apps/frontend `api_client/api.ts` and the original
 * React Native app's `api_client/api.ts`, unified so both platforms share one
 * implementation:
 *
 *  - a token about to expire is refreshed BEFORE the request (proactive), and
 *  - a 401 triggers ONE reactive refresh + retry (interceptor).
 *
 * Concurrent callers share one in-flight refresh (mutex) so a token stampede
 * doesn't fire N refreshes and blacklist each other.
 */
export function createApiClient(config: ApiClientConfig): ApiClient {
  // Look the global up per call, so a fetch stubbed after the client was built
  // (tests) is still the one that runs.
  const doFetch: typeof fetch =
    config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const tokens: TokenSupplier = config.tokens;

  const resolveRoot = (): string => {
    const base =
      typeof config.baseUrl === "function" ? config.baseUrl() : config.baseUrl;
    return `${base.replace(/\/+$/, "")}/api`;
  };

  let refreshInFlight: { root: string; refresh: string; promise: Promise<string | null> } | null = null;
  const changed = (endpoint: string) => new ApiError(409, endpoint, "Connection changed", { code: "auth_connection_changed" });
  const check = async (root: string, refresh: string | null, endpoint: string) => {
    if (resolveRoot() !== root || await tokens.getRefreshToken() !== refresh) throw changed(endpoint);
  };

  const refreshToken = async (root: string, refresh: string | null): Promise<string | null> => {
    if (!refresh) return null;
    if (refreshInFlight?.root === root && refreshInFlight.refresh === refresh) return refreshInFlight.promise;

    const promise = (async () => {
      await check(root, refresh, "/auth/token/refresh/");
      const res = await doFetch(`${root}/auth/token/refresh/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh }),
        ...(config.useCredentials ? { credentials: "include" } : {}),
      });
      // Transport/server failures say nothing about the credentials. Propagate
      // them so offline clients keep their session and durable queue. Only an
      // actual authentication rejection can trigger logout.
      await check(root, refresh, "/auth/token/refresh/");
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) {
        throw new ApiError(
          res.status,
          "/auth/token/refresh/",
          "Token refresh temporarily unavailable",
        );
      }
      const data: unknown = await res.json();
      const access =
        typeof data === "object" && data !== null && "access" in data
          ? data.access
          : undefined;
      if (typeof access !== "string" || !access)
        throw new Error("Token refresh response missing access token");
      await check(root, refresh, "/auth/token/refresh/");
      if (tokens.replaceAccessToken) {
        if (!await tokens.replaceAccessToken(refresh, access)) throw changed("/auth/token/refresh/");
      } else await tokens.setAccessToken(access);
      return access;
    })();
    const flight = { root, refresh, promise };
    refreshInFlight = flight;

    try {
      return await promise;
    } finally {
      if (refreshInFlight === flight) refreshInFlight = null;
    }
  };

  const authHeader = async (endpoint: string, root: string, refresh: string | null): Promise<string | null> => {
    // Never attach (or refresh) a token on the refresh endpoint itself.
    if (endpoint.includes("/auth/token/refresh/")) return null;
    const access = await tokens.getAccessToken();
    await check(root, refresh, endpoint);
    if (!access) return null;
    const exp = decodeJwtExp(access);
    if (exp !== null && isExpiryClose(exp)) {
      const refreshed = await refreshToken(root, refresh);
      return refreshed ?? access;
    }
    return access;
  };

  const request = async <T>(
    endpoint: string,
    requestOptions: RequestOptions = {},
  ): Promise<T> => {
    const { responseType = "auto", ...options } = requestOptions;
    const headers = new Headers(options.headers ?? {});
    const root = resolveRoot();
    const refresh = await tokens.getRefreshToken();

    const token = await authHeader(endpoint, root, refresh);
    if (token) headers.set("Authorization", `Bearer ${token}`);

    const rawBody = options.body;
    let body: BodyInit | undefined;
    if (rawBody === undefined || rawBody === null) {
      body = undefined;
    } else if (isFormData(rawBody)) {
      body = rawBody;
    } else if (typeof rawBody === "string") {
      body = rawBody;
      if (!headers.has("Content-Type"))
        headers.set("Content-Type", "application/json");
    } else {
      body = JSON.stringify(rawBody);
      if (!headers.has("Content-Type"))
        headers.set("Content-Type", "application/json");
    }

    const init: RequestInit = {
      ...options,
      headers,
      body,
      ...(config.useCredentials ? { credentials: "include" } : {}),
    };

    await check(root, refresh, endpoint);
    let response = await doFetch(`${root}${endpoint}`, init);
    await check(root, refresh, endpoint);

    // Reactive refresh + single retry on 401.
    if (response.status === 401 && !endpoint.includes("/auth/token/")) {
      const newToken = await refreshToken(root, refresh);
      if (newToken) {
        headers.set("Authorization", `Bearer ${newToken}`);
        await check(root, refresh, endpoint);
        response = await doFetch(`${root}${endpoint}`, {
          ...init,
          headers,
        });
        await check(root, refresh, endpoint);
      }
    }

    if (!response.ok) {
      let parsedBody: unknown;
      try {
        parsedBody = await response.clone().json();
      } catch {
        parsedBody = undefined;
      }
      await check(root, refresh, endpoint);
      if (response.status === 500)
        config.onServerError?.(endpoint, response.clone());
      if (response.status === 401) {
        if (config.onUnauthorized) {
          await config.onUnauthorized(endpoint, response.clone());
        } else if (!endpoint.includes("/auth/token/obtain/")) {
          await check(root, refresh, endpoint);
          const cleared = tokens.clearTokensForRefresh ? await tokens.clearTokensForRefresh(refresh) : (await tokens.clearTokens(), true);
          if (cleared && resolveRoot() === root && await tokens.getRefreshToken() === null) config.onAuthError?.();
        }
      }
      throw new ApiError(
        response.status,
        endpoint,
        `API error: ${response.status} ${response.statusText}`,
        parsedBody,
        // A 500 is an unhandled exception; whatever its body says is not for users.
        response.status === 500 ? null : extractServerMessage(parsedBody),
      );
    }

    const result = await readBody(response, responseType);
    await check(root, refresh, endpoint);
    // T is the caller's claim about the endpoint, not checked here: callers
    // validate with the endpoint's schema (see util/parse.ts). Leave T out (it
    // is then unknown) unless the caller deliberately trusts the endpoint.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the one unchecked boundary, see above
    return result as T;
  };

  return {
    request,
    get: <T>(endpoint: string) => request<T>(endpoint, { method: "GET" }),
    post: <T>(endpoint: string, data?: unknown) =>
      request<T>(endpoint, { method: "POST", body: data }),
    patch: <T>(endpoint: string, data?: unknown) =>
      request<T>(endpoint, { method: "PATCH", body: data }),
    delete: <T>(endpoint: string, data?: unknown) =>
      request<T>(endpoint, { method: "DELETE", body: data }),
    getBlob: (endpoint: string) =>
      request<Blob>(endpoint, { method: "GET", responseType: "blob" }),
    resolveBaseUrl: resolveRoot,
  };
}
