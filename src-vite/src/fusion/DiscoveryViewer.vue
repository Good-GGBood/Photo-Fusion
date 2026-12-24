<template>
  <section ref="viewer" class="discovery-viewer" role="dialog" aria-modal="true" aria-label="照片查看器" tabindex="-1" @keydown.stop="keyDown">
    <header><div class="viewer-title"><strong>{{ item.name }}</strong><small :title="item.path">{{ item.path }}</small></div><span class="viewer-count">{{ position + 1 }} / {{ total }}</span><button @click="$emit('close')">关闭查看器 · Esc</button></header>
    <div class="viewer-stage">
      <button class="step previous" :disabled="busy || position === 0" aria-label="上一张" @click="step(-1)">‹</button>
      <Image ref="image" :key="src" :file-path="src" :source-url="src" :thumbnail-src="thumb" :is-zoom-fit="true" :suppress-auto-navigator="true" @message-from-image-viewer="navigate" />
      <button class="step next" :disabled="busy || position + 1 >= total" aria-label="下一张" @click="step(1)">›</button>
    </div>
    <footer><div class="viewer-tools"><button aria-label="缩小" @click="image?.zoomOut()">−</button><button @click="image?.toggleZoomFit()">适应窗口 / 100%</button><button aria-label="放大" @click="image?.zoomIn()">＋</button><button @click="image?.rotateView(90)">旋转预览 ↻</button></div><small>{{ item.fileType === 2 ? '视频封面；加入图库后可播放。' : '滚轮切换 · Ctrl + 滚轮缩放 · 放大后拖动 · 双击切换缩放' }}<br />大图预览最长边 4096 像素；RAW 使用内嵌预览。旋转仅影响本次查看。</small></footer>
  </section>
</template>
<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue';
import Image from '../components/Image.vue';
defineProps({ item: Object, src: String, thumb: String, position: Number, total: Number, busy: Boolean });
const emit = defineEmits(['close', 'step']);
const viewer = ref(null), image = ref(null);
let previousFocus;
function step(delta) {
  // Busy and end-of-list buttons become disabled. Keep Escape and arrows inside the viewer.
  if (document.activeElement?.matches('.discovery-viewer .step')) viewer.value?.focus({ preventScroll: true });
  emit('step', delta);
}
function navigate(event) { if (event.message === 'prev') step(-1); else if (event.message === 'next') step(1); }
function keyDown(event) {
  if (event.key === 'Escape') { event.preventDefault(); emit('close'); }
  if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
  if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
  if (event.key === '+' || event.key === '=') { event.preventDefault(); image.value?.zoomIn(); }
  if (event.key === '-') { event.preventDefault(); image.value?.zoomOut(); }
  if (event.key === 'Tab') {
    const controls = [...viewer.value.querySelectorAll('button:not(:disabled)')];
    if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === viewer.value)) { event.preventDefault(); controls.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
  }
}
onMounted(async () => { previousFocus = document.activeElement; await nextTick(); viewer.value?.focus(); });
onBeforeUnmount(() => previousFocus?.isConnected && previousFocus.focus());
</script>
<style scoped>
/* Long paths must not size the fixed viewer's grid column beyond the viewport. */
.discovery-viewer{grid-template-columns:minmax(0,1fr)}
.discovery-viewer button{border:1px solid #ffffff28;background:#ffffff09;color:#edf2f6;border-radius:8px;padding:8px 12px;font:inherit;cursor:pointer;white-space:nowrap}.discovery-viewer button:hover:enabled{background:#ffffff20}.discovery-viewer button:disabled{opacity:.3;cursor:default}.discovery-viewer button:focus-visible{outline:2px solid #b3e5ca;outline-offset:2px}
.discovery-viewer{position:fixed;inset:40px 0 0;z-index:1001;background:#0b1117;color:#edf2f6;display:grid;grid-template-rows:auto minmax(0,1fr) auto;outline:0}.discovery-viewer header{margin:0!important;padding:14px 24px;border-bottom:1px solid #ffffff18;display:flex;align-items:center!important;gap:20px}.viewer-title{flex:1;min-width:0}.viewer-title strong,.viewer-title small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.viewer-title small{font-size:12px;color:#9ca7b2}.viewer-count{font-variant-numeric:tabular-nums;white-space:nowrap;color:#b3e5ca}.viewer-stage{position:relative;min-height:0;overflow:hidden}.step{position:absolute;top:45%;z-index:80;background:#0b1117b8!important;border-radius:50%!important;width:44px;height:54px;padding:0!important;font-size:32px!important}.previous{left:16px}.next{right:16px}.discovery-viewer footer{padding:14px 24px;display:flex;justify-content:space-between;align-items:center;gap:20px;border-top:1px solid #ffffff18}.viewer-tools{display:flex;gap:8px;flex-wrap:wrap}.discovery-viewer footer small{font-size:11px;line-height:1.6;color:#9ca7b2}@media(max-width:760px){.discovery-viewer header{flex-direction:row!important;padding:12px;gap:10px}.discovery-viewer footer{padding:12px;flex-wrap:wrap;gap:10px}.viewer-title{max-width:45%}}
</style>
