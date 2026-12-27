<script>
// In memory for the current window only. Never write credentials to catalog or settings.
let credentials
</script>
<script setup>
import { ref, computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { openExternalUrl } from '@/common/api'
import { mapFrame, projectPins, validKey } from '@/common/amap'

const props = defineProps({ center: Function, points: { type: Array, required: true } })
const emit = defineEmits(['select'])
const { locale } = useI18n()
const tr = (cn, en) => locale.value.startsWith('zh') ? cn : en
const key = ref('')
const security = ref('')
const frame = ref(null)
const phase = ref('closed')
const hasKey = ref(!!credentials)
const pins = computed(() => projectPins(props.points))
const error = ref(false)
let timeout, waiting = false

function close() {
  clearTimeout(timeout)
  waiting = false
  key.value = security.value = ''
  phase.value = 'closed'
  error.value = false
}
watch(() => props.points, close)
function start() {
  if (!credentials) {
    if (!validKey(key.value.trim()) || !validKey(security.value.trim())) return
    credentials = { key: key.value.trim(), security: security.value.trim() }
  }
  close()
  hasKey.value = true
  waiting = true
  phase.value = 'loading'
  timeout = setTimeout(failed, 16000)
}
function failed() {
  close()
  phase.value = 'setup'
  error.value = true
}
function forget() {
  credentials = undefined
  hasKey.value = false
  close()
  phase.value = 'setup'
}
function message(event) {
  if (!frame.value || event.source !== frame.value.contentWindow || event.origin !== 'null') return
  const { type, index } = event.data || {}
  if (type === 'ready' && waiting) {
    waiting = false
    event.source.postMessage({ type: 'start', ...credentials, pins: pins.value }, '*')
  } else if (type === 'loaded') {
    clearTimeout(timeout)
    phase.value = 'show'
  } else if (type === 'failed') failed()
  else if (type === 'pick' && phase.value === 'show' && Number.isSafeInteger(index) && props.points[index]) {
    emit('select', props.points[index])
  }
}
function external() {
  const p = pins.value.length === 1 ? pins.value[0] : projectPins([props.center()])[0]
  if (p) openExternalUrl('https://uri.amap.com/marker?position=' + p.x + ',' + p.y + '&coordinate=gaode')
}
onMounted(() => window.addEventListener('message', message))
onBeforeUnmount(() => { close(); window.removeEventListener('message', message) })
</script>
<template>
  <button v-if="phase === 'closed'" class="map-provider" @click="hasKey ? start() : phase = 'setup'">
    {{ tr('高德地图', 'AMap') }} ↗
  </button>
  <div v-else class="map-layer bg-base-100 text-base-content" @keydown.esc.stop="close">
    <div class="map-toolbar">
      <button class="btn btn-sm" @click="close">‹ {{ tr('离线地图','Offline map') }}</button>
      <strong>{{ tr('高德 · 平面','AMap · 2D') }}</strong>
      <button v-if="hasKey" class="btn btn-ghost btn-sm" @click="forget">{{ tr('清除密钥','Forget keys') }}</button>
    </div>
    <div v-if="phase === 'setup'" class="map-setup">
      <form class="grid gap-2" @submit.prevent="start" autocomplete="off">
        <p v-if="error" role="alert" class="text-error">{{ tr('未能加载。请检查网络、Web 端密钥和域名限制。','Check connectivity, Web keys and domain restrictions.') }}</p>
        <p>{{ tr('高德在线地图会处理地图区域和照片位置。不会提供原图、缩略图或文件名。密钥仅在当前窗口保留。','AMap processes map areas and photo coordinates. Images and filenames stay private. Keys last only for this window.') }}</p>
        <template v-if="!hasKey">
          <input v-model="key" type="password" class="input w-full" placeholder="Web (JS API) Key" aria-label="Web Key" maxlength="32" required />
          <input v-model="security" type="password" class="input w-full" placeholder="securityJsCode" aria-label="securityJsCode" maxlength="32" required />
        </template>
        <button type="submit" :disabled="!hasKey && !(validKey(key.trim()) && validKey(security.trim()))" class="btn btn-primary btn-sm">{{ tr('同意并打开高德','Agree and open AMap') }}</button>
        <button type="button" v-if="pins.length === 1 || props.center" class="btn btn-sm" @click="external">{{ pins.length === 1 ? tr('在高德网页查看此地点','Open location on amap.com') : tr('在高德网页查看地图中心','Open map center on amap.com') }}</button>
        <button type="button" class="link text-xs" @click="openExternalUrl('https://lbs.amap.com/api/javascript-api-v2/guide/abc/jscode')">{{ tr('申请 Web 端密钥','Get Web keys') }}</button>
      </form>
    </div>
    <div v-else class="relative min-h-0 flex-1">
      <iframe ref="frame" title="AMap" sandbox="allow-scripts" referrerpolicy="no-referrer" :srcdoc="mapFrame" class="h-full w-full border-0"></iframe>
      <div v-if="phase === 'loading'" class="absolute inset-0 grid place-items-center bg-base-100"><span class="loading loading-spinner"></span></div>
    </div>
  </div>
</template>
<style scoped>
.map-provider{position:absolute;bottom:32px;right:12px;z-index:700;background:#fff;color:#155747;box-shadow:0 1px 6px #203d412e;border:0;border-radius:10px;padding:8px 11px;font:600 12px/1.45 system-ui;cursor:pointer}
.map-layer{position:absolute;inset:0;z-index:1050;display:flex;flex-direction:column}
.map-toolbar{display:flex;align-items:center;justify-content:space-between;gap:4px;flex-wrap:wrap;padding:6px;font-size:13px}
.map-setup{overflow:auto;padding:10px 16px;font-size:13px;line-height:1.5}
.map-setup form{max-width:390px;margin:0 auto}
</style>
