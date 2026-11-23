<template>
  <section class="file-manager" aria-label="原片文件整理">
    <h3>原片文件整理</h3>
    <p class="text-xs">改名、移动会处理这张照片的实况资源和 XMP、AAE 附属文件，保留标签、说明与照片编号。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <template v-if="pending && !job">
      <p>上次提交结果尚未确认。继续查询同一任务，不会重复整理。</p>
      <button class="btn btn-sm rounded-box" :disabled="busy" @click="submitPending">继续查询任务</button>
      <button class="btn btn-xs rounded-box" :disabled="busy" @click="discardPending">关闭暂存并读取电脑状态</button>
    </template>
    <template v-else-if="job">
      <p role="status">{{ stateLabel(job.state) }}<span v-if="job.result?.position"> · {{ job.result.position.name }}</span></p>
      <p v-if="job.error" class="notice error">{{ job.error.message }} {{ job.error.recovery_message }}</p>
      <p v-for="warning in job.result?.warnings || []" :key="warning" class="notice">{{ warning }}</p>
      <button v-if="!job.finished && !job.result" class="btn btn-sm rounded-box" :disabled="busy" @click="jobAction('file-cancel')">取消任务</button>
      <button v-if="job.state==='needs_attention'" class="btn btn-sm rounded-box" :disabled="busy" @click="jobAction('file-retry')">重试恢复</button>
      <button v-if="job.finished && job.state!=='needs_attention' && !job.result?.deleted" class="btn btn-sm rounded-box" :disabled="busy" @click="reset">继续整理</button>
    </template>
    <template v-else-if="source">
      <p>当前：{{ source.position.name }}</p>
      <template v-if="!source.position.trashed">
        <label>操作<select v-model="operation" aria-label="文件整理操作" class="select select-sm rounded-box" :disabled="busy" @change="preview=null"><option value="rename">重命名原片</option><option value="move">移动原片</option></select></label>
        <label v-if="operation==='rename'">新文件名<input v-model="name" class="input input-sm rounded-box" :disabled="busy" @input="preview=null" maxlength="255" /></label>
        <template v-else>
          <div class="inline"><button class="btn btn-xs rounded-box" :disabled="busy || !folderStack.length" @click="folderBack">← 上一级</button><span>{{ folderStack.at(-1)?.name || '原片目录' }}</span></div>
          <p v-if="!listing?.folders.length">此处没有下级文件夹。</p>
          <button v-for="item in listing?.folders || []" :key="item.path" class="btn btn-xs rounded-box" :disabled="busy" @click="openFolder(item)">📁 {{ item.name }}</button>
          <p>目标：{{ folderStack.at(-1)?.name || '请选择文件夹' }}</p>
          <label>同名时<select v-model="conflict" class="select select-sm rounded-box" @change="preview=null"><option value="rename">自动追加序号，保留两份</option><option value="skip">跳过此次移动</option></select></label>
        </template>
        <button class="btn btn-sm rounded-box" :disabled="busy || (operation==='move' && !folderStack.length) || !name.trim()" @click="makePreview">预览文件操作</button>
        <p v-if="preview" role="status">{{ preview.skipped?'同名文件已存在，此次会跳过':preview.unchanged?'位置和名称没有变化':`将处理 ${preview.resources} 个资源，目标文件名：${preview.position?.name}` }}</p>
        <button v-if="preview && !preview.unchanged" class="btn btn-sm btn-primary rounded-box" :disabled="busy" @click="confirm">确认{{ operation==='rename'?'重命名':'移动' }}</button>
      </template>
      <template v-else>
        <p>照片已在回收站。永久删除会移除原片及其配套资源，不能通过相册还原。</p>
        <button class="btn btn-sm btn-error rounded-box" :disabled="busy" @click="permanentDelete">永久删除原片…</button>
      </template>
    </template>
    <button v-else class="btn btn-xs rounded-box" :disabled="busy" @click="reset">重新读取文件状态</button>
  </section>
