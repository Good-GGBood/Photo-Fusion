// SPDX-License-Identifier: GPL-3.0-or-later
import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';
import { normalizeServerUrl } from './core.mjs';
import { getThumbUrl } from '@/common/utils';
import catalogQuery from './catalog-query.json';

export function createFusionAdapter(libraryId: string) {
  let revision = 0;
  let disposed = false;
  async function ensureCurrent() {
    const config: any = await invoke('get_app_config');
    if (disposed || config.current_library_id !== libraryId) throw new Error('图库已切换，请关闭后重新打开整理中心。');
  }
  return {
    libraryId,
    async load() {
      const snapshot: any = await invoke('fusion_load', { libraryId });
      revision = snapshot.revision;
      return snapshot.data;
    },
    async save(data: any) {
      revision = await invoke('fusion_save', { libraryId, revision, data: JSON.parse(JSON.stringify(data)) });
    },
    async assets(onProgress = (_count: number) => {}, limit = Infinity) {
      const all: any[] = [];
      for (let offset = 0; offset < limit; offset += 500) {
        await ensureCurrent();
        const page: any[] = await invoke('fusion_query_files', {
          libraryId,
          // The smart-query API requires a rule. File sizes are non-negative,
          // so this includes the complete visible catalog, including empty files.
          params: catalogQuery,
          offset, limit: Math.min(500, limit - offset),
        });
        await ensureCurrent();
        all.push(...page.map(item => ({ id: item.id, name: item.name, file_path: item.file_path,
          taken_date: item.taken_date, hasCaptureDate: !!item.e_date_time, geo_name: item.geo_name,
          thumbnailUrl: getThumbUrl(item.id, false, 160) })));
        onProgress(all.length);
        if (page.length < 500) break;
      }
      return all;
    },
    async tags() { await ensureCurrent(); return invoke('get_all_tags', { sort: 0 }); },
    async createTag(name: string) {
      const result = await invoke('fusion_create_tag', { libraryId, name });
      await emit('tags-changed'); return result;
    },
    async applyTags(fileIds: number[], tagIds: number[]) {
      await invoke('fusion_apply_tags', { libraryId, fileIds, tagIds });
      await emit('tags-changed');
    },
    async saveEvent(event: any) {
      const id = await invoke('fusion_save_event', { libraryId, eventKey: event.key, name: event.title, fileIds: event.ids });
      await emit('collections-changed'); return id;
    },
    async open(url: string) { return invoke('open_external_url', { url: normalizeServerUrl(url) }); },
    dispose() { disposed = true; },
  };
}
