import i18n from "@/i18n";

/** Read-only status polls may be retried; creating or completing jobs is never replayed here. */
export async function requestReceiverJson(base: string, secret: string, path: string, method = "GET", body?: object): Promise<unknown> {
  const attempts = method === "GET" ? 3 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await fetch(`${base}${path}`, {
      method, headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
    });
    const text = await response.text();
    if (!text.trim() && response.ok && attempt + 1 < attempts) {
      await new Promise<void>(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      continue;
    }
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { throw new Error(response.ok ? i18n.t("fusion.statusIncomplete") : i18n.t("fusion.httpError", { status: response.status })); }
    if (!response.ok) {
      const message = value && typeof value === "object" && "error" in value ? value.error : null;
      throw new Error(typeof message === "string" ? message : i18n.t("fusion.httpError", { status: response.status }));
    }
    return value;
  }
  throw new Error(i18n.t("fusion.statusMissing"));
}
