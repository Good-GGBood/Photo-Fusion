<template>
  <section class="sidebar-panel" :aria-label="title">
    <div class="sidebar-panel-header"><span class="sidebar-panel-header-title flex-1">{{ title }}</span></div>
    <div ref="tabs" role="tablist" :aria-label="title" class="tabs tabs-box mx-2 mb-2 shrink-0">
      <button id="organize-tags-tab" role="tab" :aria-selected="!smart" aria-controls="organize-tags-panel" :tabindex="smart ? -1 : 0" class="tab flex-1 text-xs px-2" :class="!smart ? 'tab-active' : ''" @click="select(false)" @keydown="navigate">{{ $t('tag.title') }}</button>
      <button id="organize-smart-tab" role="tab" :aria-selected="smart" aria-controls="organize-smart-panel" :tabindex="smart ? 0 : -1" class="tab flex-1 text-xs px-2" :class="smart ? 'tab-active' : ''" @click="select(true)" @keydown="navigate">{{ $t('album.smart_album_list') }}</button>
    </div>
    <div v-show="!smart" id="organize-tags-panel" role="tabpanel" aria-labelledby="organize-tags-tab" class="min-h-0 flex-1 flex flex-col overflow-hidden">
      <Tag :titlebar="$t('tag.title')" integrated @create-smart-album="createFromTag" />
    </div>
    <div v-show="smart" id="organize-smart-panel" role="tabpanel" aria-labelledby="organize-smart-tab" class="min-h-0 flex-1 flex flex-col overflow-hidden">
      <SmartAlbumList />
    </div>
    <SmartAlbumEdit v-if="preset" :preset="preset" @ok="save" @cancel="preset = null" />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { config, libConfig } from '@/common/config';
import { SIDEBAR } from '@/common/constants';
import type { LibraryTag } from '@/common/tagGroups';
import Tag from './Tag.vue';
import SmartAlbumList from './SmartAlbumList.vue';
import SmartAlbumEdit from './SmartAlbumEdit.vue';

const { t } = useI18n();
const title = computed(() => `${t('tag.title')} · ${t('album.smart_album_list')}`);
const smart = computed(() => config.main.sidebarIndex === SIDEBAR.SMART_ALBUM);
const tabs = ref<HTMLElement | null>(null);
const preset = ref<any>(null);
function select(value: boolean) {
  libConfig.activePane = 'main';
  config.main.sidebarIndex = value ? SIDEBAR.SMART_ALBUM : SIDEBAR.TAG;
}
async function navigate(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  select(event.key === 'Home' ? false : event.key === 'End' ? true : !smart.value);
  await nextTick();
  tabs.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
}
function createFromTag(tag: LibraryTag) {
  if (!Number.isSafeInteger(tag.id) || tag.id <= 0) return;
  preset.value = { name: tag.name, query: { match: 'all', rules: [{ id: crypto.randomUUID(), field: 'tag', operator: 'has', value: tag.id }] } };
}
function save(album: any) {
  libConfig.smartAlbums = [...(libConfig.smartAlbums || []), album];
  libConfig.smartAlbum.type = 'custom';
  libConfig.smartAlbum.id = album.id;
  preset.value = null;
  select(true);
}
</script>
