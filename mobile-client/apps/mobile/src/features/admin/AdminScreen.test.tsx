import { fireEvent, waitFor } from "@testing-library/react-native";
import { AdminScreen } from "./AdminScreen";
import {
  renderWithProviders,
  makeMockClient,
  jsonResponse,
} from "@/test/test-utils";

const JOB = {
  job_id: "abc",
  queued_at: "2024-01-01T00:00:00Z",
  started_at: "2024-01-01T00:01:00Z",
  finished_at: null,
  finished: false,
  failed: false,
  cancelled: false,
  job_type: 1,
  job_type_str: "Shared computer analysis",
  started_by: { id: 1, username: "desktop", first_name: "", last_name: "" },
  progress_current: 5,
  progress_target: 10,
  id: 99,
};
beforeEach(() => {
  globalThis.__mockNetworkConnected = true;
});

it("reads the shared computer job list without legacy worker or scan requests", async () => {
  const requests: { url: string; method: string }[] = [];
  const client = makeMockClient(async (url, init) => {
    requests.push({ url, method: init?.method ?? "GET" });
    return url.includes("/jobs/")
      ? jsonResponse({ count: 1, next: null, previous: null, results: [JOB] })
      : jsonResponse({}, 404);
  });
  const ui = renderWithProviders(<AdminScreen />, client);
  await waitFor(() => expect(ui.getByTestId("job-99")).toBeTruthy());
  expect(ui.queryByTestId("worker-indicator")).toBeNull();
  expect(ui.queryByTestId("admin-scan")).toBeNull();
  expect(ui.queryByTestId("admin-full-scan")).toBeNull();
  expect(ui.getByTestId("admin-desktop-managed").props.children).toContain(
    "Smart library",
  );
  expect(
    requests.every((r) => r.method === "GET" && r.url.includes("/jobs/")),
  ).toBe(true);
});

it("refreshes the scoped read-only job list", async () => {
  let reads = 0;
  const client = makeMockClient(async () => {
    reads++;
    return jsonResponse({
      count: 1,
      next: null,
      previous: null,
      results: [JOB],
    });
  });
  const ui = renderWithProviders(<AdminScreen />, client);
  await waitFor(() => expect(ui.getByTestId("job-99")).toBeTruthy());
  const before = reads;
  fireEvent.press(ui.getByTestId("admin-refresh"));
  await waitFor(() => expect(reads).toBeGreaterThan(before));
});

it("shows a failed computer read with a retry action rather than an idle worker status", async () => {
  const client = makeMockClient(async () =>
    jsonResponse({ detail: "unavailable" }, 503),
  );
  const ui = renderWithProviders(<AdminScreen />, client);
  await waitFor(() => expect(ui.getByTestId("admin-read-error")).toBeTruthy());
  expect(ui.getByTestId("admin-refresh")).toBeTruthy();
  expect(ui.queryByTestId("worker-indicator")).toBeNull();
});
