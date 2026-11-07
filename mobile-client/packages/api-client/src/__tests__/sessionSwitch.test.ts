import { describe, expect, it, vi } from "vitest";
import { createApiClient } from "../transport/client";

function response(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } }); }

describe("in-flight authentication belongs to its original connection", () => {
  it("does not restore old access or retry a request after logout and a new login", async () => {
    let access = "old-access", refresh: string | null = "old-refresh";
    let finish: (value: Response) => void = () => {};
    let entered: () => void = () => {};
    const started = new Promise<void>(resolve => { entered = resolve; });
    const oldResponse = new Promise<Response>(resolve => { finish = resolve; });
    const fetched: string[] = [];
    const authError = vi.fn<() => void>();
    const client = createApiClient({ baseUrl: "http://one", tokens: {
      getAccessToken: () => access, getRefreshToken: () => refresh,
      setAccessToken: value => { access = value; }, clearTokens: () => { access = ""; refresh = null; },
      replaceAccessToken: (expected, value) => { if (refresh !== expected) return false; access = value; return true; },
    }, onAuthError: authError, fetch: async input => {
      fetched.push(String(input));
      if (String(input).includes("/refresh/")) { entered(); return oldResponse; }
      return response({}, 401);
    } });
    const pending = client.get("/photos/");
    const rejected = expect(pending).rejects.toMatchObject({ status: 409, serverCode: "auth_connection_changed" });
    await started; access = "new-access"; refresh = "new-refresh"; finish(response({ access: "stale-refresh-result" }));
    await rejected; expect(access).toBe("new-access"); expect(refresh).toBe("new-refresh"); expect(authError).not.toHaveBeenCalled();
    expect(fetched).toEqual(["http://one/api/photos/", "http://one/api/auth/token/refresh/"]);
  });
  it("pins the request destination and rejects a late response when the computer changes", async () => {
    let base = "http://one";
    let finish: (value: Response) => void = () => {};
    let entered: () => void = () => {};
    const started = new Promise<void>(resolve => { entered = resolve; });
    const reply = new Promise<Response>(resolve => { finish = resolve; });
    const clear = vi.fn<() => void>();
    const client = createApiClient({ baseUrl: () => base, tokens: { getAccessToken: () => "old", getRefreshToken: () => "refresh", setAccessToken: () => {}, clearTokens: clear }, fetch: async input => { expect(String(input)).toBe("http://one/api/photos/"); entered(); return reply; } });
    const pending = client.get("/photos/"); const rejected = expect(pending).rejects.toMatchObject({ status: 409 });
    await started; base = "http://two"; finish(response({}, 401)); await rejected; expect(clear).not.toHaveBeenCalled();
  });
});
