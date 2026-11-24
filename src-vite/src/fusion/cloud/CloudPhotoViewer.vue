<template>
  <div class="cloud-lightbox" role="dialog" aria-modal="true" aria-label="照片查看器" tabindex="-1" ref="dialog" @keydown.esc.stop="emit('close')" @keydown="onKey" @keydown.tab="trapFocus">
    <header><span>{{ position+1 }} / {{ photos.length }}</span><div class="inline"><button class="btn btn-sm rounded-box" :disabled="busy || !detail" @click="favorite">{{ isFavorite ? '♥ 已收藏' : '♡ 收藏' }}</button><button class="btn btn-sm rounded-box" @click="emit('close')" aria-label="关闭照片查看器">关闭 ×</button></div></header>
    <div class="viewer-layout">
      <div class="viewer-canvas">
        <video v-if="videoSource" ref="mediaElement" :data-media-generation="mediaGeneration" :key="videoSource" :src="videoSource" :poster="bigSource" controls autoplay playsinline @error="onMediaError" />
        <img v-else ref="mediaElement" :data-media-generation="mediaGeneration" :key="bigSource" :src="bigSource" alt="照片预览" @error="onMediaError" />
        <p v-if="mediaError" class="viewer-media-error">{{ mediaError }} <button class="btn btn-xs" @click="retryMedia">重试</button></p>
        <button class="viewer-prev btn btn-circle" aria-label="上一张" :disabled="position<=0" @click="move(-1)">‹</button><button class="viewer-next btn btn-circle" aria-label="下一张" :disabled="position>=photos.length-1" @click="move(1)">›</button>
      </div>
      <aside>
        <p v-if="error" role="alert" class="notice error">{{ error }}</p><p v-if="message" role="status" class="notice">{{ message }}</p>
        <p v-if="loading" role="status">正在读取照片信息…</p>
        <template v-if="detail">
          <h3>{{ fileName }}</h3><small>{{ detail.exif_timestamp ? new Date(detail.exif_timestamp).toLocaleString() : '未记录拍摄时间' }}</small>
          <p>{{ detail.search_location || '未记录地点' }}</p><p>{{ [detail.camera,detail.lens].filter(Boolean).join(' · ') }}</p>
          <p>{{ detail.width || '—' }} × {{ detail.height || '—' }}</p>
          <button v-if="hasMotion && !detail.video" class="btn btn-sm rounded-box" @click="toggleMotion">{{ playMotion ? '返回静态照片' : '播放实况' }}</button>
          <label>照片说明<textarea class="textarea rounded-box" rows="3" v-model="caption" maxlength="4000" :disabled="busy" /></label><button class="btn btn-sm rounded-box" :disabled="busy" @click="saveCaption">保存说明</button>
          <div v-if="!activeTags.length && tags.length" class="viewer-tags"><span class="badge badge-ghost" v-for="tag in tags" :key="tag">{{ tag }}</span></div>
          <div v-if="detail.people?.length"><h3>照片中的人物</h3><p>{{ [...new Set(detail.people.map(p=>p.name))].join('、') }}</p></div>
          <label>图库相册（与手机共用）<select class="select select-sm rounded-box" v-model="albumId"><option value="">选择相册</option><option v-for="album in albums" :key="album.id" :value="album.id">{{ album.title }}</option></select></label><button class="btn btn-sm rounded-box" :disabled="busy || !albumId" @click="addToAlbum">加入相册</button>
          <label>新增标签<input class="input input-sm rounded-box" v-model="newTag" maxlength="150" :disabled="busy" /></label><button class="btn btn-sm rounded-box" :disabled="busy || !newTag.trim()" @click="addTag">添加标签</button>
          <div class="viewer-tags"><button v-for="tag in activeTags" :key="tag.id" class="btn btn-xs rounded-box" :disabled="busy" @click="removeTag(tag)">{{ tag.name }} ×</button></div>
          <div class="viewer-tags"><button class="btn btn-sm rounded-box" :disabled="busy" @click="hidden">{{ detail.hidden?'取消隐藏':'隐藏照片' }}</button><button class="btn btn-sm rounded-box" :disabled="busy" @click="trash">{{ detail.in_trashcan?'恢复到图库':'移至相册回收站' }}</button></div>
          <small class="viewer-note">相册回收站保留原片、标签和人物信息。可在智能图库的“回收站”中恢复。</small>
          <button class="btn btn-sm rounded-box" :disabled="busy||detail.hidden||detail.in_trashcan" @click="sharing=true">分享这张照片</button>
          <CloudFileManager v-if="detail.id" :key="`${detail.id}:${viewerScope}`" :photo-id="String(detail.id)" :account-scope="viewerScope" :api="api" @changed="emit('changed')" @deleted="emit('close')" />
        </template>
      </aside>
    </div>
    <CloudShareDialog v-if="sharing&&detail" :key="`${detail.id}:${viewerScope}`" :api="api" :user-id="userId" :source="{photos:[photo.image_hash]}" @close="sharing=false" />
  </div>
