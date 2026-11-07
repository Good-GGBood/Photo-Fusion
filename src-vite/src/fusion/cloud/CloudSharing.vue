<template>
 <section aria-label="照片与相册分享" class="cloud-sharing">
  <header class="section-head"><h2>{{ gallery?gallery.title:'照片与相册分享' }}</h2><div class="inline"><button v-if="selected" class="btn btn-sm rounded-box" @click="back">← 返回分享</button><button class="btn btn-sm rounded-box" :disabled="busy" @click="refreshFirst">刷新</button></div></header>
  <p v-if="error" class="notice error" role="alert">{{ error }}</p><p v-if="message" class="notice" role="status">{{ message }}</p>
  <template v-if="selected"><p>只读分享 · {{ gallery?.photo_count||0 }} 张照片 · {{ gallery?.dynamic?'随原相册更新':'仅限选定照片' }}</p>
   <div class="share-photo-grid"><button v-for="(photo,index) in photos" :key="photo.id" class="rounded-box" :aria-label="`查看分享照片 ${index+1}`" @click="viewer=index"><img :src="media(photo.thumbnail_url)" alt="" loading="lazy" /><small v-if="photo.video||photo.motion">{{ photo.video?'视频':'实况' }}</small></button></div>
   <div class="inline share-pages"><button class="btn btn-sm rounded-box" :disabled="!photoHistory.length||busy" @click="photoPage(false)">上一页</button><span>第 {{ photoHistory.length+1 }} 页</span><button class="btn btn-sm rounded-box" :disabled="!photoNext||busy" @click="photoPage(true)">下一页</button></div>
  </template>
  <template v-else>
   <p>分享直接引用 Photo Fusion 原库。可以将选定照片或整个原生相册分享给指定手机账号，也可创建带密码和有效期的链接。</p><p>从照片查看器、相册内容页或“选择分享”创建。照片与目录的隐藏、回收站和排除设置会同步影响分享。</p>
   <div class="inline share-tabs"><button v-for="[value,label] in [['by_me','发出的分享'],['with_me','收到的分享']]" :key="value" class="btn btn-sm rounded-box" :class="{'btn-primary':tab===value}" @click="switchTab(value)">{{ label }}</button></div>
   <p v-if="!rows.length&&!busy">暂时没有分享。</p>
   <article v-for="share in rows" :key="share.id" class="fusion-panel share-row"><h3>{{ share.title }}</h3><p>{{ shareStatus[share.status] }} · {{ share.photo_count }} 张照片 · {{ share.dynamic?'随原相册更新':'选定照片' }} · {{ share.mode==='account'?`接收账号：${share.recipient?.username||'已停用'}`:share.password_required?'密码链接':'访问链接' }}</p><small>{{ share.expires_at?'到期：'+new Date(share.expires_at).toLocaleString():'不过期' }} · {{ share.can_download?'允许下载原片':'仅预览' }}</small>
    <div class="inline share-actions"><button v-if="share.status==='active'" class="btn btn-sm rounded-box" :disabled="busy" @click="openShare(share)">查看</button><button v-if="share.path" class="btn btn-sm rounded-box" @click="copy(share)">复制链接</button><template v-if="tab==='by_me'"><button v-if="canCreate" class="btn btn-sm rounded-box" :disabled="busy||share.status==='revoked'" @click="editing=share">编辑分享</button><button v-if="canCreate" class="btn btn-sm rounded-box" :disabled="busy" @click="change(share,'rotate')">生成新链接</button><button v-if="share.status!=='revoked'" class="btn btn-sm rounded-box" :disabled="busy" @click="change(share,'revoke')">撤销分享</button><button v-if="canCreate&&share.status==='active'" class="btn btn-sm rounded-box" :disabled="busy" @click="retry(share)">重试视频预览</button></template></div>
   </article>
   <div class="inline share-pages"><button class="btn btn-sm rounded-box" :disabled="!history.length||busy" @click="page(false)">上一页</button><span>第 {{ history.length+1 }} 页</span><button class="btn btn-sm rounded-box" :disabled="!nextCursor||busy" @click="page(true)">下一页</button></div>
  </template>
  <p v-if="busy" role="status">正在读取分享…</p>
  <CloudShareDialog v-if="editing" :key="editing.id+editing.revision" :api="api" :user-id="userId" :existing="editing" @close="editing=null;refresh()" @saved="readRows()" />
  <CloudShareViewer v-if="viewer!==null&&photos[viewer]" :api="api" :user-id="userId" :photos="photos" :index="viewer" @close="viewer=null" @navigate="viewer=$event" @download="download" />
 </section>
