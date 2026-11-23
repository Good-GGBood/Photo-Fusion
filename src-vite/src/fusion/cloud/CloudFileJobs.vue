<template>
  <section class="cloud-jobs" aria-label="原片与文件夹任务">
    <div class="section-head"><h2>原片与文件夹任务</h2><button class="btn btn-xs rounded-box" :disabled="busy" @click="load">刷新文件任务</button></div>
    <p>电脑的文件复制、选择文件、拖入、剪贴板和网址导入，以及电脑相册、智能图库和手机的重命名、移动及永久删除共用这些文件任务。关闭窗口后保留进度，重新打开相册后继续恢复。</p>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p><p v-if="!jobs.length">暂无原片与文件夹任务。</p>
    <article v-for="job in jobs" :key="job.id" class="fusion-panel">
      <div class="section-head"><strong>{{ operationLabel(job.operation) }} · {{ job.file_name }}</strong><span>{{ stateLabel(job.state) }}</span></div>
      <p v-if="job.result?.position">目标文件：{{ job.result.position.name }}</p>
      <p v-else-if="job.result?.path">目标位置：{{ job.result.path }}</p>
      <p v-if="job.error" class="notice error">{{ job.error.message }} {{ job.error.recovery_message }}</p>
      <p v-for="warning in job.result?.warnings || []" :key="warning" class="notice">{{ warning }}</p>
      <button v-if="!job.finished && !job.result" class="btn btn-xs rounded-box" :disabled="busy" @click="action(job,'file-cancel')">取消任务</button>
      <button v-if="job.state==='needs_attention'" class="btn btn-xs rounded-box" :disabled="busy" @click="action(job,'file-retry')">重试恢复</button>
    </article>
  </section>
</template>
<script setup>
import { onMounted,onUnmounted,ref,watch } from 'vue';
const props=defineProps({api:Function,scope:[String,Number]});
const jobs=ref([]),error=ref(''),busy=ref(false);let timer,alive=true,generation=0;
const operationLabel=value=>({rename:'重命名',move:'移动',copy:'复制',import:'导入',delete:'永久删除',trash_folder:'回收目录',restore_folder:'还原目录'}[value]||value);
const stateLabel=value=>({queued:'等待处理',prepared:'已保存恢复记录',moving:'整理中',committed:'清理旧位置',done:'已完成',failed:'未完成',cancelled:'已取消',needs_attention:'需要检查恢复',recovering:'正在恢复'}[value]||value);
async function load(){if(!alive||busy.value)return;const n=++generation;busy.value=true;try{const value=await props.api('file-jobs');if(alive&&n===generation){jobs.value=value.results||[];error.value='';}}catch(e){if(alive&&n===generation)error.value=String(e);}finally{if(alive&&n===generation)busy.value=false;}}
async function action(job,action){if(!alive||busy.value)return;const n=++generation;busy.value=true;try{await props.api(action,{id:job.id});}catch(e){if(alive&&n===generation)error.value=String(e);}finally{if(alive&&n===generation)busy.value=false;}if(alive&&n===generation)await load();}
onMounted(()=>{void load();timer=setInterval(load,3000);});watch(()=>props.scope,()=>{jobs.value=[];error.value='';generation++;busy.value=false;void load();});onUnmounted(()=>{alive=false;generation++;clearInterval(timer);});
</script>
