// Contracts adapted from the pinned MIT LibrePhotos packages/api-client.
// Keep both 1.4 grouped search and semantic flat search responses usable.
export function photoKey(photo) { return String(photo?.image_hash || ''); }
export function uniquePhotos(photos = []) {
  const seen = new Set();
  return photos.filter(photo => { const key = photoKey(photo); if (!key || seen.has(key)) return false; seen.add(key); return true; });
}
export function groupsFromResponse(value) {
  const rows = Array.isArray(value) ? value : value?.grouped_photos || value?.results || [];
  if (!Array.isArray(rows)) return rows?.grouped_photos ? groupsFromResponse(rows) : groupsFromResponse([rows]);
  if (!rows.length) return [];
  if (rows[0]?.image_hash) return [{ id: 'results', date: null, items: uniquePhotos(rows), incomplete: false }];
  return rows.map((row, index) => ({ ...row, id: row.id ?? `group-${index}`, items: uniquePhotos(row.items || []) }));
}
export function appendPhotos(group, page) {
  const next = page?.results || page;
  const items = uniquePhotos([...(group.items || []), ...(next.items || [])]);
  return { ...group, ...next, id: group.id, items,
    incomplete: !!next.incomplete && items.length < Number(next.numberOfItems || Infinity) };
}
export function listPage(value) {
  const rows = Array.isArray(value) ? value : value?.results || [];
  return { rows: Array.isArray(rows) ? rows : [], more: !!value?.next };
}
// A new navigation/search invalidates every previous pending list response.
export function latestRequest() {
  let generation = 0, alive = true;
  return { begin: () => ++generation, current: n => alive && generation === n,
    cancel: () => ++generation, dispose: () => { alive = false; ++generation; } };
}
export function mediaFileName(url) {
  if (!url || typeof url !== 'string') return '';
  const name = url.split(/[?#]/)[0].split('/').pop();
  return /^[a-zA-Z0-9_.-]{1,180}$/.test(name) && !name.includes('..') ? name : '';
}
export function photoTags(photo) {
  const tags = new Set();
  for (const value of Object.values(photo?.captions_json || {})) {
    for (const tag of value?.tags || []) {
      const name = typeof tag === 'string' ? tag : tag?.tag || tag?.name;
      if (name) tags.add(String(name));
    }
  }
  return [...tags];
}