</template>
<script setup>
import { computed,onMounted,onUnmounted,ref } from 'vue';
import { ask } from '@tauri-apps/plugin-dialog';
const props=defineProps({api:Function,photoId:String,accountScope:{type:[String,Number],default:'default'}});
const emit=defineEmits(['changed','deleted']);
const source=ref(null),operation=ref('rename'),name=ref(''),conflict=ref('rename'),listing=ref(null),folderStack=ref([]),preview=ref(null),job=ref(null),pending=ref(null),busy=ref(false),error=ref('');
const storageKey=computed(()=>`photo-fusion-file-request-v1:${String(props.accountScope)}:${props.photoId}`);
let alive=true,timer,requestGeneration=0;
const stateLabel=value=>({queued:'等待电脑处理',prepared:'已保存恢复记录',moving:'正在整理原片',committed:'正在清理旧位置',done:'已完成',failed:'未完成，原位置已保留',cancelled:'已取消',needs_attention:'需要检查恢复',recovering:'正在恢复'}[value]||value);
const current=generation=>alive&&generation===requestGeneration;
function schedulePoll(delay=1000){
  clearTimeout(timer);
  if(alive&&!busy.value&&job.value&&!job.value.finished)timer=setTimeout(poll,delay);
}
async function run(action){
  if(!alive||busy.value)return;
  const generation=++requestGeneration;
  clearTimeout(timer);busy.value=true;error.value='';
  try{await action(generation);}
  catch(e){if(alive)error.value=String(e?.message||e);}
  finally{if(alive){busy.value=false;schedulePoll();}}
}
async function reset(){
  await run(async generation=>{
    job.value=null;preview.value=null;source.value=null;
    const value=await props.api('file-source',{photo_id:props.photoId});
    if(!current(generation))return;
    source.value=value;name.value=value.position.name;folderStack.value=[];
    await readFolders(generation);
  });
}
async function readFolders(generation){
  preview.value=null;
  const value=await props.api('file-folders',{photo_id:props.photoId,...folderStack.value.length?{folder:folderStack.value.at(-1).path}:{}});
  if(current(generation))listing.value=value;
}
async function openFolder(item){await run(async generation=>{folderStack.value.push(item);await readFolders(generation);});}
async function folderBack(){await run(async generation=>{folderStack.value.pop();await readFolders(generation);});}
function request(){return {photo_id:props.photoId,operation:operation.value,base:source.value.position,...operation.value==='rename'?{name:name.value}:{target_folder:folderStack.value.at(-1)?.path,on_conflict:conflict.value}};}
async function makePreview(){await run(async generation=>{const value=await props.api('file-preview',request());if(current(generation))preview.value=value;});}
function store(value){pending.value=value;if(value)localStorage.setItem(storageKey.value,JSON.stringify(value));else localStorage.removeItem(storageKey.value);}
function accept(value,expectedGeneration=requestGeneration,retry=false){
  if(!current(expectedGeneration))return;
  const previous=job.value;
  if(previous?.id===value.id&&previous.finished&&!value.finished&&!(retry&&previous.state==='needs_attention'))return;
  requestGeneration++;clearTimeout(timer);job.value=value;error.value='';store(null);
  if(value.state==='done'){emit('changed');if(value.result?.deleted)emit('deleted');}
  schedulePoll();
}
async function poll(){
  if(!alive||busy.value||!job.value||job.value.finished)return;
  const generation=++requestGeneration,id=job.value.id;
  try{
    const value=await props.api('file-job',{id});
    if(current(generation)&&job.value?.id===id)accept(value,generation);
  }catch(e){
    if(current(generation)){error.value=`暂时无法查询任务：${String(e)}。重新打开文件任务可继续查看。`;schedulePoll(5000);}
  }
}
async function submitPending(){await run(async generation=>accept(await props.api('file-apply',pending.value),generation));}
async function discardPending(){
  if(!alive||busy.value||!await ask('关闭本机暂存不会取消电脑已受理的任务；请在“任务→原片文件任务”查看它的结果。确定重新读取电脑状态？',{title:'关闭未确认的提交',kind:'warning'})||!alive||busy.value)return;
  store(null);await reset();
}
async function confirm(){
  if(!alive||busy.value)return;
  store({...request(),operation_id:`desktop-file-${crypto.randomUUID()}`});await submitPending();
}
async function permanentDelete(){
  if(!alive||busy.value||!await ask('永久删除电脑上的这张原片及配套资源？照片须先在回收站，此操作不能还原。',{title:'永久删除原片',kind:'warning'})||!alive||busy.value)return;
  store({photo_id:props.photoId,operation:'delete',permanent:true,base:source.value.position,operation_id:`desktop-file-${crypto.randomUUID()}`});await submitPending();
}
async function jobAction(action){await run(async generation=>accept(await props.api(action,{id:job.value.id}),generation,action==='file-retry'));}
onMounted(async()=>{try{const value=JSON.parse(localStorage.getItem(storageKey.value)||'null');if(value?.photo_id===props.photoId)pending.value=value;}catch{/* Ignore an invalid local draft; the server keeps accepted job receipts. */}if(!pending.value)await reset();});
onUnmounted(()=>{alive=false;requestGeneration++;clearTimeout(timer);});
</script>
<style scoped>
.file-manager{margin-top:18px;border-top:1px solid var(--fusion-line);padding-top:12px}.file-manager label{display:flex;flex-direction:column;gap:6px;margin:10px 0}.file-manager button{margin:4px}.file-manager p{overflow-wrap:anywhere}.file-manager .input,.file-manager .select{width:100%;background:var(--color-base-200);color:var(--color-base-content);border:1px solid var(--fusion-line);font:inherit;padding:8px}
</style>
