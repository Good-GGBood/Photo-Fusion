<template>
  <div>
    <article class="fusion-panel task-row" v-for="job in jobs" :key="job.id">
      <div class="section-head"><strong>{{ job.job_type_str || '图库任务' }}</strong><span>{{ phase(job) }}</span></div>
      <small>{{ job.fusion_job?.library_name }}</small>
      <p>{{ job.progress_step }} {{ job.progress_target ? `${job.progress_current || 0} / ${job.progress_target}` : '' }}</p>
      <p v-if="taskDetail(job)" class="notice error" role="alert">{{ taskDetail(job) }}</p>
      <progress v-if="job.progress_target" class="progress progress-primary" :value="job.progress_current || 0" :max="job.progress_target" />
      <div class="task-actions"><button class="btn btn-sm rounded-box" @click="$emit('details',job.id)">任务详情 · {{ job.fusion_job?.error_count ?? job.result?.error_count ?? 0 }} 条错误</button>
        <button v-if="!job.finished && !job.failed && !job.cancelled" class="btn btn-sm rounded-box" :disabled="loading || pendingCancel?.has(String(job.id))" @click="$emit('cancel',job.id)">{{ pendingCancel?.has(String(job.id)) ? '正在取消…' : '取消任务' }}</button></div>
    </article>
    <p v-if="!loading && !jobs.length">这一页没有图库处理任务。</p>
    <footer class="task-actions"><button class="btn btn-sm rounded-box" :disabled="loading || page===1" @click="$emit('page',page-1)">上一页</button>
      <span>第 {{ page }} 页 · 共 {{ count }} 项</span><button class="btn btn-sm rounded-box" :disabled="loading || !more" @click="$emit('page',page+1)">下一页</button></footer>
    <small>翻页时保留这批任务；点击上方“刷新”可查看新提交的任务。</small>
  </div>
</template>
<script setup>
defineProps({jobs:{type:Array,required:true},loading:Boolean,page:Number,count:Number,more:Boolean,pendingCancel:{type:Object,default:()=>new Set()}});
defineEmits(['details','cancel','page']);
function phase(job){return ({preparing:'准备照片清单',queued:'排队中',processing:'处理中',waiting:'等待重试',done:'完成',failed:'失败',cancelled:'已取消',needs_attention:'需要检查恢复',recovering:'正在恢复'})[job.fusion_job?.phase || job.fusion_job?.state] || (job.failed?'失败':job.cancelled?'已取消':job.finished?'完成':job.started_at?'处理中':'排队中');}
function taskDetail(job){const value=job.fusion_job?.detail ?? job.result?.error ?? job.error?.message ?? job.error;return typeof value==='string' ? value : ''; }
</script>
<style scoped>
.task-row{margin:12px 0;padding:14px}.task-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.task-row progress{margin:8px 0}
</style>
