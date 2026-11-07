<template>
  <div class="discovery-thumb">
    <img v-if="!failed" :src="src" :alt="alt" loading="lazy" decoding="async" @load="loaded = true" @error="failed = true" />
    <span v-if="!loaded && !failed" class="thumb-loading" aria-label="正在生成缩略图">◌</span>
    <span v-if="failed" class="thumb-error">无法生成缩略图<br />点击尝试大图</span>
  </div>
</template>
<script setup>
import { ref, watch } from 'vue';
const props = defineProps({ src: { type: String, required: true }, alt: { type: String, default: '' } });
const loaded = ref(false), failed = ref(false);
watch(() => props.src, () => { loaded.value = false; failed.value = false; });
</script>
<style scoped>
.discovery-thumb{position:relative;width:100%;height:100%;overflow:hidden;background:#11191e;display:flex;align-items:center;justify-content:center}.discovery-thumb img{width:100%;height:100%;object-fit:contain}.thumb-loading{position:absolute;color:#9cafaa;font-size:28px}.thumb-error{display:flex;flex-direction:column;align-items:center;gap:8px;font-size:12px;color:#a8b3bd}.thumb-error button{padding:3px 10px!important;font-size:12px!important}
</style>
