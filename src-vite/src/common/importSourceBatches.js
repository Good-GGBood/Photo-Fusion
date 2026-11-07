// Keep potential Live/RAW/sidecar families together in bounded native staging.
// Relative source folders also stay distinct when flat names could mispair.
export function importSourceBatches(files, limit = 128) {
  const groups = new Map();
  for (const file of files) {
    const name = String(file.name || '');
    const relative = String(file.webkitRelativePath || name).replaceAll('\\', '/');
    const parent = relative.slice(0, Math.max(0, relative.lastIndexOf('/'))).toLowerCase();
    const stem = name.toLowerCase().replace(/\.(xmp|aae)$/, '').replace(/\.[^.]+$/, '').replace(/_hevc$/, '');
    const key = `${parent}/${stem}`;
    if (!groups.has(key)) groups.set(key, { parent, stem, files: [], names: new Set() });
    const group = groups.get(key), normalized = name.toLowerCase();
    if (group.names.has(normalized)) throw new Error(`拖入内容中有无法区分来源的同名文件：${name}，请分批导入。`);
    group.names.add(normalized); group.files.push(file);
  }
  const batches = []; let batch = [], names = new Set(), stems = new Set();
  for (const group of groups.values()) {
    if (group.files.length > limit) throw new Error(`同名配套文件过多：${group.files[0].name}，请先整理后导入。`);
    if (batch.length && (batch.length + group.files.length > limit || stems.has(group.stem) || [...group.names].some(n => names.has(n)))) {
      batches.push(batch); batch = []; names = new Set(); stems = new Set();
    }
    batch.push(...group.files); for (const name of group.names) names.add(name); stems.add(group.stem);
  }
  if (batch.length) batches.push(batch);
  return batches;
}
