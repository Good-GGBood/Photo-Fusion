// SPDX-License-Identifier: GPL-3.0-or-later
// Event grouping is adapted from LibrePhotos (MIT). See FUSION-SOURCES.md.
export function emptyState() {
  return { version: 1, tagParents: {}, tagAliases: {}, fields: [], assetFields: {}, remote: { provider: 'librephotos', baseUrl: '' } };
}

export function hydrateState(value) {
  if (!value) return emptyState();
  if (value.version !== 1) throw new Error('图库扩展数据版本不受支持，请使用对应版本打开。');
  return { ...emptyState(), ...value, remote: value.remote?.provider === 'librephotos' ? value.remote : { provider: 'librephotos', baseUrl: '' } };
}

export function tagClosure(ids, parents) {
  const result = new Set();
  const pending = [...ids].map(Number);
  while (pending.length) {
    const id = pending.pop();
    if (!Number.isSafeInteger(id) || id <= 0 || result.has(id)) continue;
    result.add(id);
    pending.push(...(parents[id] || []).map(Number));
  }
  return [...result].sort((a, b) => a - b);
}

export function setParents(graph, child, parents) {
  child = Number(child);
  const unique = [...new Set(parents.map(Number))];
  if (!Number.isSafeInteger(child) || child <= 0 || unique.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('请选择有效的标签。');
  }
  if (unique.includes(child) || tagClosure(unique, graph).includes(child)) throw new Error('标签层级不能形成循环。');
  return { ...graph, [child]: unique };
}

export function validateFieldValue(field, value) {
  if (value === '' || value == null) return null;
  if (field.type === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error('请输入有效数字。');
    return number;
  }
  const text = String(value).trim();
  if (text.length > 4000) throw new Error('字段内容最长为 4000 个字符。');
  if (field.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text) {
      throw new Error('日期格式应为 YYYY-MM-DD。');
    }
  }
  return text;
}

// LibrePhotos _group_photos: sort by capture time and split at a configurable
// adjacent-photo time gap. Missing capture dates are excluded, not guessed.
export function groupEvents(assets, { gapHours = 36, minPhotos = 2 } = {}) {
  if (!(gapHours > 0 && gapHours <= 720) || !Number.isSafeInteger(minPhotos) || minPhotos < 2) throw new Error('事件参数无效。');
  const unique = new Map();
  for (const asset of assets) {
    const timestamp = Number(asset.taken_date);
    if (asset.taken_date != null && Number.isFinite(timestamp) && timestamp > 0) unique.set(asset.id, asset);
  }
  const sorted = [...unique.values()].sort((a, b) => Number(a.taken_date) - Number(b.taken_date) || a.id - b.id);
  const groups = [];
  for (const asset of sorted) {
    const last = groups.at(-1);
    if (!last || Number(asset.taken_date) - Number(last.at(-1).taken_date) >= gapHours * 3600) groups.push([asset]);
    else last.push(asset);
  }
  return groups.filter(group => group.length >= minPhotos).map(group => {
    const ids = group.map(asset => asset.id);
    const first = group[0];
    const places = [...new Set(group.map(asset => asset.geo_name).filter(Boolean))];
    const date = new Date(Number(first.taken_date) * 1000).toLocaleDateString('sv-SE');
    return {
      key: `gap:${gapHours}:first:${first.id}`,
      title: `${date}${places.length ? ` · ${places[0]}` : ' · 照片事件'}`,
      ids, start: first.taken_date, end: group.at(-1).taken_date, places, thumbnailUrl: first.thumbnailUrl,
    };
  });
}

export function normalizeServerUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { throw new Error('请输入完整的服务地址，例如 http://192.168.1.10:8000'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('服务地址必须使用 HTTP/HTTPS，且不能包含账号、查询参数或片段。');
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/api$/, '');
  return url.toString().replace(/\/+$/, '');
}
