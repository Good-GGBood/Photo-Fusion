<template>
  <section class="fusion-panel rounded-box p-3 border border-base-content/10 bg-base-200 space-y-2" :aria-label="t('settings.image_search.shared_model_heading')">
    <strong>{{ t('settings.image_search.shared_model_heading') }}</strong>
    <p class="text-xs opacity-60">{{ t('settings.image_search.shared_model_hint') }}</p>
    <label class="flex items-center justify-between gap-3">
      <span>{{ t('settings.image_search.search_model') }}</span>
      <select class="select select-bordered select-sm rounded-box" :aria-label="t('settings.image_search.search_model')" :value="model?.activeModel ?? 0" :disabled="switching || !model" @change="activate">
        <option :value="0">{{ t('settings.image_search.search_model_options[0]') }}</option>
        <option :value="1" :disabled="!model?.multilingualAvailable || busy">{{ t('settings.image_search.search_model_options[1]') }}</option>
      </select>
    </label>
    <p v-if="model" class="text-xs opacity-60">{{ t(model.activeModel === 1 ? 'settings.image_search.multilingual_model_hint' : 'settings.image_search.default_model_hint') }}</p>
    <div v-if="model" class="space-y-2" role="status">
      <div class="flex items-center justify-between gap-3 text-sm"><span>{{ t('settings.image_search.download_state_' + download.state) }}</span><small>{{ sizes }}</small></div>
      <progress v-if="download.state !== 'idle'" class="progress progress-primary w-full" :value="download.progress" max="100" :aria-label="t('settings.image_search.downloading_multilingual_model')" />
      <div class="flex flex-wrap items-center gap-2">
        <button v-if="!busy" class="btn btn-sm rounded-box" :disabled="starting" @click="start">{{ t(download.state === 'paused' || download.state === 'failed' ? 'settings.image_search.resume_download' : model.multilingualAvailable ? 'settings.image_search.reinstall_model' : 'settings.image_search.download_multilingual') }}</button>
        <button v-else-if="download.state !== 'installing'" class="btn btn-sm rounded-box" :disabled="download.state === 'pausing'" @click="pause">{{ t('settings.image_search.pause_download') }}</button>
      </div>
      <p class="text-xs opacity-60">{{ t('settings.image_search.download_keeps_progress') }}</p>
    </div>
    <p v-if="error || download?.error" role="alert" class="text-sm text-error">{{ error || download.error }}</p>
    <button v-if="!model" class="btn btn-sm rounded-box" @click="refresh">{{ t('settings.image_search.refresh_model_status') }}</button>
  </section>
</template>
<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { emit } from '@tauri-apps/api/event';
import { useConfigStore } from '@/stores/configStore';
import { getImageSearchModelStatus, setImageSearchModel, downloadMultilingualImageSearchModel, cancelMultilingualImageSearchModelDownload, listenImageSearchModelDownloadProgress } from '@/common/api';
import { applyModelSnapshot, busyDownloadStates, downloadSnapshot } from './modelDownload.mjs';

const { t } = useI18n();
const config = useConfigStore();
const model = ref(null), error = ref(''), starting = ref(false), switching = ref(false);
const download = computed(() => model.value?.download);
const busy = computed(() => busyDownloadStates.has(download.value?.state));
const sizes = computed(() => download.value ? `${(download.value.downloadedBytes / 1048576).toFixed(1)} / ${(download.value.totalBytes / 1048576).toFixed(1)} MB` : '');
let alive = true, generation = 0, timer, unlisten;
const message = e => typeof e === 'string' ? e : e?.message || String(e);

async function refresh() {
  const n = ++generation;
  try {
    const value = await getImageSearchModelStatus();
    if (!alive || n !== generation) return;
    if (!value) { error.value = t('settings.image_search.model_status_failed'); return; }
    const next = applyModelSnapshot(model.value, value);
    if (!next) { error.value = t('settings.image_search.model_status_failed'); return; }
    model.value = next;
  } catch (e) { if (alive && n === generation) error.value = message(e); }
}
async function activate(event) {
  const previous = model.value?.activeModel ?? 0;
  const selected = Number(event.target.value);
  if (![0,1].includes(selected) || selected === previous) return;
  switching.value = true; error.value = '';
  try {
    const value = await setImageSearchModel(selected);
    if (!alive) return;
    ++generation;
    model.value = applyModelSnapshot(model.value, value);
    config.setImageSearchModel(selected);
    await emit('settings-imageSearchModel-changed', selected);
  } catch (e) { if (alive) { event.target.value = String(previous); error.value = message(e); } }
  finally { if (alive) switching.value = false; }
}
async function start() {
  if (busy.value || starting.value) return;
  starting.value = true; error.value = '';
  try { await downloadMultilingualImageSearchModel(); }
  catch (e) { if (alive && !message(e).includes('Download canceled')) error.value = message(e); }
  finally { if (alive) { starting.value = false; await refresh(); } }
  // Completing a background download never overwrites a later model choice.
}
async function pause() {
  error.value = '';
  try { await cancelMultilingualImageSearchModelDownload(); await refresh(); }
  catch (e) { if (alive) error.value = message(e); }
}
onMounted(async () => {
  try {
    const stop = await listenImageSearchModelDownloadProgress(event => {
      if (!alive) return;
      const value = downloadSnapshot(event.payload);
      if (!value || !model.value || value.downloadId < model.value.download.downloadId) return;
      ++generation;
      model.value = { ...model.value, download:value };
      if (value.state === 'complete') void refresh();
    });
    if (!alive) { stop(); return; }
    unlisten = stop;
  } catch (e) { if (alive) error.value = message(e); }
  if (!alive) return;
  await refresh();
  if (alive) timer = window.setInterval(refresh, 2000);
});
onUnmounted(() => { alive = false; ++generation; window.clearInterval(timer); unlisten?.(); });
</script>
