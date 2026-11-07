import { describe, expect, it } from "vitest";
import { fetchJob, fetchJobs } from "../endpoints";
import { jobErrorsQueryOptions, jobKeys, jobsQueryOptions } from "../hooks";
import { JobDetail } from "../schemas";
import { fakeServer } from "./harness";

const job = {
  id: 7, job_id: "same-uuid", queued_at: "2026-10-29T00:00:00Z", started_at: null, finished_at: null,
  finished: false, failed: false, cancelled: false, job_type: 900, job_type_str: "Shared AI",
  started_by: { id: 1, username: "computer", first_name: "", last_name: "" }, progress_current: 1, progress_target: 3,
  result: { errors: [{ message: "one" }], error_count: 30 },
};
const info = {
  kind: "semantic", state: "pending", phase: "waiting", planning: false, library_name: "图库一", detail: "waiting for computer",
  error_count: 30, errors_page: { offset: 0, limit: 25, returned: 1, total: 30, has_more: true, next_offset: 25 },
};
describe("bounded shared task history", () => {
  it("retains additive history metadata and keeps older servers compatible", () => {
    expect(JobDetail.parse({ ...job, fusion_job: info }).fusion_job).toEqual(info);
    expect(JobDetail.parse(job).fusion_job).toBeUndefined();
    expect(JobDetail.parse({ ...job, fusion_job: { ...info, phase: "future-state" } }).fusion_job).toBeUndefined();
    expect(() => JobDetail.parse({ ...job, id: "invalid", fusion_job: info })).toThrow();
  });
  it("requests summary-only anchored lists and bounded error detail without changing default URLs", async () => {
    const page = fakeServer({ count: 1, results: [{ ...job, fusion_job: info }], next: null, previous: null, fusion_task_anchor: 9 });
    expect((await fetchJobs(page.client, 2, 20, { errorsLimit: 0, taskAnchor: 9 })).fusion_task_anchor).toBe(9);
    expect(page.requests[0]?.url).toBe("https://demo.example.com/api/jobs/?page=2&page_size=20&errors_limit=0&task_anchor=9");
    const detail = fakeServer({ ...job, fusion_job: info });
    await fetchJob(detail.client, 7, { errorsLimit: 25, errorsOffset: 25 });
    await fetchJob(detail.client, 7);
    expect(detail.requests.map(request => request.url)).toEqual([
      "https://demo.example.com/api/jobs/7/?errors_limit=25&errors_offset=25", "https://demo.example.com/api/jobs/7/",
    ]);
  });
  it("isolates list anchors/error pages and nests error keys under detail invalidation", () => {
    const { client } = fakeServer(job);
    expect(jobsQueryOptions(client, { page: 2, errorsLimit: 0, taskAnchor: 9 }).queryKey).toEqual(jobKeys.list({ page: 2, pageSize: 20, errorsLimit: 0, taskAnchor: 9 }));
    const first = jobErrorsQueryOptions(client, 7, 0), next = jobErrorsQueryOptions(client, 7, 25);
    expect(first.queryKey).not.toEqual(next.queryKey);
    expect(first.queryKey.slice(0, 3)).toEqual(jobKeys.detail(7));
    expect(first.staleTime).toBe(0);
    expect(jobErrorsQueryOptions(client, 7, 0, false).enabled).toBe(false);
  });
});
