export const busyDownloadStates = new Set(['checking', 'downloading', 'retrying', 'verifying', 'installing', 'pausing']);
const states = new Set(['idle', 'paused', 'failed', 'complete', ...busyDownloadStates]);
const integer = value => Number.isSafeInteger(value) && value >= 0;

export function downloadSnapshot(value) {
  if (!value || !states.has(value.state) || !integer(value.downloadId)
    || !integer(value.downloadedBytes) || !integer(value.totalBytes)
    || !integer(value.progress) || value.progress > 100
    || typeof value.file !== 'string' || value.file.length > 100
    || (value.error !== null && value.error !== undefined && typeof value.error !== 'string')) return null;
  return { ...value, error: value.error || null };
}

export function applyModelSnapshot(previous, value) {
  const download = downloadSnapshot(value?.download);
  if (!download || ![0, 1].includes(value.activeModel) || typeof value.multilingualAvailable !== 'boolean') return previous;
  if (previous && download.downloadId < previous.download.downloadId) return previous;
  return { activeModel: value.activeModel, multilingualAvailable: value.multilingualAvailable, download };
}
