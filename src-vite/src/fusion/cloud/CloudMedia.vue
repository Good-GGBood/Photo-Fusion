<template>
  <span class="cloud-media">
    <img v-if="hash && !failed" :key="`${userId}:${kind}:${hash}`" ref="mediaElement" :data-media-generation="mediaGeneration" :src="src" alt="" :loading="eager ? 'eager' : 'lazy'" decoding="async" @error="onError" />
    <button v-else-if="hash" type="button" class="media-retry" aria-label="重试加载图片" @click.stop="retry">图片暂不可用 ↻</button>
    <span v-else aria-label="暂无封面" class="media-placeholder">▧</span>
  </span>
</template>
<script setup>
import { computed, ref, watch } from 'vue';
import { convertFileSrc } from '@tauri-apps/api/core';
const props=defineProps({userId:[Number,String],hash:String,kind:{type:String,default:'square_thumbnails'},eager:Boolean});
const failed=ref(false),revision=ref(0),mediaGeneration=ref(0),mediaElement=ref(null);
const src=computed(()=>convertFileSrc(`${props.userId}/${props.kind}/${props.hash}`,'cloudmedia')+`?r=${revision.value}`);
function onError(event){const element=event.currentTarget;if(element!==mediaElement.value||Number(element?.dataset?.mediaGeneration)!==mediaGeneration.value)return;failed.value=true;}
function retry(){failed.value=false;mediaGeneration.value++;revision.value++;}
watch(()=>[props.userId,props.hash,props.kind],()=>{failed.value=false;mediaGeneration.value++;mediaElement.value=null;revision.value=0;});
</script>
<style scoped>
.cloud-media{display:block;position:relative;width:100%;height:100%;background:var(--color-base-200);overflow:hidden}.cloud-media img{width:100%;height:100%;object-fit:cover}.media-retry,.media-placeholder{display:grid;place-items:center;width:100%;height:100%;color:var(--fusion-muted);font-size:12px}.media-placeholder{font-size:32px}
</style>
