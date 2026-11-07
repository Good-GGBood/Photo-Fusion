<template>
  <div class="sidebar-panel min-h-0" data-library-sidebar>
    <div class="max-h-[55%] min-h-0 shrink-0 overflow-y-auto border-b border-base-content/10 pb-1 mb-1">
      <Library :titlebar="titlebar" class="h-auto!" />
    </div>
    <AlbumList ref="folders" selection-source="album" class="min-h-0 flex-1" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import Library from '@/components/Library.vue';
import AlbumList from '@/components/AlbumList.vue';

defineProps<{ titlebar: string }>();
const folders = ref<InstanceType<typeof AlbumList> | null>(null);
// Keep Home's existing folder creation, editing and navigation entry points.
defineExpose({
  isCreatingFolder: computed(() => folders.value?.isCreatingFolder ?? false),
  canCreateSelectedFolder: computed(() => folders.value?.canCreateSelectedFolder ?? false),
  albums: computed(() => folders.value?.albums ?? []),
  startNewFolder: () => folders.value?.startNewFolder(),
  clickNewAlbum: () => folders.value?.clickNewAlbum(),
  openAlbumEdit: (id: number) => folders.value?.openAlbumEdit(id),
  refreshAlbums: () => folders.value?.refreshAlbums(),
  clickFinalSubFolder: (id: number, path: string) => folders.value?.clickFinalSubFolder(id, path),
});
</script>
