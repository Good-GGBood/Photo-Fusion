<template>
  <section class="face-review" aria-label="人物整理">
    <header class="section-head"><div><h2>人物整理</h2><small>使用相册同一份人脸和人物。确认后的姓名及归属会保留，原片不会被改写。</small></div><button class="btn btn-sm rounded-box" @click="emit('close')">← 返回人物图集</button></header>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p><p v-if="message" class="notice" role="status">{{ message }}</p>
    <div class="inline"><button class="btn btn-sm rounded-box" :class="{ 'btn-primary':inferred }" :disabled="loading" @click="switchMode(true)">自动分组待确认</button><button class="btn btn-sm rounded-box" :class="{ 'btn-primary':!inferred }" :disabled="loading" @click="switchMode(false)">未识别人脸</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="refresh">刷新</button></div>
    <div class="fusion-panel face-target"><label>归到已有的人物<select class="select rounded-box" v-model="chosen"><option :value="0">新建人物或逐张确认自动分组</option><option v-for="person in people" :key="person.id" :value="person.id">{{ person.name }} · #{{ person.id }} · {{ person.fusion_library }}</option></select></label><button v-if="morePeople" class="btn btn-sm rounded-box" :disabled="loading" @click="loadMorePeople">加载更多人物</button><label v-if="!chosen">新人物姓名<input class="input rounded-box" v-model="newName" maxlength="150" placeholder="填写姓名后点人脸下方的“归类”" /></label></div>
    <div class="face-cards"><article v-for="face in rows" :key="face.id" class="fusion-panel"><CloudMedia :user-id="userId" :hash="mediaFileName(face.face_url)" kind="faces" /><strong>{{ face.person_name || '未识别' }} · #{{ face.id }}</strong><small v-if="inferred">自动分组 · 待确认</small><div class="inline"><button v-if="inferred" class="btn btn-sm rounded-box" :disabled="loading" @click="label(face,'accept')">确认</button><button class="btn btn-sm rounded-box" :disabled="loading || (!chosen && !newName.trim())" @click="label(face,'assign')">归类</button><button v-if="inferred" class="btn btn-sm rounded-box" :disabled="loading" @click="label(face,'reject')">移回未识别</button></div></article></div>
    <p v-if="!loading && !error && !rows.length">{{ inferred ? '没有待确认的自动分组。' : '没有未识别人脸。' }}</p>
    <div class="inline"><small>第 {{ page }} 页 · {{ total }} 张人脸</small><button class="btn btn-sm rounded-box" :disabled="loading || page<=1" @click="load(page-1)">上一页</button><button class="btn btn-sm rounded-box" :disabled="loading || !more" @click="load(page+1)">下一页</button></div>
    <section class="fusion-panel face-merge"><h3>合并人物</h3><small>保留目标人物的姓名和编号。不同图库、同一照片内同时出现的两个人物不能合并。</small><label>要归入的人物<select class="select rounded-box" v-model="source"><option :value="0">请选择</option><option v-for="person in people" :key="person.id" :value="person.id">{{ person.name }} · #{{ person.id }} · {{ person.fusion_library }}</option></select></label><label>保留的人物<select class="select rounded-box" v-model="target"><option :value="0">请选择</option><option v-for="person in people" :key="person.id" :value="person.id">{{ person.name }} · #{{ person.id }} · {{ person.fusion_library }}</option></select></label><button class="btn btn-sm rounded-box" :disabled="loading || !source || !target || source===target" @click="previewMerge">预览合并</button><div v-if="mergePreview" class="notice"><p>将“{{ mergePreview.source.name }}”（#{{ mergePreview.source.id }}）归入“{{ mergePreview.target.name }}”（#{{ mergePreview.target.id }}）。</p><button class="btn btn-sm btn-primary rounded-box" :disabled="loading" @click="merge">确认合并</button><button class="btn btn-sm rounded-box" :disabled="loading" @click="mergePreview=null">取消</button></div></section>
    <p v-if="loading" role="status">正在读取或更新人物…</p>
  </section>
