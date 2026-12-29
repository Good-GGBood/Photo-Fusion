<template>
  <section v-if="state || error" class="fusion-panel rounded-box p-3 border border-base-content/10 bg-base-200 space-y-2">
    <div class="flex items-center justify-between gap-2">
      <strong>{{ zh ? '离线检索' : 'Offline search' }}</strong>
      <span class="text-xs opacity-65">{{ zh ? '当前图库' : 'Current library' }}</span>
    </div>
    <template v-if="state">
      <label class="flex flex-wrap items-center justify-between gap-2 text-sm">
        {{ zh ? '中文搜图' : 'Chinese queries' }}
        <select class="select select-bordered select-sm rounded-box" :value="state.preference" :disabled="busy"
                @change="send('select', $event.target.value)">
          <option value="auto">{{ zh ? '自动选择' : 'Automatic' }}</option>
          <option value="cnclip" :disabled="!state.cnclip">Chinese-CLIP B/16</option>
          <option value="taiyi" :disabled="!state.taiyi">{{ zh ? '太乙 · 轻量' : 'Taiyi · Light' }}</option>
          <option value="legacy">{{ zh ? '沿用原设置' : 'Use base model' }}</option>
        </select>
      </label>
      <p class="text-xs opacity-70">{{ hint }}</p>
      <div v-for="item in actions" :key="item.id" class="flex items-center justify-between gap-3 text-sm">
        <div>
          <div class="font-medium">{{ item.label }}</div>
          <div class="text-xs opacity-70">{{ item.hint }}</div>
        </div>
        <button v-if="state[item.id]" class="btn btn-sm rounded-box shrink-0" :disabled="busy || (job.running && job.kind !== item.id)"
                @click="send(job.running ? 'pause' : 'start', item.id)">
          {{ job.running && job.kind === item.id ? (zh ? '暂停' : 'Pause') : (zh ? '更新索引' : 'Index') }}
        </button>
        <span v-else class="text-xs opacity-60">{{ zh ? '未安装' : 'Not installed' }}</span>
      </div>
      <label v-if="state.gpuBuild && state.cnclip" class="flex items-center gap-2 text-xs">
        <input type="checkbox" class="checkbox checkbox-xs" :checked="state.gpuRequested" :disabled="busy || job.running"
               @change="send('gpu', $event.target.checked ? 'on' : 'off')" />
        {{ zh ? '中文索引优先使用显卡，校验失败时改用 CPU' : 'Prefer DirectML for Chinese indexing, with CPU fallback' }}
      </label>
      <div v-if="job.kind && job.library === state.library" role="status" class="text-xs">
        <div class="flex justify-between gap-3">
          <span>{{ job.kind === 'ocr' ? 'OCR' : (job.gpu ? 'Chinese-CLIP · DirectML' : 'Chinese-CLIP · CPU') }} · {{ phase }}</span>
          <span>{{ job.finished }} / {{ job.total }}</span>
        </div>
        <progress v-if="job.total" class="progress progress-primary w-full" :value="job.finished" :max="job.total"></progress>
        <p v-if="job.gpu_fallback">{{ zh ? '显卡未通过启动或精度检查，本次已改用 CPU。' : 'DirectML failed startup or accuracy checks. Using CPU for this run.' }}</p>
        <p v-if="job.failed">{{ zh ? '未处理' : 'Skipped' }} {{ job.failed }}</p>
        <p v-if="job.error" class="text-error">{{ job.error }}</p>
      </div>
      <p v-if="state.faces" class="text-xs opacity-65">{{ zh ? '新建人物索引用 YuNet + SFace，有旧分组的图库保持原模型。' : 'New face indexes use YuNet + SFace. Existing groups keep their original model.' }}</p>
    </template>
    <p v-if="error" class="text-sm text-error" role="alert">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { invoke } from '@tauri-apps/api/core';

const { locale } = useI18n();
const zh = computed(() => locale.value.startsWith('zh'));
const state = ref(null), busy = ref(false), error = ref('');
const job = computed(() => state.value?.progress || {});
const hint = computed(() => {
  if (!state.value.cnclip && !state.value.taiyi) return zh.value ? '未安装离线中文包，沿用下方基础模型。' : 'No Chinese pack installed. Using the base model below.';
  return zh.value
    ? '自动模式优先使用已建立的中文索引。太乙可直接使用原有照片索引。英文和以图搜图保持原设置。'
    : 'Auto prefers an existing Chinese index. Taiyi uses the original image index. English and similar images keep the base model.';
});
const actions = computed(() => [
  { id: 'cnclip', label: 'Chinese-CLIP', hint: zh.value ? '首次建立后只补充新增或变化的照片' : 'Build once, then update changed photos' },
  { id: 'ocr', label: zh.value ? '图片文字 · OCR' : 'Text in photos · OCR', hint: zh.value ? '本机保存识别文字，搜索示例「文字:发票」' : 'Stores text locally. Try “ocr:invoice”' },
]);
const phase = computed(() => {
  if (job.value.running) return zh.value ? '处理中' : 'Running';
  if (job.value.paused) return zh.value ? '已暂停，可续建' : 'Paused';
  if (job.value.error) return zh.value ? '请查看详情' : 'Needs attention';
  return zh.value ? '已完成' : 'Complete';
});
let timer, alive = true;
async function send(action = 'status', choice = '') {
  if (busy.value || !alive) return;
  clearTimeout(timer);
  busy.value = true;
  try {
    const result = await invoke('offline_ai', {action, choice});
    if (alive) { state.value = result; error.value = ''; }
  } catch (e) { if (alive) error.value = String(e); }
  finally {
    busy.value = false;
    if (alive && (job.value.running || error.value)) timer = setTimeout(() => send(), 1500);
  }
}
onMounted(() => send());
onUnmounted(() => { alive = false; clearTimeout(timer); });
</script>
