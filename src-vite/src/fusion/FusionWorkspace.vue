<template>
  <section class="fusion" aria-label="整理中心">
    <header class="fusion-header">
      <div><h1>{{ tab === 'connect' ? '智能图库与手机' : '整理中心' }}</h1><p>管理照片、智能整理、账号和手机连接</p></div>
      <button class="btn btn-sm rounded-box btn-ghost quiet" :disabled="busy" @click="$emit('close')">← 返回图库</button>
    </header>
    <nav aria-label="整理中心导航"><button class="btn btn-sm btn-ghost rounded-box" v-for="item in tabs" :key="item.id" :class="{ active: tab === item.id }" :aria-current="tab === item.id ? 'page' : undefined" :disabled="busy" @click="tab = item.id">{{ item.label }}</button></nav>
    <div v-if="error" class="notice error" role="alert">{{ error }} <button class="btn btn-sm rounded-box" :disabled="busy" @click="reload">重新加载</button></div>
    <div v-if="message" class="notice" role="status">{{ message }}</div>
    <p v-if="busy" class="fusion-progress" role="status">{{ progress || '正在处理…' }}</p>

    <div v-if="tab === 'organize'" class="organize-grid">
      <section class="fusion-panel asset-card">
        <div class="section-head"><div><h2>选择照片与视频</h2><p>已选择 {{ selected.length }} 项 · 当前列表 {{ assets.length }} 项</p></div><button class="btn btn-sm rounded-box" :disabled="busy" @click="loadAssets">加载全部</button></div>
        <input class="input input-sm rounded-box" v-model="search" aria-label="搜索文件名或路径" placeholder="搜索文件名或路径…" />
        <div class="asset-actions"><button class="btn btn-xs btn-ghost rounded-box" :disabled="busy" @click="selected = visibleAssets.map(a => a.id)">选择当前结果</button><button class="btn btn-xs btn-ghost rounded-box" :disabled="busy" @click="selected = []">清空选择</button><small>最多显示前 300 个匹配结果</small></div>
        <div class="asset-list"><label v-for="asset in visibleAssets" :key="asset.id" class="asset-row"><input class="checkbox checkbox-sm checkbox-primary" v-model="selected" type="checkbox" :value="asset.id" :disabled="busy" /><img v-if="asset.thumbnailUrl" class="asset-thumbnail" :src="asset.thumbnailUrl" alt="" loading="lazy" /><span><strong>{{ asset.name }}</strong><small>{{ asset.file_path || '图库中的文件' }}</small></span></label><p v-if="!visibleAssets.length" class="empty">{{ assets.length ? '没有匹配的文件。' : '请先在主图库添加文件夹并完成扫描。' }}</p></div>
      </section>
      <div class="organize-tools">
        <section class="fusion-panel"><h2>标签与层级</h2><p>添加标签时，可以一起添加它的上级标签。</p>
          <div class="inline"><input class="input input-sm rounded-box" v-model="newTag" placeholder="新标签名称" aria-label="新标签名称" /><button class="btn btn-sm rounded-box" :disabled="busy || !newTag.trim()" @click="addTag">新建</button></div>
          <label>当前标签<select class="select select-sm rounded-box" v-model.number="tagId"><option :value="0">选择标签</option><option v-for="tag in tags" :key="tag.id" :value="tag.id">{{ tag.name }}</option></select></label>
          <label>上级标签（可多选）<select class="select select-sm rounded-box" v-model="parents" multiple size="3" aria-label="上级标签"><option v-for="tag in tags.filter(t => t.id !== tagId)" :key="tag.id" :value="tag.id">{{ tag.name }}</option></select></label>
          <label>别名<input class="input input-sm rounded-box" v-model="aliases" placeholder="用逗号分隔，便于在此查找标签" /></label>
          <div class="inline"><button class="btn btn-sm rounded-box" :disabled="busy || !tagId" @click="saveHierarchy">保存层级</button><button class="btn btn-sm rounded-box btn-primary primary" :disabled="busy || !tagId || !selected.length" @click="applyTag">添加到所选文件</button></div>
          <small>已有文件不会随层级调整自动改标。按别名查找：<input v-model="tagSearch" class="input input-sm rounded-box tag-search" aria-label="按别名查找标签" placeholder="输入标签名或别名" /><button v-for="tag in matchedTags" :key="tag.id" class="btn btn-sm rounded-box btn-xs btn-ghost chip" @click="tagId = tag.id">{{ tag.name }}</button></small>
        </section>
        <section class="fusion-panel"><h2>自定义字段</h2><p>把来源、项目、用途等信息留在图库里。</p>
          <div class="inline"><input class="input input-sm rounded-box" v-model="fieldName" placeholder="字段名称，例如：素材来源" aria-label="新字段名称" /><select class="select select-sm rounded-box" v-model="fieldType" aria-label="字段类型"><option value="text">文本</option><option value="date">日期</option><option value="number">数字</option></select><button class="btn btn-sm rounded-box" :disabled="busy || !fieldName.trim()" @click="addField">新增</button></div>
          <label>字段<select class="select select-sm rounded-box" v-model="fieldId"><option value="">选择字段</option><option v-for="field in state.fields" :key="field.id" :value="field.id">{{ field.name }}</option></select></label>
          <label>内容<input class="input input-sm rounded-box" v-model="fieldValue" :type="activeField?.type === 'date' ? 'date' : activeField?.type === 'number' ? 'number' : 'text'" placeholder="留空可清除该字段" aria-label="字段内容" /></label>
          <button class="btn btn-sm rounded-box btn-primary primary" :disabled="busy || !fieldId || !selected.length" @click="applyField">保存到所选 {{ selected.length }} 项</button>
          <dl v-if="selected.length === 1" class="field-values"><template v-for="field in state.fields" :key="field.id"><dt>{{ field.name }}</dt><dd>{{ state.assetFields[selected[0]]?.[field.id] ?? '—' }}</dd></template></dl>
        </section>
      </div>
    </div>

    <div v-if="tab === 'events'" class="events-layout">
      <section class="fusion-panel"><span class="eyebrow">自动发现</span><h2>把连续拍摄的照片，整理成一次经历。</h2><p>按相邻照片的时间间隔分组，先预览，再保存为图库中的收藏集。不会移动原文件。</p>
        <div class="inline"><label>分组间隔（小时）<input class="input input-sm rounded-box" v-model.number="gapHours" type="number" min="1" max="720" /></label><label>最少文件数<input class="input input-sm rounded-box" v-model.number="minPhotos" type="number" min="2" /></label><button class="btn btn-sm rounded-box btn-primary primary" :disabled="busy" @click="previewEvents">生成预览</button></div>
        <label class="check"><input class="checkbox checkbox-sm checkbox-primary" v-model="allowFileDates" type="checkbox" />拍摄时间缺失时，允许使用图库中的文件日期</label>
        <small>仅按时间分组；地点用于命名。连续多天每天拍摄，可能被归为同一事件。可减小间隔调整。</small>
      </section>
      <section v-if="events.length" class="event-results"><div class="section-head"><h2>发现 {{ events.length }} 个事件</h2><button class="btn btn-sm rounded-box btn-primary primary" :disabled="busy" @click="saveEvents">保存全部事件相册</button></div><article v-for="event in events" :key="event.key" class="fusion-panel event-row"><img v-if="event.thumbnailUrl" class="event-thumbnail" :src="event.thumbnailUrl" alt="" loading="lazy" /><div><h3>{{ event.title }}</h3><p>{{ formatDate(event.start) }} — {{ formatDate(event.end) }}</p></div><span>{{ event.ids.length }} 项</span></article></section>
      <p v-else class="empty">点击“生成预览”，查看当前图库里的照片事件。</p>
    </div>

    <LibrePhotosConnect v-if="tab === 'connect'" :library-id="adapter.libraryId" :demo="demo" :open-gallery="initialTab === 'cloud'" @close="$emit('close')" @usb-import="$emit('usb-import')" @imported="$emit('imported', $event)" />
    <footer>Photo Fusion · 桌面开发版 <span v-if="demo">界面演示：示例数据，未连接真实照片或服务</span></footer>
  </section>
