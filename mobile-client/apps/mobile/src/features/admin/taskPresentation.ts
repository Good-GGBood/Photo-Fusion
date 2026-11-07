import type { Job } from "@librephotos/api-client";
import type { TFunction } from "i18next";

const KINDS: Record<number, string> = { 900: "semantic", 901: "faces", 902: "sharing_media", 903: "media_metadata", 904: "scenes" };
export function taskTitle(job: Job, t: TFunction): string {
  const kind = KINDS[job.job_type];
  return kind ? t(`fusion.tasks.kinds.${kind}`) : job.job_type_str;
}
export function taskPhase(job: Job, t: TFunction): string {
  if (job.fusion_job) return t(`fusion.tasks.phases.${job.fusion_job.phase}`);
  return t(`admin.${job.failed ? "failed" : job.cancelled ? "cancelled" : job.finished ? "finished" : job.started_at ? "running" : "queued"}`);
}
export function taskErrorCount(job: Job): number {
  const count = job.fusion_job?.error_count ?? job.result?.error_count;
  return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : 0;
}
export function errorMessage(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value && typeof value === "object") {
    const message = "message" in value ? value.message : "error" in value ? value.error : null;
    if (typeof message === "string") return message;
  }
  return fallback;
}
