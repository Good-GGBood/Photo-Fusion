import { ApiError } from "@librephotos/api-client";
import {
  isNetworkInterruption,
  NetworkTimeoutError,
} from "@/sync/network-requests";
import { normalizeServerUrl } from "@/stores/settings";

export function loginErrorKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403)
      return "fusion.loginCredentials";
    if (error.status === 429) return "fusion.loginRateLimited";
    if (error.status >= 500) return "fusion.loginServerBusy";
  }
  if (error instanceof NetworkTimeoutError) return "fusion.loginTimeout";
  if (isNetworkInterruption(error) || error instanceof TypeError)
    return "fusion.loginNetwork";
  return "login.failed";
}

export function loginAddress(raw: string): { url: string } | { error: string } {
  let value = raw.trim().replace(/：/g, ":");
  // Upgrade old saved addresses before any request. Never try plaintext first.
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value))
    value = `https://${value}`;
  try {
    const parsed = new URL(normalizeServerUrl(value));
    if (
      !/^https?:$/.test(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      !parsed.hostname ||
      !["", "/", "/api", "/api/"].includes(parsed.pathname)
    )
      return { error: "fusion.loginAddressInvalid" };
    if (
      /^(127\.|0\.0\.0\.0$|localhost$|\[?::1\]?$|\[?::\]?$)/i.test(
        parsed.hostname,
      ) ||
      parsed.hostname.toLowerCase().endsWith(".localhost")
    )
      return { error: "fusion.loginLoopback" };
    parsed.protocol = "https:";
    if (!parsed.port && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(parsed.hostname)) parsed.port="8000";
    return { url: parsed.origin };
  } catch {
    return { error: "fusion.loginAddressInvalid" };
  }
}