</template>
<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ask } from '@tauri-apps/plugin-dialog';
import { convertFileSrc } from '@tauri-apps/api/core';
import { latestRequest, photoTags } from './catalog.mjs';
import CloudFileManager from './CloudFileManager.vue';
import CloudShareDialog from './CloudShareDialog.vue';
const props=defineProps({photo:Object,photos:Array,userId:[Number,String],contextScope:{type:[String,Number],default:null},api:Function,favoriteMin:{type:Number,default:1}});
const emit=defineEmits(['close','navigate','changed']);
const detail=ref(null),loading=ref(false),busy=ref(false),error=ref(''),message=ref(''),caption=ref(''),albums=ref([]),albumId=ref(''),playMotion=ref(false),mediaError=ref(''),mediaRevision=ref(0),mediaGeneration=ref(0),mediaElement=ref(null),dialog=ref(null);
const newTag=ref(''),activeTags=ref([]);
const sharing=ref(false);
const requests=latestRequest();let previousFocus,alive=true;
const position=computed(()=>props.photos.findIndex(p=>p.image_hash===props.photo.image_hash));
const isFavorite=computed(()=>Number(detail.value?.rating||0)>=props.favoriteMin);
const fileName=computed(()=>detail.value?.image_path?.[0]?.split(/[\\/]/).pop() || '照片信息');
const tags=computed(()=>photoTags(detail.value));
const motionId=computed(()=>detail.value?.embedded_media?.find(m=>m.type==='video')?.id || '');
const hasMotion=computed(()=>!!motionId.value);
const viewerScope=computed(()=>String(props.contextScope ?? props.userId ?? 'default'));
const media=(kind,hash)=>convertFileSrc(`${props.userId}/${kind}/${hash}`,'cloudmedia');
const withRevision=url=>`${url}${url.includes('?')?'&':'?'}r=${mediaRevision.value}`;
const bigSource=computed(()=>withRevision(media('thumbnails_big',props.photo.image_hash)));
const videoSource=computed(()=>detail.value?.video?withRevision(media('photos',props.photo.image_hash+'.mp4')):playMotion.value?withRevision(media('embedded_media',motionId.value)):'');
async function load(){const n=requests.begin();mediaGeneration.value++;mediaElement.value=null;loading.value=true;detail.value=null;error.value='';message.value='';mediaError.value='';playMotion.value=false;sharing.value=false;try{const result=await props.api('photo',{hash:props.photo.image_hash});if(!requests.current(n))return;detail.value=result;caption.value=result.captions_json?.user_caption||'';const assigned=await props.api('photo-tags',{hash:props.photo.image_hash});if(requests.current(n))activeTags.value=assigned.results||[];}catch(e){if(requests.current(n))error.value=String(e);}finally{if(requests.current(n))loading.value=false;}}
function onMediaError(event){const element=event.currentTarget;if(element!==mediaElement.value||Number(element?.dataset?.mediaGeneration)!==mediaGeneration.value)return;mediaError.value=videoSource.value?'视频暂时无法播放，请返回照片后重试。':'预览暂不可用，请重试或等待缩略图任务完成。';}
function retryMedia(){mediaError.value='';mediaGeneration.value++;mediaRevision.value++;}
function toggleMotion(){playMotion.value=!playMotion.value;mediaError.value='';mediaGeneration.value++;}
async function mutate(operation){if(busy.value)return;busy.value=true;error.value='';const hash=props.photo.image_hash;const draft=caption.value;const dirty=draft!==(detail.value?.captions_json?.user_caption||'');try{await operation(hash);if(props.photo.image_hash===hash){await load();if(dirty)caption.value=draft;message.value='已保存，与手机图库共用。';}emit('changed');}catch(e){error.value=String(e);}finally{busy.value=false;}}
const favorite=()=>mutate(hash=>props.api('favorite',{hash,favorite:!isFavorite.value}));
const saveCaption=()=>{const value=caption.value;return mutate(hash=>props.api('caption',{hash,caption:value}));};
const addToAlbum=()=>{const id=detail.value?.id;return mutate(()=>props.api('album-add',{id:Number(albumId.value),photos:[id]}));};
async function addTag(){const name=newTag.value.trim();await mutate(async hash=>{const tag=await props.api('tag-create',{name});await props.api('tag-add',{id:tag.id,hash});newTag.value='';});}
const removeTag=tag=>mutate(hash=>props.api('tag-remove',{id:tag.id,hash}));
async function trash(){const deleted=!detail.value?.in_trashcan;if(deleted&&!await ask('移至相册回收站后会从正常图库隐藏。原片和元数据保留，可以恢复。',{title:'移至相册回收站',kind:'warning'}))return;await mutate(hash=>props.api('trash',{hash,deleted}));if(!error.value)emit('close');}
const hidden=()=>mutate(hash=>props.api('hide',{hash,hidden:!detail.value?.hidden}));
function move(delta){if(busy.value)return;const next=props.photos[position.value+delta];if(next)emit('navigate',next);}
function onKey(event){if(event.target.matches('input,textarea,select,[contenteditable=true]'))return;if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();move(event.key==='ArrowLeft'?-1:1);}}
function trapFocus(event){const elements=[...dialog.value.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),video')].filter(e=>e.getClientRects().length);if(!elements.length)return;const first=elements[0],last=elements.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}
watch(()=>[props.photo.image_hash,props.userId,props.contextScope],load);
onMounted(async()=>{previousFocus=document.activeElement;await nextTick();dialog.value?.focus();void load();try{let page=1,more=true;while(more&&alive){const result=await props.api('albums',{page});if(!alive)break;albums.value.push(...(result.results||[]).filter(album=>!album.locked));more=!!result.next;page++;}}catch{/* Photo viewing remains available when album listing fails. */}});
onUnmounted(()=>{alive=false;requests.dispose();previousFocus?.focus?.();});
</script>
<style scoped>
.cloud-lightbox{position:absolute;inset:0;z-index:30;display:flex;flex-direction:column;background:var(--color-base-300);color:var(--color-base-content);outline:none}.cloud-lightbox header{padding:10px 16px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--fusion-line)}.viewer-layout{display:flex;flex:1;min-height:0}.viewer-canvas{position:relative;flex:1;min-width:0;display:grid;place-items:center;background:var(--color-base-200)}.viewer-canvas>img,.viewer-canvas>video{max-height:100%;max-width:100%;width:100%;height:100%;object-fit:contain}.viewer-prev,.viewer-next{position:absolute;top:48%;opacity:.8}.viewer-prev{left:12px}.viewer-next{right:12px}.viewer-media-error{position:absolute;bottom:12px;background:var(--color-base-100);padding:12px}.viewer-layout aside{width:285px;overflow:auto;padding:18px;flex-shrink:0}.viewer-layout h3{overflow-wrap:anywhere}.viewer-tags{display:flex;gap:5px;flex-wrap:wrap;margin:18px 0}.viewer-note{display:block;margin-top:20px}.viewer-layout textarea{width:100%}@media(max-width:720px){.viewer-layout aside{width:230px}.viewer-layout{flex-wrap:wrap}.viewer-canvas{min-height:45%}.viewer-layout aside{width:100%;height:45%}}
</style>
