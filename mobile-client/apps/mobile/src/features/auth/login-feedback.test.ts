import { ApiError } from "@librephotos/api-client";
import {
  NetworkTimeoutError,
  NetworkTransportError,
} from "@/sync/network-requests";
import { loginAddress, loginErrorKey } from "./login-feedback";

it.each([
  "http://127.0.0.1:8000",
  "http://127.8.1.1:8000",
  "http://localhost:8000",
  "http://[::1]:8000",
])("explains why the phone cannot use %s", (raw) => {
  expect(loginAddress(raw)).toEqual({ error: "fusion.loginLoopback" });
});
it.each([
  "192.168.137.1:8000",
  "http://192.168.137.1:8000/",
  "http：//192.168.137.1：8000/api/",
])("accepts a hotspot address without modifying credentials: %s", (raw) => {
  expect(loginAddress(raw)).toEqual({ url: "https://192.168.137.1:8000" });
});
it.each([
  "http://user:secret@192.168.137.1:8000",
  "http://192.168.137.1:8000/?token=x",
  "not an address",
])("rejects malformed or credential-bearing address %s", (raw) => {
  expect(loginAddress(raw)).toEqual({ error: "fusion.loginAddressInvalid" });
});
it("distinguishes rejected credentials, throttling, timeout, connection loss and unexpected errors", () => {
  expect(loginErrorKey(new ApiError(401, "login", "unauthorized"))).toBe(
    "fusion.loginCredentials",
  );
  expect(loginErrorKey(new ApiError(429, "login", "throttled"))).toBe(
    "fusion.loginRateLimited",
  );
  expect(loginErrorKey(new ApiError(503, "login", "busy"))).toBe(
    "fusion.loginServerBusy",
  );
  expect(loginErrorKey(new NetworkTimeoutError())).toBe("fusion.loginTimeout");
  expect(loginErrorKey(new NetworkTransportError())).toBe(
    "fusion.loginNetwork",
  );
  expect(loginErrorKey(new Error("secure storage failed"))).toBe(
    "login.failed",
  );
});
