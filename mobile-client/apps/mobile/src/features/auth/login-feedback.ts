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
  // A bare private IPv4 is the desktop LAN service, which uses HTTP by default.
  if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value))
    value = `http://${value}`;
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
    return { url: parsed.origin };
  } catch {
    return { error: "fusion.loginAddressInvalid" };
  }
}
