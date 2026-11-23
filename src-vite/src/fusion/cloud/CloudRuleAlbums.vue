<template>
  <section aria-label="规则智能相册" class="rule-albums">
    <header class="section-head"><div><h2>{{ album?.title || '规则智能相册' }}</h2><small>与电脑资料库使用相同规则。请在“资料库”的规则智能相册中创建或编辑条件。</small></div><div class="inline"><button v-if="selected" class="btn btn-sm rounded-box" @click="back">← 返回规则相册</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="refresh">刷新结果</button></div></header>
    <p v-if="error" role="alert" class="notice error">{{ error }} 请刷新后重试。</p>
    <p v-if="loading" role="status">正在读取桌面规则…</p>
    <template v-if="!selected">
      <div class="rule-cards"><button v-for="card in cards" :key="card.id" class="rule-card rounded-box" @click="open(card)"><CloudMedia :user-id="userId" :hash="card.cover_photos?.[0]?.image_hash || ''" kind="thumbnails_big" /><strong>{{ card.title }}</strong><small>{{ card.library_name }} · {{ card.error ? '请在电脑检查规则' : `${card.photo_count} 项` }}</small><p v-if="card.error">{{ card.error }}</p></button></div>
      <p v-if="!loading && !error && !cards.length">尚未保存规则相册。请在资料库中创建。</p>
    </template>
    <template v-else>
      <div v-if="album" class="fusion-panel"><p>{{ album.description }}</p><strong>{{ album.match==='all'?'满足全部条件':'满足任一条件' }}</strong><ul><li v-for="(rule,index) in album.rules" :key="index">{{ ruleText(rule) }}</li></ul></div>
      <div class="rule-photos"><button v-for="photo in photos" :key="photo.id" class="rounded-box" @click="view=photo" aria-label="查看照片"><CloudMedia :user-id="userId" :hash="photo.image_hash" :kind="photo.type==='video'?'thumbnails_big':'square_thumbnails'" /></button></div>
      <p v-if="!loading && !error && !photos.length">没有符合规则的照片。</p>
    </template>
    <div class="inline rule-pages"><small>第 {{ history.length+1 }} 页 · 本页 {{ selected?photos.length:cards.length }} / 共 {{ total }} {{ selected?'张照片':'个规则相册' }}</small><button class="btn btn-sm rounded-box" :disabled="loading || !history.length || !!error" @click="previous">上一页</button><button class="btn btn-sm rounded-box" :disabled="loading || !next || !!error" @click="advance">下一页</button></div>
    <CloudPhotoViewer v-if="view" :photo="view" :photos="photos" :user-id="userId" :context-scope="contextScope" :api="api" :favorite-min="favoriteMin" @close="closeViewer" @navigate="view=$event" @changed="changed=true" />
  </section>
</template>
<script setup>
import { onMounted, onUnmounted, ref } from 'vue';
import CloudMedia from './CloudMedia.vue';
import CloudPhotoViewer from './CloudPhotoViewer.vue';
import { latestRequest } from './catalog.mjs';
import { ruleText, smartPage } from './smart.mjs';
const props=defineProps({api:{type:Function,required:true},userId:{type:Number,required:true},contextScope:{type:[String,Number],default:null},favoriteMin:{type:Number,default:1}});
const cards=ref([]),photos=ref([]),album=ref(null),selected=ref(null),loading=ref(false),error=ref(''),next=ref(null),cursor=ref(null),history=ref([]),total=ref(0),view=ref(null),changed=ref(false);
const requests=latestRequest();
async function load(value=null){const n=requests.begin();loading.value=true;error.value='';try{const raw=await props.api(selected.value?'smart-album':'smart-albums',{...(selected.value?{id:selected.value.id}:{}),cursor:value});if(!requests.current(n))return;const page=smartPage(raw,selected.value?.id);cards.value=selected.value?[]:page.results;photos.value=selected.value?page.results:[];album.value=page.album||null;next.value=page.next_cursor;total.value=page.count;cursor.value=value;}catch(e){if(requests.current(n))error.value=String(e?.message||e);}finally{if(requests.current(n))loading.value=false;}}
async function refresh(){history.value=[];cursor.value=null;cards.value=[];photos.value=[];album.value=null;next.value=null;await load();}
async function open(card){selected.value=card;await refresh();}
async function back(){selected.value=null;view.value=null;await refresh();}
async function advance(){if(!next.value||loading.value||error.value)return;const old=cursor.value;await load(next.value);if(!error.value)history.value.push(old);}
async function previous(){if(!history.value.length||loading.value||error.value)return;const old=history.value.at(-1);await load(old);if(!error.value)history.value.pop();}
function closeViewer(){view.value=null;if(changed.value){changed.value=false;void refresh();}}
onMounted(refresh);onUnmounted(()=>requests.dispose());
defineExpose({refresh});
</script>
<style scoped>
.rule-albums{margin-top:16px}.rule-albums h2{margin:0 0 8px}.rule-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:16px;margin-top:18px}.rule-card{background:var(--color-base-200);overflow:hidden;text-align:left;padding-bottom:12px;border:1px solid var(--fusion-line)}.rule-card .cloud-media{height:150px}.rule-card strong,.rule-card small,.rule-card p{display:block;margin:10px 12px 0}.rule-photos{display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:5px;margin-top:16px}.rule-photos button{aspect-ratio:1;overflow:hidden}.rule-pages{margin:20px 0;flex-wrap:wrap}.rule-albums li{margin:6px 0}
</style>
