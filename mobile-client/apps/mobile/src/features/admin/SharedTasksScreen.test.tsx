import { act, fireEvent, waitFor } from "@testing-library/react-native";
import { SharedTasksScreen } from "./SharedTasksScreen";
import { JobDetails } from "./JobDetails";
import { renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import i18n, { changeAppLanguage } from "@/i18n";

function job(id = 1, offset = 0) {
  return {
    id, job_id: `same-task-${id}`, queued_at: "2026-10-29T00:00:00Z", started_at: null, finished_at: null,
    finished: true, failed: false, cancelled: false, job_type: 900, job_type_str: "Photo Fusion Shared Index",
    started_by: { id: 1, username: "computer", first_name: "", last_name: "" }, progress_current: 50, progress_target: 50,
    result: { error_count: 26, errors: Array.from({ length: offset ? 1 : 25 }, (_, n) => ({ message: `错误-${offset + n}`, source_key: "do-not-display-this-source" })) },
    fusion_job: {
      kind: "semantic", state: "done", phase: "done", planning: false, library_name: "图库一", detail: null, error_count: 26,
      errors_page: { offset, limit: 25, returned: offset ? 1 : 25, total: 26, has_more: !offset, next_offset: offset ? null : 25 },
    },
  };
}
beforeEach(() => { globalThis.__mockNetworkConnected = true; });
afterEach(async () => { globalThis.__mockNetworkConnected = true; await act(() => changeAppLanguage("en")); });

it("reads summary pages under one anchor, opens bounded errors, and returns to the latest task list on refresh", async () => {
  const paths: string[] = [];
  const client = makeMockClient(async url => {
    const parsed = new URL(url); paths.push(parsed.pathname + parsed.search);
    if (parsed.pathname === "/api/jobs/1/") return jsonResponse(job(1, Number(parsed.searchParams.get("errors_offset"))));
    const second = parsed.searchParams.get("page") === "2";
    return jsonResponse({ count: 21, fusion_task_anchor: 21, next: second ? null : "?page=2", previous: second ? "?page=1" : null, results: [{ ...job(second ? 1 : 21), result: { error_count: 26, errors: [] } }] });
  });
  const ui = renderWithProviders(<SharedTasksScreen />, client);
  await waitFor(() => expect(ui.getByTestId("job-21")).toBeTruthy());
  fireEvent.press(ui.getByTestId("admin-next"));
  await waitFor(() => expect(ui.getByTestId("job-1")).toBeTruthy());
  expect(paths).toContain("/api/jobs/?page=2&page_size=20&errors_limit=0&task_anchor=21");
  fireEvent.press(ui.getByTestId("job-1"));
  await waitFor(() => expect(ui.getByTestId("job-error-0")).toHaveTextContent("错误-0"));
  expect(ui.getByTestId("job-details-title")).toHaveTextContent(i18n.t("fusion.tasks.kinds.semantic"));
  expect(ui.queryByText("do-not-display-this-source")).toBeNull();
  fireEvent.press(ui.getByTestId("job-errors-next"));
  await waitFor(() => expect(ui.getByTestId("job-error-25")).toHaveTextContent("错误-25"));
  expect(ui.queryByTestId("job-error-0")).toBeNull();
  expect(ui.getByTestId("job-errors-next")).toBeDisabled();
  fireEvent.press(ui.getByTestId("job-errors-previous"));
  await waitFor(() => expect(ui.getByTestId("job-error-0")).toHaveTextContent("错误-0"));
  fireEvent.press(ui.getByTestId("job-details-close"));
  expect(ui.queryByTestId("job-details-title")).toBeNull();
  fireEvent.press(ui.getByTestId("admin-refresh"));
  await waitFor(() => expect(ui.getByTestId("job-21")).toBeTruthy());
  expect(paths.at(-1)).toBe("/api/jobs/?page=1&page_size=20&errors_limit=0");
  expect(paths.filter(path => path.includes("/jobs/1/"))).toEqual(expect.arrayContaining([
    "/api/jobs/1/?errors_limit=25&errors_offset=0", "/api/jobs/1/?errors_limit=25&errors_offset=25",
  ]));
});

it.each(["en", "zh-Hans"])("bounds legacy full error arrays and localizes task controls in %s", async language => {
  await act(() => changeAppLanguage(language));
  const { fusion_job: _removed, ...legacy } = job();
  const errors = Array.from({ length: 26 }, (_, n) => `legacy-${n}`);
  const client = makeMockClient(async () => jsonResponse({ ...legacy, result: { error_count: 26, errors } }));
  const ui = renderWithProviders(<JobDetails id={1} onClose={() => {}} />, client);
  await waitFor(() => expect(ui.getByTestId("job-error-0")).toHaveTextContent("legacy-0"));
  expect(ui.queryByTestId("job-error-25")).toBeNull();
  expect(ui.getByText(i18n.t("fusion.tasks.details"))).toBeTruthy();
  fireEvent.press(ui.getByTestId("job-errors-next"));
  await waitFor(() => expect(ui.getByTestId("job-error-25")).toHaveTextContent("legacy-25"));
  expect(ui.getByTestId("job-errors-next")).toBeDisabled();
});

it("late details for a closed task cannot replace a different task's current details", async () => {
  let finish: (response: Response) => void = () => { throw new Error("first detail not started"); };
  const client = makeMockClient(async url => {
    if (new URL(url).pathname === "/api/jobs/1/") return new Promise<Response>(resolve => { finish = resolve; });
    if (new URL(url).pathname === "/api/jobs/2/") return jsonResponse(job(2));
    return jsonResponse({ count: 2, next: null, previous: null, results: [job(1), job(2)] });
  });
  const ui = renderWithProviders(<SharedTasksScreen />, client);
  await waitFor(() => expect(ui.getByTestId("job-1")).toBeTruthy());
  fireEvent.press(ui.getByTestId("job-1"));
  await waitFor(() => expect(ui.getByTestId("job-details-loading")).toBeTruthy());
  fireEvent.press(ui.getByTestId("job-details-close"));
  fireEvent.press(ui.getByTestId("job-2"));
  await waitFor(() => expect(ui.getByText(/same-task-2/)).toBeTruthy());
  await act(async () => { finish(jsonResponse(job(1))); });
  expect(ui.queryByText(/same-task-1/)).toBeNull();
  expect(ui.getByText(/same-task-2/)).toBeTruthy();
});
