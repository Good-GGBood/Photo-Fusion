export function errorMessage(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    const message = value.message ?? value.error;
    if (typeof message === 'string') return message;
  }
  return '这条记录没有可读的文字说明。';
}
export function errorPage(job, offset) {
  const raw = Array.isArray(job?.result?.errors) ? job.result.errors : [];
  const info = job?.fusion_job?.errors_page;
  const paged = info && info.limit > 0;
  return {
    rows: raw.slice(paged ? 0 : offset, paged ? 25 : offset + 25),
    next: paged ? info.next_offset : offset + 25 < raw.length ? offset + 25 : null,
    count: job?.fusion_job?.error_count ?? job?.result?.error_count ?? raw.length,
  };
}


const FINAL_JOB_STATES = new Set(['done', 'failed', 'cancelled']);
function finalJob(job) {
  const state=job?.fusion_job?.state??job?.fusion_job?.phase;
  return job&&(job.finished===true||job.failed===true||job.cancelled===true||FINAL_JOB_STATES.has(state));
}
export function preserveTerminalJobs(previous, incoming) {
  const prior = new Map((Array.isArray(previous) ? previous : []).map(job => [String(job.id), job]));
  return (Array.isArray(incoming) ? incoming : []).map(job => {
    const old = prior.get(String(job.id));
    const sameTask=old&&old.job_id===job.job_id;
    return sameTask&&finalJob(old)&&!finalJob(job) ? old : job;
  });
}