</template>
<script setup>
import { onMounted,onUnmounted,ref,watch } from 'vue';
import CloudMedia from './CloudMedia.vue';
import {latestRequest,mediaFileName,listPage} from './catalog.mjs';
const props=defineProps({api:{type:Function,required:true},userId:{type:Number,required:true}}),emit=defineEmits(['close','changed']);
const rows=ref([]),people=ref([]),page=ref(1),total=ref(0),more=ref(false),morePeople=ref(false),peoplePage=ref(1),inferred=ref(true),loading=ref(false),error=ref(''),message=ref(''),chosen=ref(0),newName=ref(''),source=ref(0),target=ref(0),mergePreview=ref(null);
const requests=latestRequest();
async function work(operation){const n=requests.begin();loading.value=true;error.value='';message.value='';try{await operation(n);}catch(e){if(requests.current(n))error.value=String(e?.message||e);}finally{if(requests.current(n))loading.value=false;}}
async function readFaces(n,next=1){const value=await props.api('faces',{page:next,inferred:inferred.value});if(!requests.current(n))return;if(!Array.isArray(value?.results)||!Number.isSafeInteger(value.count))throw new Error('人脸结果无效，请刷新');rows.value=value.results;page.value=next;total.value=value.count;more.value=!!value.next;}
async function readPeople(n,next=1){const value=await props.api('people',{page:next});if(!requests.current(n))return;const result=listPage(value);people.value=next===1?result.rows:[...people.value,...result.rows];peoplePage.value=next;morePeople.value=result.more;}
const load=next=>work(n=>readFaces(n,next));
const refresh=()=>work(n=>Promise.all([readFaces(n),readPeople(n)]));
const loadMorePeople=()=>work(n=>readPeople(n,peoplePage.value+1));
async function switchMode(value){inferred.value=value;await load(1);}
async function label(face,action){await work(async n=>{
  if(!/^[a-f0-9]{64}$/.test(face.fusion_revision||''))throw new Error('人脸版本已过期，请刷新');
  const proofs={faces:{[face.id]:face.fusion_revision}};let id=action==='accept'?face.person:action==='assign'?chosen.value:0;let name=action==='reject'?'Unknown - Other':newName.value.trim();
  if(id){const person=await props.api('person',{id});if(!requests.current(n))return;if(action==='accept'&&person.name!==face.person_name)throw new Error('人物姓名已更改，请刷新后重新确认');name=person.name;proofs.persons={[id]:person.fusion_revision};}
  await props.api('face-label',{face_ids:[face.id],person_name:name,...id?{person_id:id}:{},fusion_preconditions:proofs,fusion_operation_id:crypto.randomUUID()});
  if(!requests.current(n))return;emit('changed');await Promise.all([readFaces(n,page.value),readPeople(n)]);message.value=action==='reject'?'已移回未识别，自动分析不会把它重新归入人物。':'人物归属已保存，手机同步后可见。';
});}
async function previewMerge(){await work(async n=>{const [a,b]=await Promise.all([props.api('person',{id:source.value}),props.api('person',{id:target.value})]);if(requests.current(n))mergePreview.value={source:a,target:b};});}
async function merge(){const value=mergePreview.value;if(!value)return;await work(async n=>{await props.api('person-merge',{source:value.source.id,target:value.target.id,fusion_preconditions:{persons:{[value.source.id]:value.source.fusion_revision,[value.target.id]:value.target.fusion_revision}},fusion_operation_id:crypto.randomUUID()});if(!requests.current(n))return;mergePreview.value=null;source.value=0;target.value=0;emit('changed');await Promise.all([readFaces(n),readPeople(n)]);message.value='人物已合并，保留目标人物的姓名和编号。';});}
watch([source,target],()=>mergePreview.value=null);
onMounted(refresh);onUnmounted(()=>requests.dispose());defineExpose({refresh});
</script>
<style scoped>
.face-review{margin-top:16px}.face-review h2,.face-review h3{margin:0}.face-target,.face-merge{display:flex;flex-direction:column;gap:12px;margin:14px 0}.face-target label,.face-merge label{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.face-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:12px;margin:16px 0}.face-cards article{display:flex;flex-direction:column;gap:10px;overflow:hidden}.face-cards .cloud-media{height:170px}.face-cards .inline{flex-wrap:wrap}
</style>
