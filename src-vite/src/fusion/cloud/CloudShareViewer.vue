<template>
 <div class="share-viewer" role="dialog" aria-modal="true" aria-label="分享照片查看器" tabindex="-1" ref="dialog" @keydown.esc.stop="emit('close')" @keydown.left="move(-1)" @keydown.right="move(1)">
  <header><span>{{ index+1 }} / {{ photos.length }}</span><button class="btn btn-sm rounded-box" @click="emit('close')">关闭 ×</button></header>
  <div class="share-canvas"><video v-if="playing&&mediaState==='ready'" :src="videoSource" :poster="previewSource" controls autoplay playsinline @error="error='此视频暂不可播放，请分享者检查任务后重试。'" /><img v-else :src="previewSource" alt="分享照片预览" @error="error='此预览暂不可访问，请刷新分享。'" /></div>
  <footer><p v-if="error" role="alert">{{ error }}</p><p v-if="mediaState==='pending'" role="status">电脑正在准备视频预览…</p><p>{{ details }}</p><div class="inline"><button class="btn btn-sm rounded-box" :disabled="index<=0" @click="move(-1)">上一张</button><button class="btn btn-sm rounded-box" :disabled="index>=photos.length-1" @click="move(1)">下一张</button><button v-if="photo.video_url||photo.motion_url" class="btn btn-sm rounded-box" @click="play">{{ photo.video?'播放视频':'播放实况' }}</button><button v-if="photo.download_url" class="btn btn-sm rounded-box" @click="emit('download')">在分享网页下载原片</button></div><small>只读分享 · 照片由分享者管理</small></footer>
 </div>
</template>
<script setup>
import {computed,onMounted,onUnmounted,ref,watch} from 'vue';import {convertFileSrc} from '@tauri-apps/api/core';import {shareMediaKey} from './sharing.mjs';
const props=defineProps({api:Function,userId:[Number,String],photos:Array,index:Number});const emit=defineEmits(['close','navigate','download']);const dialog=ref(null),playing=ref(false),mediaState=ref(''),error=ref('');let generation=0,timer,previousFocus,alive=true;
const photo=computed(()=>props.photos[props.index]);const source=path=>convertFileSrc(`${props.userId}/sharing/${shareMediaKey(path)}`,'cloudmedia');const previewSource=computed(()=>source(photo.value.preview_url));const videoSource=computed(()=>source(photo.value.video_url||photo.value.motion_url));
const details=computed(()=>[photo.value.caption,photo.value.timestamp?new Date(photo.value.timestamp).toLocaleString():null,photo.value.location,photo.value.camera,photo.value.lens,...photo.value.names].filter(Boolean).join(' · '));
function move(delta){const index=props.index+delta;if(index>=0&&index<props.photos.length)emit('navigate',index);}
async function play(){const n=++generation;clearTimeout(timer);playing.value=true;mediaState.value='pending';error.value='';let attempts=0;async function poll(){try{const value=await props.api('sharing-media-status',{media:shareMediaKey(photo.value.video_url||photo.value.motion_url)});if(!alive||generation!==n)return;mediaState.value=value.state;if(value.state==='pending'){if(++attempts<30)timer=setTimeout(poll,2000);else error.value='视频仍在准备中，请稍后再次点击播放。';}else if(value.state!=='ready')error.value='视频预览未完成，请分享者在任务中检查或重试。';}catch(e){if(alive&&generation===n){mediaState.value='failed';error.value=String(e);}}}await poll();}
watch(()=>photo.value.id,()=>{generation++;clearTimeout(timer);playing.value=false;mediaState.value='';error.value='';});
onMounted(()=>{previousFocus=document.activeElement;dialog.value?.focus();});onUnmounted(()=>{alive=false;generation++;clearTimeout(timer);previousFocus?.focus?.();});
</script>
<style scoped>
.share-viewer{position:fixed;inset:0;z-index:90;background:var(--color-base-300);color:var(--color-base-content);display:flex;flex-direction:column;outline:none}.share-viewer header{padding:12px 24px;display:flex;justify-content:space-between}.share-canvas{flex:1;min-height:0;display:grid;place-items:center;background:var(--color-base-200)}.share-canvas>img,.share-canvas>video{width:100%;height:100%;max-height:100%;object-fit:contain}.share-viewer footer{padding:16px 24px;max-height:30vh;overflow:auto}.share-viewer small{color:var(--fusion-muted)}.share-viewer .inline{gap:12px;flex-wrap:wrap}
</style>
