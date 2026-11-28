<template>
  <section class="native-cloud fusion" :class="{embedded}" aria-label="智能图库">
    <header class="native-header">
      <div><h1>{{ embedded ? '智能搜索' : '智能图库' }}</h1><small>{{ profile ? `${profile.username} · ${profile.photo_count ?? 0} 项 · 与手机共用图库` : '连接电脑上的图库服务' }}</small></div>
      <div class="inline"><button class="btn btn-sm rounded-box" :disabled="loading" @click="refresh">刷新</button><button class="btn btn-sm rounded-box" @click="emit('settings')">手机连接设置</button><button v-if="!embedded" class="btn btn-sm rounded-box" @click="emit('close')">返回相册</button></div>
    </header>
    <nav v-if="!embedded" aria-label="智能图库导航"><button v-for="item in routes" :key="item.id" class="btn btn-sm btn-ghost rounded-box" :class="{active:route===item.id}" @click="navigate(item.id)">{{ item.label }}</button></nav>
    <p v-if="error" class="notice error" role="alert">{{ error }} <button class="btn btn-xs" @click="refresh">重试</button></p><p v-if="message" class="notice" role="status">{{ message }}</p>
    <section v-if="!loading && !profile" class="fusion-panel cloud-empty"><h2>正在准备电脑主图库</h2><p>电脑自动连接本机图库服务。照片直接来自 Photo Fusion，无需额外登录。</p><button class="btn btn-primary rounded-box" @click="emit('settings')">设置图库连接</button></section>
    <template v-if="profile">
      <CloudFolderTrash v-if="route==='trash'" :key="profileScope" ref="folderTrash" @changed="refresh" />
      <CloudSharing v-if="route==='sharing'" :key="profileScope" ref="sharingHub" :api="api" :user-id="profile.id" />
      <CloudRuleAlbums v-else-if="route==='smart'" :key="profileScope" ref="ruleGallery" :api="api" :user-id="profile.id" :context-scope="profileScope" :favorite-min="profile.favorite_min_rating || 1" />
      <CloudFaceReview v-else-if="route==='people' && reviewing" :key="profileScope" ref="faceReview" :api="api" :user-id="profile.id" @close="reviewing=false;refresh()" />
      <template v-else>
      <button v-if="route==='people'" class="btn btn-sm rounded-box" @click="reviewing=true">整理人脸与合并人物</button>
      <section v-if="!profile.scan_directory" class="notice"><strong>尚未关联扫描目录。</strong>本地相册已有的照片需关联后才能进入智能图库。<button class="btn btn-sm rounded-box" @click="emit('settings')">关联照片目录</button></section>
      <section v-if="route==='scenes'" class="notice" aria-label="共享场景分类说明"><p>家庭、孩子、宠物、人像、美食、运动、风景、夜景，与资料库“主题”使用相同的本地模型、提示词和阈值。一张照片可以属于多类；这是 AI 参考结果，手工标签保持独立。</p><p>完成共享 AI 索引后自动更新，手机在“相册→场景”中查看（旧版入口叫“物体”）。<button class="btn btn-sm rounded-box" :disabled="loading" @click="refreshScenes">更新场景分类</button></p><p v-for="state in sceneStatus?.libraries || []" :key="state.library" role="status">{{ state.library }}：{{ state.job?.state==='done' ? '分类已更新' : state.job?.state==='cancelled' ? '已暂停，可点击更新继续' : state.job?.last_error || state.last_error || '正在等待或生成分类' }}</p></section>
      <div v-if="route==='search'" class="cloud-search-tools">
        <form v-if="!embedded" class="inline" @submit.prevent="search"><input class="input rounded-box" v-model="searchText" aria-label="智能搜索内容" placeholder="描述照片内容，或搜索人物、地点和标签" maxlength="500" /><button class="btn btn-primary rounded-box" :disabled="loading || !searchText.trim()">搜索</button></form>
        <label>搜索方式<select class="select select-sm rounded-box" :value="profile.semantic_search_topk || 0" :disabled="loading" @change="setSearchMode(Number($event.target.value))"><option :value="0">文字、地点与标签</option><option :value="100">AI 语义搜索 · 前 100 项</option><option :value="300">AI 语义搜索 · 前 300 项</option><option v-if="![0,100,300].includes(profile.semantic_search_topk)" :value="profile.semantic_search_topk">AI 语义搜索 · 前 {{ profile.semantic_search_topk }} 项</option></select></label>
        <label v-if="profile.semantic_search_topk && profile.fusion_search_min_similarity !== undefined">相似度筛选<select class="select select-sm rounded-box" aria-label="相似度筛选" :value="profile.fusion_search_min_similarity ?? ''" :disabled="loading" @change="setSearchSimilarity($event)"><option value="">不过滤</option><option value="0.255">宽松</option><option value="0.26">标准</option><option value="0.29">较严格</option><option value="0.32">严格</option></select></label>
        <small v-if="profile.semantic_search_topk && profile.fusion_search_min_similarity !== undefined">提高筛选可能减少不相关结果，也可能漏掉照片；文件名、说明、地点和标签的文字匹配仍会显示。设置按账号保存。</small>
        <small>{{ profile.semantic_search_topk ? '使用与手机相同的本机 AI 模型和索引；首次使用需完成模型下载与照片分析。语言支持由服务模型决定。' : '当前使用文字检索。切换 AI 语义搜索后，可按画面内容寻找照片。' }}</small>
      </div>
      <div v-if="collection" class="collection-header"><button class="btn btn-sm rounded-box" @click="back">← 返回{{ route==='people'?'人物':route==='tags'?'标签':route==='places'?'地点':route==='scenes'?'场景':'相册' }}</button><h2>{{ collection.title }}</h2><button v-if="!['tags','places','events','scenes'].includes(route) && !collection.locked" class="btn btn-sm rounded-box" @click="editTitle=collection.title; editTarget=collection">重命名</button></div>
      <div v-if="route==='albums' && !collection" class="inline"><input class="input input-sm rounded-box" v-model="newTitle" aria-label="新相册名称" placeholder="新相册名称" maxlength="150" /><button class="btn btn-sm rounded-box" :disabled="loading || !newTitle.trim()" @click="createAlbum">新建相册</button></div>
      <div v-if="groups.length&&!['trash','hidden'].includes(route)" class="inline share-selection"><button class="btn btn-sm rounded-box" @click="selectSharing=!selectSharing;shareSelection=new Set()">{{ selectSharing?'取消选择':'选择分享' }}</button><button v-if="selectSharing" class="btn btn-sm btn-primary rounded-box" :disabled="!shareSelection.size" @click="shareSource={photos:[...shareSelection]}">分享选中照片（{{ shareSelection.size }}）</button><button v-if="route==='albums'&&collection" class="btn btn-sm rounded-box" @click="shareSource={album_id:Number(collection.id)}">分享此相册</button></div>
      <form v-if="editTarget" class="inline cloud-rename" @submit.prevent="rename"><input class="input input-sm rounded-box" v-model="editTitle" aria-label="新名称" maxlength="150" /><button class="btn btn-sm btn-primary rounded-box" :disabled="loading || !editTitle.trim()">保存名称</button><button class="btn btn-sm rounded-box" type="button" @click="editTarget=null">取消</button></form>
      <div v-if="cards.length" class="cloud-card-grid">
        <button class="cloud-card rounded-box" v-for="card in cards" :key="card.id" @click="openCollection(card)"><CloudMedia :user-id="profile.id" :hash="card.cover" :kind="card.kind" /><strong>{{ card.title }}</strong><small>{{ card.count }} {{ route==='people'?'张人脸':'项' }}</small></button>
      </div>
      <button v-if="moreCards" class="btn btn-sm rounded-box cloud-more" :disabled="loading" @click="loadCards(true)">加载更多{{ route==='people'?'人物':route==='tags'?'标签':route==='places'?'地点':route==='scenes'?'场景':'相册' }}</button>
      <div v-for="group in groups" :key="group.id" :ref="element=>observeDay(element,group)" class="cloud-date-group">
        <div class="section-head"><h2>{{ dateLabel(group.date) }}<small v-if="group.location"> · {{ group.location }}</small></h2><small>{{ group.numberOfItems ?? group.items.length }} 项</small></div>
        <div class="cloud-photo-grid"><button v-for="photo in group.items" :key="photo.image_hash" class="cloud-photo rounded-box" @click="selectSharing?toggleShare(photo):viewPhoto=photo" :aria-label="`${selectSharing?'选择':'查看'}${photo.type==='video'?'视频':'照片'}`"><CloudMedia :user-id="profile.id" :hash="photo.image_hash" :kind="photo.type==='video'?'thumbnails_big':'square_thumbnails'" /><span v-if="selectSharing" class="share-choice">{{ shareSelection.has(photo.image_hash)?'☑':'☐' }}</span><span v-if="photo.video_length || photo.type==='video'" class="photo-badge">{{ photo.video_length || '视频' }}</span></button></div>
        <button v-if="group.incomplete" class="btn btn-sm rounded-box cloud-more" :disabled="loading || loadingDays.has(group.id)" @click="loadDay(group)">加载这一天更多照片（已显示 {{ group.items.length }} 项）</button>
      </div>
      <ModelControl v-if="route==='jobs'" />
      <section v-if="route==='jobs'" class="cloud-jobs"><div class="section-head"><h2>图库处理任务</h2><button class="btn btn-sm rounded-box" :disabled="loading || !profile.scan_directory" @click="scan">生成共享 AI 索引</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="scanFaces">识别人脸并更新人物</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="clusterFaces">更新人物分组</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="repairMedia">修复上传媒体信息</button></div><p>使用 Photo Fusion 相同的本地模型与原图库向量。生成索引后，新增或变动的照片会继续分析；模型选择与相册的本地 AI 设置共用。</p><p v-if="analysis" class="fusion-panel" role="status">共享模型：{{ analysis.model?.activeModel===1 ? '多语言（支持中文）' : '默认模型（建议英文描述）' }} · {{ analysis.loaded ? '已就绪' : '首次分析时加载' }}<br />已建立索引 {{ analysis.indexed }} / {{ analysis.total }} 项。上方可切换共享模型，相册设置使用相同状态。</p><CloudTaskList :jobs="jobs" :loading="loading" :page="jobPage" :count="jobCount" :more="jobMore" :pending-cancel="cancelingJobs" @details="selectedJob=$event" @cancel="cancelJob" @page="turnJobs" /></section>
      <CloudFileJobs v-if="route==='jobs'" :api="api" :scope="jobScope" />
      <p v-if="route!=='jobs' && !loading && !groups.length && !cards.length && !jobs.length" class="cloud-empty">{{ emptyMessage }}</p>
      </template>
    </template>
    <p v-if="loading" role="status" class="cloud-loading"><span class="loading loading-spinner loading-sm" /> 正在读取图库…</p>
    <CloudTaskDetails v-if="selectedJob!==null" :key="`${jobScope}:${selectedJob}`" :job-id="selectedJob" :scope="jobScope" :service="service" @close="selectedJob=null" />
    <CloudPhotoViewer v-if="viewPhoto && profile" :key="profileScope" :photo="viewPhoto" :photos="photos" :user-id="profile.id" :context-scope="profileScope" :api="api" :favorite-min="profile.favorite_min_rating || 1" @close="viewPhoto=null" @navigate="viewPhoto=$event" @changed="photoChanged=true" />
    <CloudShareDialog v-if="shareSource&&profile" :key="`${profileScope}:${shareSource.album_id || shareSource.photos?.join(',') || ''}`" :api="api" :user-id="profile.id" :source="shareSource" @close="shareSource=null" @saved="selectSharing=false;shareSelection=new Set()" />
  </section>
