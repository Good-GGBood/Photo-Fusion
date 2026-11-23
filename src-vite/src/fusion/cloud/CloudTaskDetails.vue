<template>
  <div class="task-history-backdrop" role="dialog" aria-modal="true" aria-label="任务详情">
    <section class="fusion-panel rounded-box task-history">
      <header><h2>任务详情</h2><button class="btn btn-sm" @click="$emit('close')">关闭</button></header>
      <p v-if="job"><strong>{{ job.job_type_str }}</strong><br />{{ job.fusion_job?.library_name }} · {{ job.progress_current }} / {{ job.progress_target }}<br /><span>状态：{{ phase(job) }}</span></p>
      <p v-if="job && detail(job)" class="notice error" role="alert">{{ detail(job) }}</p>
      <p v-if="job" class="task-identifier">任务编号：{{ job.job_id }}</p>
      <p v-if="error" role="alert">{{ error }}<span v-if="job">，仍显示上一次读取的内容。</span></p>
      <button class="btn btn-sm" :disabled="loading" @click="refresh">刷新任务</button>
      <p v-if="loading" role="status">读取中…</p>
      <template v-if="job">
        <p>{{ job.progress_step }}</p><h3>错误记录：{{ page.count }} 条</h3>
        <ol :start="offset + 1"><li v-for="(item,index) in page.rows" :key="offset+index">{{ errorMessage(item) }}</li></ol>
        <p v-if="!page.rows.length && !error">这一页没有错误记录。</p>
      </template>
      <footer><button class="btn btn-sm" :disabled="loading || !offset" @click="turn(Math.max(0,offset-25))">上一页</button>
        <button class="btn btn-sm" :disabled="loading || page.next===null" @click="turn(page.next)">下一页</button></footer>
    </section>
  </div>
</template>
<script setup>
import { computed,onUnmounted,ref,watch } from 'vue';
import { errorMessage,errorPage } from './job-history.mjs';
const props=defineProps({jobId:{type:Number,required:true},service:{type:Function,required:true},scope:[String,Number]});
defineEmits(['close']);
const job=ref(null),offset=ref(0),loading=ref(false),error=ref('');let generation=0,alive=true;
const page=computed(()=>errorPage(job.value,offset.value));
function phase(value){return ({preparing:'准备照片清单',queued:'排队中',processing:'处理中',waiting:'等待重试',done:'完成',failed:'失败',cancelled:'已取消',needs_attention:'需要检查恢复',recovering:'正在恢复'})[value?.fusion_job?.phase || value?.fusion_job?.state] || (value?.failed?'失败':value?.cancelled?'已取消':value?.finished?'完成':'排队中');}
function detail(value){const raw=value?.fusion_job?.detail ?? value?.result?.error ?? value?.error?.message ?? value?.error;return typeof raw==='string' ? raw : ''; }
async function load(){const n=++generation;loading.value=true;error.value='';try{const value=await props.service('job',{id:props.jobId,offset:offset.value});if(alive&&n===generation)job.value=value;}catch(e){if(alive&&n===generation)error.value=String(e?.message||e);}finally{if(alive&&n===generation)loading.value=false;}}
async function turn(value){if(value===null||loading.value)return;offset.value=value;job.value=null;await load();}
async function refresh(){if(loading.value)return;if(offset.value)job.value=null;offset.value=0;await load();}
watch(()=>[props.jobId,props.scope],()=>{job.value=null;offset.value=0;void load();},{immediate:true});
onUnmounted(()=>{alive=false;generation++;});
</script>
<style scoped>
.task-history-backdrop{position:fixed;inset:40px 0 0;z-index:1100;display:grid;place-items:center;background:var(--color-base-200)}.task-history{width:min(720px,95vw);max-height:85vh;overflow:auto;padding:20px}.task-history header,.task-history footer{display:flex;justify-content:space-between;align-items:center;gap:12px}.task-history ol{padding-left:24px;overflow-wrap:anywhere}.task-history li{margin:12px 0;white-space:pre-wrap;user-select:text}.task-identifier{font-size:.85em;overflow-wrap:anywhere}
</style>
