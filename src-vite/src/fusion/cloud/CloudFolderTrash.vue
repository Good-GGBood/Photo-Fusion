<template>
  <section class="fusion-panel p-4 rounded-box" aria-label="目录回收站">
    <div class="flex gap-3 items-center"><h2 class="font-semibold flex-1">已回收的目录</h2><button class="btn btn-sm rounded-box" :disabled="busy" @click="refresh">刷新目录</button></div>
    <p class="text-sm opacity-70 my-2">原片仍保存在原目录；整组还原会保留标签、人物和 AI 索引。原先已回收或后来再次回收的照片保持原状态。</p>
    <p v-if="error" class="text-error" role="alert">{{ error }}</p><p v-if="message" role="status">{{ message }}</p>
    <p v-if="!busy && !groups.length" class="text-sm opacity-60">暂无已回收目录。</p>
    <article v-for="group in groups" :key="group.id" class="border border-base-300 rounded-box p-3 my-2">
      <strong>{{ group.name }}</strong><p class="text-sm break-all opacity-70">{{ group.path }}</p>
      <p class="text-sm my-2">可整组还原 {{ group.restorable_photos }} 项{{ group.active ? ' · 目录已回收' : ' · 部分照片已单独处理' }}{{ group.available ? '' : ' · 原目录不可用，请连接原磁盘' }}</p>
      <div class="flex gap-2"><button class="btn btn-sm btn-primary rounded-box" :disabled="busy || !group.available" @click="restore(group)">还原目录</button><button v-if="group.active" class="btn btn-sm btn-ghost text-error rounded-box" :disabled="busy || !group.available" @click="pending=group">永久删除目录…</button></div>
      <div v-if="pending?.id===group.id" class="alert my-2 block" role="alertdialog" aria-label="永久删除目录确认">
        <p>将永久删除整个目录及其原片、视频、附属文件、空目录和管理记录，无法撤销。请确认已有备份。</p>
        <div class="flex gap-2 mt-2"><button class="btn btn-sm btn-error rounded-box" :disabled="busy" @click="purge(group)">确认永久删除整个目录</button><button class="btn btn-sm rounded-box" :disabled="busy" @click="pending=null">取消</button></div>
      </div>
    </article>
  </section>
</template>
<script setup>
import {onMounted,onUnmounted,ref,watch} from 'vue';
import {invoke} from '@tauri-apps/api/core';
import {libConfig} from '@/common/config';
const emit=defineEmits(['changed']);
const groups=ref([]),busy=ref(false),error=ref(''),message=ref(''),pending=ref(null);
let generation=0,alive=true;
onUnmounted(()=>{alive=false;generation++;});
async function refresh(){const n=++generation,libraryId=libConfig._libraryId;busy.value=true;error.value='';try{const rows=await invoke('list_folder_trash',{libraryId});if(alive&&n===generation)groups.value=rows;}catch(e){if(alive&&n===generation)error.value=String(e);}finally{if(alive&&n===generation)busy.value=false;}}
async function act(group,permanent){const libraryId=libConfig._libraryId;busy.value=true;error.value='';message.value='';try{const result=permanent?await invoke('delete_folder_permanently',{libraryId,folderPath:group.path,expectedRecycleGroupId:group.id}):await invoke('restore_folder_trash',{libraryId,groupId:group.id});if(!alive||libraryId!==libConfig._libraryId)return;message.value=permanent?'目录已永久删除。':`目录已还原，本次恢复 ${result.result?.photos??0} 项。`;pending.value=null;emit('changed');}catch(e){if(alive)error.value=String(e);}finally{if(alive)await refresh();}}
const restore=group=>act(group,false),purge=group=>act(group,true);
watch(()=>libConfig._libraryId,()=>{groups.value=[];pending.value=null;message.value='';refresh();});
onMounted(refresh);defineExpose({refresh});
</script>