</template>
<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import CloudMedia from './CloudMedia.vue';
import CloudTaskList from './CloudTaskList.vue';
import CloudTaskDetails from './CloudTaskDetails.vue';
import ModelControl from '../ModelControl.vue';
import CloudRuleAlbums from './CloudRuleAlbums.vue';
import CloudPhotoViewer from './CloudPhotoViewer.vue';
import CloudFileJobs from './CloudFileJobs.vue';
import CloudFolderTrash from './CloudFolderTrash.vue';
import CloudFaceReview from './CloudFaceReview.vue';
import CloudSharing from './CloudSharing.vue';
import CloudShareDialog from './CloudShareDialog.vue';
import { appendPhotos, groupsFromResponse, latestRequest, listPage, mediaFileName, uniquePhotos } from './catalog.mjs';
import { preserveTerminalJobs } from './job-history.mjs';
const props=defineProps({embedded:Boolean,query:{type:String,default:''},initialRoute:{type:String,default:'photos'}});
const emit=defineEmits(['close','settings','count']);
const profile=ref(null),route=ref(props.embedded?'search':props.initialRoute),groups=ref([]),cards=ref([]),jobs=ref([]),collection=ref(null),analysis=ref(null),sceneStatus=ref(null);
const loading=ref(false),error=ref(''),message=ref(''),searchText=ref(props.query),newTitle=ref(''),editTarget=ref(null),editTitle=ref(''),moreCards=ref(false),viewPhoto=ref(null),photoChanged=ref(false);
const routes=[{id:'photos',label:'时间线'},{id:'search',label:'智能搜索'},{id:'people',label:'人物'},{id:'albums',label:'相册'},{id:'smart',label:'规则智能相册'},{id:'events',label:'事件相册'},{id:'scenes',label:'场景'},{id:'tags',label:'标签'},{id:'places',label:'地点'},{id:'favorites',label:'收藏'},{id:'trash',label:'回收站'},{id:'hidden',label:'已隐藏'},{id:'jobs',label:'任务'}];
const api=(action,payload={})=>invoke('cloud_catalog',{action,payload});
const service=(action,payload={})=>invoke('cloud_request',{action,payload});
const requests=latestRequest(),jobPollRequests=latestRequest(),dayPages=new Map(),observedDays=new WeakMap(),loadingDays=ref(new Set());let cardPage=1,jobTimer,alive=true,viewGeneration=0,dayObserver;
const ruleGallery=ref(null);
const jobPage=ref(1),jobCount=ref(0),jobMore=ref(false),selectedJob=ref(null),cancelingJobs=ref(new Set());let jobAnchor,jobWindowAnchor;
const profileScope=computed(()=>`${profile.value?.id ?? 'anonymous'}:${profile.value?.username ?? ''}:${profile.value?.scan_directory ?? ''}`);
const jobScope=computed(()=>`${profileScope.value}:${route.value}`);
const jobPayload=()=>({page:jobPage.value,anchor:jobAnchor});
function showJobs(value){jobs.value=preserveTerminalJobs(jobs.value,value.results||[]);jobCount.value=value.count||0;jobMore.value=!!value.next;jobWindowAnchor=value.fusion_task_anchor;}
function resetJobs(){jobPage.value=1;jobAnchor=undefined;jobWindowAnchor=undefined;selectedJob.value=null;}
async function turnJobs(page){if(loading.value)return;jobAnchor=jobWindowAnchor;jobPage.value=page;selectedJob.value=null;await execute(load);}
const sharingHub=ref(null),shareSource=ref(null),selectSharing=ref(false),shareSelection=ref(new Set());
routes.splice(routes.length-1,0,{id:'sharing',label:'分享'});
function toggleShare(photo){const value=new Set(shareSelection.value);if(value.has(photo.image_hash))value.delete(photo.image_hash);else if(value.size<500)value.add(photo.image_hash);else message.value='每次最多分享 500 张照片，也可以分享整个相册。';shareSelection.value=value;}
const faceReview=ref(null),reviewing=ref(false);
function resetProfileScopedState(){
  resetJobs();
  groups.value=[];cards.value=[];jobs.value=[];moreCards.value=false;cardPage=1;jobCount.value=0;jobMore.value=false;collection.value=null;analysis.value=null;sceneStatus.value=null;newTitle.value='';
  cancelingJobs.value=new Set();shareSource.value=null;selectSharing.value=false;shareSelection.value=new Set();
  viewPhoto.value=null;photoChanged.value=false;editTarget.value=null;editTitle.value='';message.value='';error.value='';
  dayPages.clear();loadingDays.value=new Set();reviewing.value=false;
}
// Profile writes are the context boundary. Reset synchronously before the new
// response can load catalog state; execute() has already advanced requests for
// this refresh, so older list/poll responses remain rejected by latestRequest().
function applyProfile(value){const previous=profileScope.value;profile.value=value;if(profileScope.value!==previous)resetProfileScopedState();}
const photos=computed(()=>uniquePhotos(groups.value.flatMap(g=>g.items)));
const emptyMessage=computed(()=>route.value==='search'&&!searchText.value.trim()?'输入关键词，开始查找照片。':route.value==='people'?'暂无人物。完成照片扫描和人脸任务后，这里会显示聚类结果。':route.value==='jobs'?'暂无图库任务。':route.value==='events'?'尚无已保存的事件，请在整理中心按时间间隔生成并保存事件。':route.value==='albums'?'暂无相册，可在这里新建。':route.value==='trash'?'回收站为空。原片和元数据会保留，恢复后回到原图库。':route.value==='hidden'?'没有隐藏的照片。':route.value==='tags'?'暂无图库标签。':route.value==='places'?'暂无已记录地点的照片。地点使用电脑原片中的 GPS 和地点信息。':route.value==='scenes'?'此类暂时没有匹配照片。完成共享 AI 索引后会自动分类，也可点击更新重新检查。':'暂无照片。请在电脑相册添加照片目录。');
function dateLabel(value){if(!value||value==='No timestamp')return route.value==='search'?'搜索结果':'未记录日期';return String(value).slice(0,10);}
const filters=()=>({...route.value==='favorites'?{favorite:true}:{},...route.value==='trash'?{in_trashcan:true}:{},...route.value==='hidden'?{hidden:true}:{},...route.value==='people'&&collection.value?{person:Number(collection.value.id)}:{}});
async function execute(operation){const n=requests.begin();viewGeneration=n;loadingDays.value=new Set();loading.value=true;error.value='';message.value='';try{await operation(n);}catch(e){if(requests.current(n))error.value=String(e?.message||e);}finally{if(requests.current(n))loading.value=false;}}
const folderTrash=ref(null);
async function refresh(){if(route.value==='jobs')resetJobs();if(route.value==='trash')await folderTrash.value?.refresh();await execute(async n=>{const user=await api('preferences');if(!requests.current(n))return;applyProfile(user);await load(n);});}
async function load(n){
  const r=route.value,selected=collection.value;
  if(r==='scenes'){const status=await api('scene-status');if(!requests.current(n))return;sceneStatus.value=status;}
  if(r==='smart'){await ruleGallery.value?.refresh();return;}
  if(r==='sharing'){await sharingHub.value?.refresh();return;}
  if(r==='people'&&reviewing.value){await faceReview.value?.refresh();return;}
  let result;
  if(['people','albums','tags','places','events','scenes'].includes(r)&&!selected){await readCards(n,1,false);return;}
  if(r==='jobs'){result=await service('jobs',jobPayload());if(!requests.current(n))return;showJobs(result);const status=await api('analysis-status');if(requests.current(n))analysis.value=status;return;}
  if(r==='search'){if(!searchText.value.trim()){groups.value=[];return;}result=await api('search',{query:searchText.value.trim()});}
  else if(r==='albums'&&selected)result=await api('album',{id:Number(selected.id)});
  else if(r==='events'&&selected){const event=await api('event',{id:Number(selected.id)});result={results:[{id:`event-${selected.id}`,date:event.timestamp,items:(event.photos||[]).map(p=>({...p,type:p.video?'video':'image',date:p.exif_timestamp}))}]};}
  else if(r==='tags'&&selected)result=await api('tag',{id:Number(selected.id)});
  else if(r==='places'&&selected)result=await api('place',{id:Number(selected.id)});
  else if(r==='scenes'&&selected)result=await api('scene',{id:Number(selected.id)});
  else result=await api('dates',filters());
  if(!requests.current(n))return;
  if(r==='search'&&result.fusion_search?.mode==='metadata'){
    const reason=result.fusion_search.reason;
    message.value=reason==='unsupported_language'?'当前默认 AI 模型不支持此搜索语言，已保留文字、地点与标签检索。需要中文语义搜索时，请在模型设置中安装并选择多语言模型。':reason==='no_index'?'当前可访问照片尚无有效 AI 索引，已使用文字、地点与标签检索。可在任务中生成共享索引。':'本机 AI 暂时无法完成搜索，已保留文字、地点与标签结果。请稍后重试。';
  }
  groups.value=groupsFromResponse(result);dayPages.clear();
  for(const g of groups.value)dayPages.set(g.id,g.items.length?1:0);
  if(r==='search')emit('count',{query:searchText.value.trim(),count:photos.value.length});
}
async function navigate(value){resetJobs();selectSharing.value=false;shareSelection.value=new Set();shareSource.value=null;if(loading.value)requests.cancel();route.value=value;collection.value=null;viewPhoto.value=null;editTarget.value=null;groups.value=[];cards.value=[];jobs.value=[];moreCards.value=false;if(profile.value)await execute(load);else await refresh();}
async function readCards(n,page,append){const value=await api(route.value,{page});if(!requests.current(n))return;const result=listPage(value);const rows=result.rows.map(card=>({id:card.id,locked:card.locked,title:card.title||card.name||'未命名',count:card.photo_count??card.face_count??0,cover:route.value==='people'?mediaFileName(card.face_url):card.cover_photo?.image_hash||card.cover_photos?.[0]?.image_hash||card.photos?.image_hash||'',kind:route.value==='people'?'faces':'thumbnails_big'}));cards.value=append?[...cards.value,...rows]:rows;moreCards.value=result.more;cardPage=page;}
async function loadCards(append){await execute(n=>readCards(n,append?cardPage+1:1,append));}
async function openCollection(card){collection.value={...card};cards.value=[];groups.value=[];moreCards.value=false;await execute(load);}
const back=()=>navigate(route.value);
function observeDay(element,group){if(!element||!dayObserver)return;const stamp=`${viewGeneration}:${group.id}`;if(observedDays.get(element)===stamp)return;observedDays.set(element,stamp);element.dataset.dayId=String(group.id);dayObserver.unobserve(element);dayObserver.observe(element);}
async function loadDay(group){
 const n=viewGeneration;if(loadingDays.value.has(group.id)||!group.incomplete)return;
 loadingDays.value=new Set([...loadingDays.value,group.id]);
 try{const page=(dayPages.get(group.id)||0)+1;const value=await api('date',{...filters(),id:Number(group.id),page});if(!requests.current(n))return;const index=groups.value.findIndex(g=>g.id===group.id);if(index>=0)groups.value[index]=appendPhotos(group,value);dayPages.set(group.id,page);}
 catch(e){if(requests.current(n))error.value=String(e);}
 finally{if(requests.current(n)){const next=new Set(loadingDays.value);next.delete(group.id);loadingDays.value=next;}}
}
async function search(){groups.value=[];await execute(load);}
async function setSearchMode(topk){await execute(async n=>{const user=await api('search-settings',{topk});if(!requests.current(n))return;applyProfile(user);await load(n);});}
async function setSearchSimilarity(event){const control=event.target,value=control.value;await execute(async n=>{const user=await api('search-similarity',{threshold:value===''?null:Number(value)});if(!requests.current(n))return;applyProfile(user);await load(n);});if(control.isConnected)control.value=String(profile.value?.fusion_search_min_similarity??'');}
async function createAlbum(){await execute(async n=>{await api('album-create',{title:newTitle.value.trim()});if(!requests.current(n))return;newTitle.value='';await readCards(n,1,false);message.value='相册已创建，可在照片查看器中加入照片。';});}
async function rename(){await execute(async n=>{const title=editTitle.value.trim();await api(route.value==='people'?'person-rename':'album-rename',{id:Number(editTarget.value.id),name:title,title,base_name:editTarget.value.title});if(!requests.current(n))return;collection.value.title=title;editTarget.value=null;message.value='名称已更新，手机端刷新后可见。';});}
async function scan(){resetJobs();await execute(async n=>{await service('scan');if(!requests.current(n))return;await load(n);message.value='已提交共享 AI 索引任务。';});}
async function refreshScenes(){await execute(async n=>{await api('scene-refresh');if(!requests.current(n))return;await load(n);message.value='场景任务已提交，可在任务页查看进度；索引更新后也会自动重新分类。';});}
async function repairMedia(){resetJobs();await execute(async n=>{await service('repair-media');if(!requests.current(n))return;await load(n);message.value='已提交上传媒体修复任务：读取原片信息、检测安卓实况并配对苹果 JPG/HEIC 与 MOV。已有收藏、标签和说明会保留。';});}
async function scanFaces(){resetJobs();await execute(async n=>{await service('scan-faces');if(!requests.current(n))return;await load(n);message.value='已提交共享人物任务。两端使用同一份人脸和人物，已确认姓名和归属会保留。';});}
async function clusterFaces(){resetJobs();await execute(async n=>{await service('cluster-faces');if(!requests.current(n))return;await load(n);message.value='已提交人物分组更新，已确认的姓名与归属保持。';});}
async function cancelJob(id){const key=String(id);if(cancelingJobs.value.has(key))return;cancelingJobs.value=new Set([...cancelingJobs.value,key]);try{await execute(async n=>{await service('cancel-job',{id});await load(n);});}finally{const next=new Set(cancelingJobs.value);next.delete(key);cancelingJobs.value=next;}}
watch(()=>props.query,value=>{searchText.value=value;if(profile.value&&route.value==='search'){void search();}});
watch(viewPhoto,(value,old)=>{if(!value&&old&&photoChanged.value){photoChanged.value=false;void refresh();}});
onMounted(async()=>{dayObserver=new IntersectionObserver(entries=>{for(const entry of entries){if(!entry.isIntersecting)continue;const group=groups.value.find(g=>String(g.id)===entry.target.dataset.dayId);if(group?.incomplete&&!group.items.length)void loadDay(group);}},{rootMargin:'300px'});await refresh();jobTimer=setInterval(async()=>{if(!alive||loading.value||!['jobs','scenes'].includes(route.value))return;const current=route.value,generation=viewGeneration;try{if(current==='scenes'){const value=await api('scene-status');if(requests.current(generation)&&route.value===current&&JSON.stringify(value)!==JSON.stringify(sceneStatus.value))await execute(load);}else{const poll=jobPollRequests.begin();const value=await service('jobs',jobPayload());if(jobPollRequests.current(poll)&&requests.current(generation)&&route.value===current)showJobs(value);}}catch{/* Explicit refresh displays connection failures. */}},5000);});
onUnmounted(()=>{alive=false;requests.dispose();jobPollRequests.dispose();dayObserver?.disconnect();clearInterval(jobTimer);});
</script>
<style src="../workspace.css"></style>
<style scoped>
.share-selection{gap:10px;margin:12px 0;flex-wrap:wrap}.share-choice{position:absolute;left:8px;top:8px;background:var(--color-base-100);color:var(--color-primary);padding:2px 6px;border-radius:6px;font-size:20px}