</template>

<script setup>
import LibrePhotosConnect from './LibrePhotosConnect.vue';
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { emptyState, hydrateState, setParents, tagClosure, validateFieldValue, groupEvents } from './core.mjs';
const props = defineProps({ adapter: { type: Object, required: true }, initialSelection: { type: Array, default: () => [] }, initialTab: { type: String, default: 'organize' }, demo: Boolean });
defineEmits(['close', 'usb-import', 'imported']);
const tabs = [{ id: 'organize', label: '标签与字段' }, { id: 'events', label: '事件相册' }, { id: 'connect', label: '智能图库与手机' }];
const tab = ref(props.initialTab === 'cloud' ? 'connect' : props.initialTab), busy = ref(false), error = ref(''), message = ref(''), progress = ref('');
const loaded = ref(false);
const state = ref(emptyState()), assets = ref([]), tags = ref([]), selected = ref([...props.initialSelection]);
const search = ref(''), tagSearch = ref(''), newTag = ref(''), tagId = ref(0), parents = ref([]), aliases = ref('');
const fieldName = ref(''), fieldType = ref('text'), fieldId = ref(''), fieldValue = ref('');
const events = ref([]), gapHours = ref(36), minPhotos = ref(2), allowFileDates = ref(false);
let active = true;
const visibleAssets = computed(() => assets.value.filter(a => `${a.name} ${a.file_path}`.toLowerCase().includes(search.value.toLowerCase())).slice(0, 300));
const activeField = computed(() => state.value.fields.find(f => f.id === fieldId.value));
const matchedTags = computed(() => tagSearch.value ? tags.value.filter(t => [t.name, ...(state.value.tagAliases[t.id] || [])].some(s => s.toLowerCase().includes(tagSearch.value.toLowerCase()))).slice(0, 8) : []);
watch(tab, () => { message.value = ''; error.value = ''; });
watch(tagId, id => { parents.value = [...(state.value.tagParents[id] || [])]; aliases.value = (state.value.tagAliases[id] || []).join(', '); });
watch([gapHours, minPhotos, allowFileDates], () => { events.value = []; });
async function run(operation, initializing = false) {
  if (busy.value) return;
  if (!initializing && !loaded.value) { error.value = '请先成功加载当前图库，再进行整理。'; return; }
  busy.value = true; error.value = ''; message.value = '';
  try { await operation(); } catch (e) { if (active) error.value = String(e?.message || e); }
  finally { busy.value = false; progress.value = ''; }
}
async function persist(next) { await props.adapter.save(next); state.value = next; }
async function reload() { await run(async () => { loaded.value = false; state.value = hydrateState(await props.adapter.load()); tagId.value = 0; tags.value = await props.adapter.tags(); assets.value = await props.adapter.assets(() => {}, 500); loaded.value = true; }, true); }
async function loadAssets() { await run(async () => { assets.value = await props.adapter.assets(count => { progress.value = `正在读取图库：${count} 项`; }); message.value = `已读取 ${assets.value.length} 项。`; }); }
async function addTag() { await run(async () => { await props.adapter.createTag(newTag.value.trim()); tags.value = await props.adapter.tags(); newTag.value = ''; message.value = '标签已创建。'; }); }
async function saveHierarchy() { await run(async () => {
  const next = structuredCloneValue(state.value);
  next.tagParents = setParents(next.tagParents, tagId.value, parents.value);
  next.tagAliases[tagId.value] = [...new Set(aliases.value.split(/[,，]/).map(s => s.trim()).filter(Boolean))];
  await persist(next); message.value = '标签层级和别名已保存。';
}); }
async function applyTag() { await run(async () => { const ids = tagClosure([tagId.value], state.value.tagParents); await props.adapter.applyTags([...selected.value], ids); message.value = `已为 ${selected.value.length} 项添加 ${ids.length} 个标签。`; }); }
async function addField() { await run(async () => {
  const name = fieldName.value.trim();
  if (state.value.fields.some(f => f.name.toLowerCase() === name.toLowerCase())) throw new Error('字段名称已存在。');
  const next = structuredCloneValue(state.value), id = crypto.randomUUID();
  next.fields.push({ id, name, type: fieldType.value }); await persist(next); fieldId.value = id; fieldName.value = ''; message.value = '字段已创建。';
}); }
async function applyField() { await run(async () => {
  const value = validateFieldValue(activeField.value, fieldValue.value), next = structuredCloneValue(state.value);
  for (const id of selected.value) { next.assetFields[id] ||= {}; if (value === null) delete next.assetFields[id][fieldId.value]; else next.assetFields[id][fieldId.value] = value; }
  await persist(next); message.value = `已保存 ${selected.value.length} 项的字段。`;
}); }
async function previewEvents() { await run(async () => {
  const all = await props.adapter.assets(count => { progress.value = `正在读取图库：${count} 项`; }); assets.value = all;
  events.value = groupEvents(all.map(a => ({ ...a, taken_date: allowFileDates.value || a.hasCaptureDate ? a.taken_date : null })), { gapHours: gapHours.value, minPhotos: minPhotos.value });
  message.value = `已检查 ${all.length} 项，发现 ${events.value.length} 个事件。`;
}); }
async function saveEvents() { await run(async () => {
  let saved = 0;
  for (const event of events.value) { if (!active) break; await props.adapter.saveEvent(event); progress.value = `已保存 ${++saved}/${events.value.length} 个事件`; }
  message.value = `已保存 ${saved} 个事件相册，可在主图库的收藏集中查看。`;
}); }
function structuredCloneValue(value) { return JSON.parse(JSON.stringify(value)); }
function formatDate(timestamp) { return new Date(Number(timestamp) * 1000).toLocaleString('zh-CN'); }
onMounted(reload);
onUnmounted(() => { active = false; props.adapter.dispose?.(); });
</script>

<style src="./workspace.css"></style>