</template>
<script setup>
import {onMounted,onUnmounted,ref} from 'vue';import {convertFileSrc} from '@tauri-apps/api/core';import {ask} from '@tauri-apps/plugin-dialog';import {open} from '@tauri-apps/plugin-shell';
import CloudShareDialog from './CloudShareDialog.vue';import CloudShareViewer from './CloudShareViewer.vue';import {copyShare,shareMediaKey,shareOperation,shareStatus} from './sharing.mjs';
const props=defineProps({api:Function,userId:[Number,String]});const rows=ref([]),tab=ref('by_me'),cursor=ref(null),nextCursor=ref(null),history=ref([]),busy=ref(false),error=ref(''),message=ref(''),canCreate=ref(true),editing=ref(null);
const selected=ref(null),gallery=ref(null),photos=ref([]),photoCursor=ref(null),photoNext=ref(null),photoHistory=ref([]),viewer=ref(null);const attempts=new Map();let alive=true,generation=0,timer;
const media=path=>convertFileSrc(`${props.userId}/sharing/${shareMediaKey(path)}`,'cloudmedia');
async function run(fn){if(busy.value)return;busy.value=true;error.value='';try{await fn();}catch(e){if(alive)error.value=String(e);}finally{if(alive)busy.value=false;}}
async function readRows(){const value=await props.api('sharing-list',{tab:tab.value,cursor:cursor.value});if(alive){rows.value=value.results;nextCursor.value=value.next_cursor;}}
async function refresh(){clearTimeout(timer);await run(async()=>{if(selected.value)await readPhotos();else{const rights=await props.api('sharing-capabilities');if(alive)canCreate.value=rights.can_create;await readRows();}});}
async function switchTab(value){tab.value=value;cursor.value=null;history.value=[];await refresh();}
async function page(next){if(next&&nextCursor.value){history.value.push(cursor.value);cursor.value=nextCursor.value;}else if(!next&&history.value.length)cursor.value=history.value.pop();await refresh();}
async function copy(share){try{await copyShare(props.api,share.path);if(alive)message.value='分享链接已复制。';}catch(e){if(alive)error.value='无法复制链接，请重试。';}}
async function change(share,action){const prompt=action==='revoke'?'撤销后，链接和媒体地址立即失效，原片仍保留。确认撤销？':'旧链接和媒体地址会失效。生成新链接后，请将新链接告知接收者。确认继续？';if(!await ask(prompt,{title:action==='revoke'?'撤销分享':'生成新链接',kind:'warning'}))return;await run(async()=>{const key=`${share.id}:${share.revision}:${action}`;if(!attempts.has(key))attempts.set(key,shareOperation());await props.api('sharing-change',{id:share.id,revision:share.revision,action,operation_id:attempts.get(key)});cursor.value=null;history.value=[];await readRows();message.value=action==='revoke'?'分享已撤销，旧链接不再可用。':'新链接已生成，旧链接不再可用。';});}
async function retry(share){await run(async()=>{const value=await props.api('sharing-retry-media',{id:share.id});message.value=`已重新排队 ${value.retried} 个视频预览任务。`;});}
async function openShare(share){selected.value=share;photoCursor.value=null;photoHistory.value=[];photos.value=[];viewer.value=null;await refresh();}
async function readPhotos(){const n=++generation;try{const value=await props.api('sharing-photos',{id:selected.value.id,cursor:photoCursor.value});if(!alive||n!==generation)return;if(gallery.value?.revision!==value.share.revision||photos.value.map(p=>p.id).join()!==value.results.map(p=>p.id).join())viewer.value=null;gallery.value=value.share;photos.value=value.results;photoNext.value=value.next_cursor;}catch(e){if(alive&&n===generation){photos.value=[];viewer.value=null;}throw e;}finally{if(alive&&selected.value&&n===generation){clearTimeout(timer);timer=setTimeout(()=>void refresh(),15000);}}}
async function photoPage(next){if(next&&photoNext.value){photoHistory.value.push(photoCursor.value);photoCursor.value=photoNext.value;}else if(!next&&photoHistory.value.length)photoCursor.value=photoHistory.value.pop();viewer.value=null;await refresh();}
async function back(){generation++;clearTimeout(timer);selected.value=null;gallery.value=null;viewer.value=null;photos.value=[];await refresh();}
async function download(){try{const value=await props.api('sharing-link',{path:selected.value.path});await open(value.url);}catch(e){error.value='无法打开分享网页，请复制链接后在浏览器下载。';}}
function refreshFirst(){cursor.value=null;history.value=[];photoCursor.value=null;photoHistory.value=[];viewer.value=null;return refresh();}
defineExpose({refresh:refreshFirst});onMounted(refresh);onUnmounted(()=>{alive=false;generation++;clearTimeout(timer);});
</script>
<style scoped>
.share-row{margin:14px 0;padding:18px}.share-row h3{font-size:17px;margin:0}.share-actions,.share-tabs,.share-pages{gap:10px;flex-wrap:wrap;margin-top:12px}.share-row small{color:var(--fusion-muted)}.share-photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px}.share-photo-grid>button{aspect-ratio:1;position:relative;overflow:hidden;background:var(--color-base-200)}.share-photo-grid img{width:100%;height:100%;object-fit:cover}.share-photo-grid small{position:absolute;bottom:6px;left:6px;background:var(--color-base-100);padding:2px 6px;border-radius:6px}
</style>
