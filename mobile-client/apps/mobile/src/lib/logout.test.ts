import { logoutSession } from "./logout";

jest.mock("@/sync/orchestrator", () => ({ cancelSync: jest.fn() }));

it("clears the local session and leaves the new session untouched even if old server revocation never settles", async () => {
  let access: string | null = "old-access", refresh: string | null = "old-refresh";
  const signOut = jest.fn(), cancel = jest.fn(), clearCache = jest.fn();
  let entered: () => void = () => {};
  const started = new Promise<void>(resolve => { entered = resolve; });
  const fetched: string[] = [];
  await logoutSession({ base: "http://old-computer", tokens: {
    getAccessToken: () => access, getRefreshToken: () => refresh, setAccessToken: value => { access = value; },
    clearTokens: () => { access = null; refresh = null; },
  }, signOut, cancel, clearCache, fetch: async (input, init) => {
    fetched.push(String(input)); expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer old-access");
    expect(JSON.parse(String(init?.body))).toEqual({ refresh: "old-refresh" }); entered(); return new Promise<Response>(() => {});
  } });
  expect(signOut).toHaveBeenCalledTimes(1); expect(cancel).toHaveBeenCalledTimes(1); expect(clearCache).toHaveBeenCalledTimes(1);
  expect(access).toBeNull(); expect(refresh).toBeNull();
  access = "new-access"; refresh = "new-refresh"; await started;
  expect(fetched).toEqual(["http://old-computer/api/auth/token/blacklist/"]); expect(access).toBe("new-access"); expect(refresh).toBe("new-refresh");
});