.native-cloud{position:relative;display:flex;flex-direction:column;min-height:0;overflow:auto;height:100%;padding:18px 22px}.native-header{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-shrink:0}.native-header h1{margin-bottom:4px}.native-cloud nav button{color:var(--color-base-content);opacity:.8}.native-cloud nav button.active{color:var(--color-primary);opacity:1}.native-cloud nav{flex-shrink:0}.cloud-search-tools{margin:12px 0 22px}.cloud-search-tools label{display:flex;align-items:center;gap:12px}.cloud-search-tools select{width:auto}.cloud-search-tools small{display:block}.cloud-card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:16px;margin-top:18px}.cloud-card{overflow:hidden;text-align:left;background:var(--color-base-200);border:1px solid var(--fusion-line);padding-bottom:12px;cursor:pointer}.cloud-card .cloud-media{height:150px}.cloud-card strong,.cloud-card>small{display:block;padding:8px 12px 0}.cloud-photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:5px}.cloud-photo{position:relative;aspect-ratio:1;overflow:hidden;cursor:pointer}.cloud-date-group{margin:12px 0 24px}.cloud-date-group .section-head{margin-bottom:8px}.cloud-date-group h2{margin:0}.photo-badge{position:absolute;bottom:6px;left:6px;padding:2px 6px;border-radius:6px;background:#0009;color:white;font-size:12px}.cloud-more{align-self:center;margin:14px auto;display:block}.cloud-empty{text-align:center;padding:40px 18px}.cloud-loading{display:flex;align-items:center;justify-content:center;gap:8px;margin:25px}.collection-header{display:flex;gap:14px;align-items:center;margin-bottom:12px}.collection-header h2{flex:1;margin:0}.cloud-rename{margin-bottom:15px}.cloud-jobs{display:grid;gap:12px}.cloud-jobs .progress{margin:8px 0}.native-cloud :deep(.cloud-lightbox){position:fixed;top:40px}.embedded :deep(.cloud-lightbox){position:absolute;top:0}.embedded{flex:1;width:100%}@media(max-width:850px){.native-header{align-items:flex-start;flex-direction:column}.native-header .inline{flex-wrap:wrap}.native-cloud{padding:14px}.cloud-photo-grid{grid-template-columns:repeat(auto-fill,minmax(120px,1fr))}}
</style>
