<template>
  <div :class="thumb ? 'thumbnail' : 'full'">
    <img v-if="url" :src="url" alt="" draggable="false" @error="error = true" />
    <span v-if="error">无法显示此照片</span>
    <span v-else-if="!url" class="loading loading-spinner"></span>
  </div>
</template>

<script setup>
import { ref, onBeforeUnmount, onMounted } from 'vue';
import { invoke } from '@tauri-apps/api/core';
const props = defineProps({
  id: { type: String, required: true },
  token: { type: String, required: true },
  thumb: Boolean,
});
const emit = defineEmits(['locked']);
const url = ref(''),
  error = ref(false);
let alive = true;
onMounted(async () => {
  try {
    const data = await invoke('vault_preview', { token: props.token, id: props.id, thumb: props.thumb });
    if (alive) url.value = URL.createObjectURL(new Blob([data], { type: 'image/jpeg' }));
  } catch (e) {
    if (!alive) return;
    if (e === 'locked') emit('locked');
    else error.value = true;
  }
});
onBeforeUnmount(() => {
  alive = false;
  if (url.value) URL.revokeObjectURL(url.value);
});
</script>
<style scoped>
div {
  display: grid;
  place-items: center;
  overflow: hidden;
  width: 100%;
  height: 100%;
}
.thumbnail {
  height: auto;
  aspect-ratio: 4/3;
  background: var(--color-base-200);
  border-radius: 10px;
}
.full {
  color: #ddd;
}
img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  min-height: 0;
  min-width: 0;
  grid-area: 1/1;
  -webkit-user-drag: none;
}
.thumbnail img {
  object-fit: cover;
}
span {
  grid-area: 1/1;
}
</style>
