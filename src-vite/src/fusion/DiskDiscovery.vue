<template>
  <section ref="dialog" class="disk-discovery" :class="{ 'chat-mode': chatMode }" role="dialog" aria-modal="true" aria-labelledby="discovery-title" tabindex="-1" @keydown.esc.stop="close" @keydown.tab="trapFocus">
    <header>
      <div><span class="eyebrow">PHOTO FUSION · 本地发现</span><h1 id="discovery-title">{{ chatMode ? '微信与 QQ 图片' : '搜索磁盘里的照片' }}</h1><p v-if="chatMode">只查找本机的图片文件，不读取聊天记录。点击缩略图即可查看。</p><p v-else>搜索后直接看照片，点击缩略图打开查看器；喜欢的文件夹可加入图库。</p></div>
      <button :disabled="importing || starting" @click="close">返回图库 ↗</button>
    </header>
    <p v-if="error" class="notice error" role="alert">{{ error }} <button v-if="!chatMode" @click="progress ? refresh() : loadRoots(true)">重试</button></p>
    <div class="discovery-layout">
      <aside class="card settings">
        <div class="source-switch" role="group" aria-label="搜索范围">
          <button :disabled="locked || initializing" :aria-pressed="!chatMode" @click="switchMode(false)">磁盘搜索</button>
          <button :disabled="locked || initializing" :aria-pressed="chatMode" @click="switchMode(true)">微信 / QQ</button>
        </div>
        <ChatSearchOptions v-if="chatMode" v-model:options="chat" :disabled="locked || initializing" :starting="starting" :searching="searching" :stopping="stopping" @search="start" @stop="stop" @choose="chooseChat" />
        <template v-else>
        <div class="locations-heading"><h2>搜索位置</h2><button :disabled="locked || refreshingRoots" @click="loadRoots(false)">{{ refreshingRoots ? '刷新中…' : '刷新磁盘' }}</button></div><p>默认搜索全部本地盘；网络盘可勾选或手动添加。</p>
        <div class="root-actions"><button v-if="roots.some(root => localDisk(root))" :disabled="locked" @click="selectedRoots = roots.filter(localDisk).map(root => root.path)">选择所有本地磁盘</button><button :disabled="locked" @click="selectedRoots = []">清空位置</button></div>
        <label v-for="root in roots" :key="root.path" class="root-option"><input v-model="selectedRoots" type="checkbox" :value="root.path" :disabled="locked" /><span><strong>{{ root.label }}</strong><small>{{ root.path }}</small></span></label>
        <button class="wide" :disabled="locked" @click="chooseFolder">＋ 选择其他文件夹</button>
        <form class="manual-location" @submit.prevent="addManualPath"><input v-model="manualPath" aria-label="手动输入磁盘或网络路径" placeholder="D:\照片 或 \\NAS\相册" :disabled="locked" /><button type="submit" :disabled="locked || !manualPath.trim()">添加路径</button></form>
        <small>已选 {{ selectedRoots.length }} 个位置。刚插入硬盘后可点击“刷新磁盘”。</small>
        <h2 class="filter-title">搜索选项</h2>
        <label class="check"><input v-model="includeVideos" type="checkbox" :disabled="locked" />同时查找视频</label>
        <label class="check"><input v-model="skipHidden" type="checkbox" :disabled="locked" />跳过隐藏文件和目录（可能漏图）</label>
        <label class="check"><input v-model="skipSystem" type="checkbox" :disabled="locked" />跳过系统安装目录和开发缓存</label>
        <label class="size-filter">最小文件大小（KB）<input v-model.number="minKB" type="number" min="0" max="1048576" :disabled="locked" /><small>0 表示不过滤。照片、RAW 默认都查找。</small></label>
        <button v-if="!searching" class="primary wide" :disabled="locked || !selectedRoots.length" @click="start">{{ starting ? '正在准备…' : progress ? '重新搜索' : '开始搜索' }}</button>
        <button v-else class="wide" :disabled="stopping" @click="stop">{{ stopping ? '正在停止…' : '停止搜索，保留已发现结果' }}</button>
        <small>搜索仅按格式和大小查找，不改动文件。加入图库后会扫描所选文件夹及其子文件夹，生成缩略图和索引。返回图库后搜索会继续，退出程序后结果不保留。</small>
        </template>
      </aside>
      <main>
        <section class="card scan-summary" aria-live="polite">
          <div class="summary-title"><h2>{{ phaseTitle }}</h2><span v-if="searching" class="spinner" /></div>
          <div v-if="chatMode" class="chat-counts">
            <div v-for="app in countApps" :key="app.key" :class="app.key"><strong>{{ number(progress?.chatCounts?.[app.key] || 0) }}</strong><span>{{ app.name }}图片</span></div>
            <div><strong>{{ number(progress?.chatCounts?.previews || 0) }}</strong><span>其中预览图</span></div>
            <div><strong>{{ number(progress?.folderCount || 0) }}</strong><span>图片文件夹</span></div>
          </div>
          <div v-else class="statistics"><div><strong>{{ number(progress?.matched || 0) }}</strong><span>个媒体文件</span></div><div><strong>{{ number(progress?.folderCount || 0) }}</strong><span>个照片文件夹</span></div><div><strong>{{ number(progress?.visited || 0) }}</strong><span>个文件已检查</span></div></div>
          <div v-if="chatMode" class="chat-guidance">
            <p v-if="progress?.chatCounts?.dat">已跳过 {{ number(progress.chatCounts.dat) }} 个微信 .dat 文件。请在微信里另存所需原图。</p>
            <p v-if="progress?.chatCounts?.previews">预览图可能较小，清理聊天缓存后可能消失。</p>
            <details v-if="progress?.roots?.length"><summary>已定位 {{ progress.roots.length }} 个图片目录</summary><ul><li v-for="path in progress.roots" :key="path">{{ path }}</li></ul></details>
          </div>
          <p v-if="!chatMode && progress?.currentPath" class="current-path" :title="progress.currentPath">{{ searching ? '正在检查：' : '最后位置：' }}{{ progress.currentPath }}</p>
          <small v-if="!chatMode && progress?.roots?.length" class="scope">本次搜索：{{ progress.roots.join(' · ') }}</small>
          <small v-if="progress">已用 {{ Math.floor((progress.elapsedMs || 0) / 1000) }} 秒 · 规则排除 {{ number(progress.filtered || 0) }} 项 · 无法读取 {{ number(progress.unreadable || 0) }} 项</small>
          <p v-if="progress?.limited" class="notice">本次结果达到 1,000,000 个媒体文件或 100,000 个文件夹上限，结果不完整。请缩小范围继续搜索。</p>
          <details v-if="progress?.errors?.length"><summary>查看无法读取的位置</summary><p v-for="item in progress.errors" :key="item">{{ item }}</p></details>
        </section>
        <section v-if="progress" class="card results">
          <div class="result-heading"><div><h2>{{ view === 'photos' ? '发现的照片' : '发现的文件夹' }}</h2><p>点图片看大图；勾选的是图片所在文件夹，原图保留原位。</p></div><input v-model="query" aria-label="筛选照片或文件夹" :placeholder="view === 'photos' ? '按文件名或路径筛选…' : '按文件夹路径筛选…'" :disabled="importing" /></div>
          <div class="view-switch" role="group" aria-label="结果显示方式"><button :aria-pressed="view === 'photos'" @click="view = 'photos'">▦ 照片墙</button><button :aria-pressed="view === 'folders'" @click="view = 'folders'">▤ 文件夹</button><small>缩略图按需生成，未加入图库也能查看。</small></div>
          <p v-if="searching" class="live-result">正在继续搜索，已找到的照片可立即查看。停止或完成后可加入图库。</p>
          <div class="selection-bar"><button :disabled="importing || searching || !available.length" @click="selectPage">选择本页可加入项</button><button :disabled="importing || !selection.length" @click="selection = []">清空选择</button><span>已选 {{ selection.length }} / 200 个文件夹</span></div>
          <div v-if="view === 'photos'" class="photo-grid" :aria-busy="loadingResults">
            <article v-for="(item, index) in media" :key="`${progress.jobId}-${item.id}`" class="photo-card" :class="{ selected: selection.includes(item.folder) }">
              <button class="photo-open" :aria-label="`查看 ${item.name}`" @click="openPhoto(index)"><DiscoveryThumb :src="mediaUrl(item.id)" :alt="item.name" /><span v-if="item.fileType !== 1" class="media-kind">{{ item.fileType === 3 ? 'RAW' : '▶ 视频' }}</span></button>
              <span v-if="item.source" class="chat-tag" :class="item.source">{{ sourceName[item.source] }}</span>
              <label class="photo-caption"><input v-model="selection" type="checkbox" :value="item.folder" :aria-label="`选择文件夹 ${item.folder}`" :disabled="importing || searching || !!item.coverage || (selection.length >= 200 && !selection.includes(item.folder))" /><span><strong :title="item.name">{{ item.name }}</strong><small :title="item.folder">{{ item.folder }}</small></span></label>
              <span v-if="item.coverage" class="photo-badge">{{ item.coverage === 'managed' ? '已在图库中' : '包含已有相册' }}</span>
            </article>
            <p v-if="!media.length" class="empty">{{ query ? '没有匹配的照片，可清空筛选。' : searching ? '正在遍历所选位置，找到照片后会自动出现…' : '所选位置未发现匹配文件，请检查位置和无法读取的目录。' }}</p>
          </div>
          <div v-else class="folder-list">
            <div v-for="folder in folders" :key="folder.path" class="folder-row">
              <input v-model="selection" type="checkbox" :value="folder.path" :aria-label="`选择文件夹 ${folder.path}`" :disabled="importing || searching || !!folder.coverage || (selection.length >= 200 && !selection.includes(folder.path))" />
              <div class="folder-previews"><button v-for="id in folder.previewIds || []" :key="id" :aria-label="`查看 ${folder.path} 的照片`" @click="openSample(id)"><DiscoveryThumb :src="mediaUrl(id)" alt="文件夹照片预览" /></button></div><div><strong :title="folder.path"><span v-if="folder.source" class="folder-source">{{ sourceName[folder.source] }} · </span>{{ folder.path }}</strong><small>{{ number(folder.images) }} 照片 · {{ number(folder.raw) }} RAW · {{ number(folder.videos) }} 视频 · {{ bytes(folder.bytes) }}</small></div>
              <span v-if="folder.coverage" class="badge">{{ folder.coverage === 'managed' ? '已在图库中' : '包含已有相册' }}</span>
            </div>
            <p v-if="!folders.length" class="empty">{{ query ? '没有匹配的文件夹。' : '这个范围暂未发现匹配文件，可调整位置或搜索选项。' }}</p>
          </div>
          <div v-if="resultTotal > pageSize" class="pagination"><button :disabled="importing || loadingResults || page === 0" @click="page--">上一页</button><span>{{ page + 1 }} / {{ Math.ceil(resultTotal / pageSize) }} · 共 {{ number(resultTotal) }} {{ view === 'photos' ? '个媒体文件' : '个文件夹' }}</span><button :disabled="importing || loadingResults || (page + 1) * pageSize >= resultTotal" @click="page++">下一页</button></div>
          <p v-if="message" class="notice" role="status">{{ message }}</p>
          <details v-if="importSkipped.length"><summary>查看未加入的文件夹</summary><p v-for="item in importSkipped" :key="item">{{ item }}</p></details>
          <div v-if="!chatMode && !searching && !query" class="scan-help"><small>觉得照片太少？可关闭目录过滤，再完整搜索当前勾选位置。</small><button :disabled="locked" @click="fullSearch">完整搜索所选位置</button></div>
          <div class="import-bar"><small v-if="chatMode">加入的是整个文件夹，含子目录中的其他媒体。原文件留在聊天目录中，不会另存。</small><small v-else>父子文件夹同时选中时只加入父文件夹，避免重复收录。</small><button class="primary" :disabled="importing || searching || !selection.length" @click="importSelected">{{ importing ? '正在加入图库…' : `加入所选 ${selection.length} 个文件夹并建立索引` }}</button></div>
        </section>
        <div v-else-if="chatMode" class="empty"><h2>{{ starting || initializing ? '正在定位聊天图片…' : '选择图片来源后开始搜索' }}</h2><p>如果修改过微信或 QQ 的存储位置，可在左侧指定聊天目录。</p></div>
        <div v-else-if="!progress" class="empty"><span class="empty-icon">⌕</span><h2>照片可能就在某个忘记的文件夹里</h2><p>从左侧选择位置，点击“开始搜索”。可扫描本地磁盘、移动硬盘或指定目录。</p></div>
        <p v-else class="empty">正在查找，结束或停止后即可选择发现的文件夹。</p>
      </main>
    </div>
    <DiscoveryViewer v-if="viewer && viewer.items[viewer.index]" :item="viewer.items[viewer.index]" :src="mediaUrl(viewer.items[viewer.index].id, true)" :thumb="mediaUrl(viewer.items[viewer.index].id)" :position="viewer.offset + viewer.index" :total="viewer.total" :busy="viewerBusy" @close="viewer = null" @step="stepViewer" />
  </section>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch, nextTick, defineAsyncComponent } from 'vue';
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import DiscoveryThumb from './DiscoveryThumb.vue';
import ChatSearchOptions from './ChatSearchOptions.vue';
const DiscoveryViewer = defineAsyncComponent(() => import('./DiscoveryViewer.vue'));
const props = defineProps({ openChat: Boolean, libraryId: { type: String, required: true } });
const emit = defineEmits(['close', 'imported']);
const dialog = ref(null), roots = ref([]), selectedRoots = ref([]), selection = ref([]);
const includeVideos = ref(true), skipHidden = ref(false), skipSystem = ref(true), minKB = ref(0);
const refreshingRoots = ref(false), manualPath = ref('');
const progress = ref(null), folders = ref([]), total = ref(0), page = ref(0), query = ref('');
const view = ref('photos'), media = ref([]), mediaTotal = ref(0), viewer = ref(null), viewerBusy = ref(false), loadingResults = ref(false);
const displayedQuery = ref(''), displayedOffset = ref(0);
const starting = ref(false), importing = ref(false), stopping = ref(false), error = ref(''), message = ref(''), importSkipped = ref([]);
const pageSize = 100;
const initializing = ref(true), chatMode = ref(props.openChat);
const chat = ref({ wechat: true, qq: true, wechatPreviews: true, qqPreviews: false, extra: null });
const sourceName = { wechat: '微信', qq: 'QQ', wechatPreview: '微信 · 预览图', qqPreview: 'QQ · 预览图' };
const countApps = computed(() => ['wechat', 'qq'].filter(key => (progress.value?.chat || chat.value)[key]).map(key => ({key, name: sourceName[key]})));
let active = true, timer, queryTimer, requestVersion = 0, pendingRequests = 0;
const searching = computed(() => progress.value?.phase === 'searching');
const locked = computed(() => starting.value || importing.value || searching.value);
const available = computed(() => view.value === 'photos' ? media.value.filter(item => !item.coverage).map(item => ({ path: item.folder })) : folders.value.filter(folder => !folder.coverage));
const resultTotal = computed(() => view.value === 'photos' ? mediaTotal.value : total.value);
const localDisk = root => ['disk', 'mount'].includes(root.kind);
function mediaUrl(id, preview = false) { return `${convertFileSrc('', 'discovery')}${encodeURIComponent(props.libraryId)}/${progress.value.jobId}/${id}/${preview ? 'preview' : 'thumb'}`; }
const phaseTitle = computed(() => chatMode.value
  ? (starting.value || initializing.value ? '正在定位聊天目录…' : searching.value ? '正在查找聊天图片…' : progress.value ? (progress.value.phase === 'cancelled' ? '搜索已停止' : '找到 ' + number(progress.value.matched) + ' 张聊天图片') : '搜索聊天图片')
  : starting.value ? '正在准备搜索…' : searching.value ? '正在搜索磁盘…' : progress.value?.phase === 'cancelled' ? '搜索已停止，已发现的结果已保留' : progress.value ? '搜索完成' : '准备发现你的照片');
const number = value => Number(value).toLocaleString('zh-CN');
function bytes(value) { const units = ['B', 'KB', 'MB', 'GB', 'TB']; let unit = 0; while (value >= 1024 && unit < 4) { value /= 1024; unit++; } return `${value.toFixed(unit ? 1 : 0)} ${units[unit]}`; }
async function refresh() {
  if (!active) return;
  const version = ++requestVersion;
  const requestedQuery = query.value, requestedOffset = page.value * pageSize, requestedView = view.value;
  pendingRequests++; loadingResults.value = true;
  try {
    const result = await invoke('discovery_status', { libraryId: props.libraryId, query: requestedQuery, offset: requestedOffset, limit: pageSize });
    if (!active || version !== requestVersion) return;
    let photos = { media: [], total: 0 };
    if (initializing.value && result && result.progress.phase !== 'searching' && !!result.progress.chat !== props.openChat) return;
    if (result && requestedView === 'photos') photos = await invoke('discovery_media', { libraryId: props.libraryId, jobId: result.progress.jobId, query: requestedQuery, offset: requestedOffset, limit: pageSize });
    if (!active || version !== requestVersion) return;
    progress.value = result?.progress || null; folders.value = result?.folders || []; total.value = result?.total || 0;
    media.value = photos.media; mediaTotal.value = photos.total;
    displayedQuery.value = requestedQuery; displayedOffset.value = requestedOffset;
    if (!searching.value) stopping.value = false;
    if (page.value > 0 && page.value * pageSize >= resultTotal.value) page.value = 0;
    error.value = '';
  } catch (e) { if (active && version === requestVersion) error.value = String(e?.message || e); }
  finally { pendingRequests--; loadingResults.value = pendingRequests > 0; }
}
function openPhoto(index) { viewer.value = { items: [...media.value], index, offset: displayedOffset.value, total: mediaTotal.value, query: displayedQuery.value }; }
async function openSample(id) {
  if (viewerBusy.value) return;
  viewerBusy.value = true;
  try {
    const offset = Math.floor((id - 1) / pageSize) * pageSize;
    const jobId = progress.value.jobId;
    const result = await invoke('discovery_media', { libraryId: props.libraryId, jobId, query: '', offset, limit: pageSize });
    if (!active || progress.value?.jobId !== jobId) return;
    const index = result.media.findIndex(item => item.id === id);
    if (index >= 0) viewer.value = { items: result.media, index, offset, total: result.total, query: '' };
  } catch (e) { error.value = String(e?.message || e); }
  finally { viewerBusy.value = false; }
}
async function stepViewer(delta) {
  const current = viewer.value;
  if (!current || viewerBusy.value) return;
  const position = current.offset + current.index + delta;
  if (position < 0 || position >= current.total) return;
  const next = current.index + delta;
  if (next >= 0 && next < current.items.length) { current.index = next; return; }
  viewerBusy.value = true;
  try {
    const offset = Math.floor(position / pageSize) * pageSize;
    const result = await invoke('discovery_media', { libraryId: props.libraryId, jobId: progress.value.jobId, query: current.query, offset, limit: pageSize });
    if (active && viewer.value === current) viewer.value = { ...current, items: result.media, offset, index: position - offset, total: result.total };
  } catch (e) { error.value = String(e?.message || e); }
  finally { viewerBusy.value = false; }
}
async function chooseChat() {
  try {
    const path = await open({ directory: true, multiple: false, title: '选择微信或 QQ 的数据目录或账号文件夹' });
    if (active && path && !locked.value) { chat.value.extra = path; error.value = ''; }
  } catch (e) { error.value = String(e?.message || e); }
}
async function switchMode(next) {
  if (locked.value || initializing.value || next === chatMode.value) return;
  chatMode.value = next;
  clearResults();
  if (next) await start();
  else if (!roots.value.length) await loadRoots(true);
}
function clearResults() {
  requestVersion++; clearTimeout(queryTimer);
  error.value = ''; message.value = ''; viewer.value = null; selection.value = []; importSkipped.value = [];
  progress.value = null; page.value = 0; query.value = ''; view.value = 'photos';
  folders.value = []; media.value = []; total.value = 0; mediaTotal.value = 0;
}
async function chooseFolder() {
  try {
    const path = await open({ directory: true, multiple: false, title: '选择要查找照片的磁盘或文件夹' });
    if (!active || !path) return;
    if (!roots.value.some(root => root.path === path)) roots.value.push({ path, label: path.split(/[\\/]/).filter(Boolean).at(-1) || path, kind: 'custom' });
    if (!selectedRoots.value.includes(path)) selectedRoots.value.push(path);
  } catch (e) { error.value = String(e?.message || e); }
}
async function loadRoots(initial = false) {
  refreshingRoots.value = true;
  try {
    const locations = await invoke('discovery_roots');
    if (!active) return;
    const previous = roots.value, custom = previous.filter(root => root.kind === 'custom' && !locations.some(item => item.path === root.path));
    roots.value = [...locations, ...custom];
    if (initial) {
      selectedRoots.value = locations.filter(localDisk).map(root => root.path);
      if (!selectedRoots.value.length) selectedRoots.value = locations.filter(root => root.label === '图片').map(root => root.path);
    } else {
      selectedRoots.value = [...new Set([...selectedRoots.value, ...locations.filter(root => localDisk(root) && !previous.some(item => item.path === root.path)).map(root => root.path)])];
    }
  } catch (e) { if (active) error.value = String(e?.message || e); }
  finally { refreshingRoots.value = false; }
}
function addManualPath() {
  const path = manualPath.value.trim().replace(/^"|"$/g, '');
  if (!path) return;
  if (!roots.value.some(root => root.path === path)) roots.value.push({ path, label: path, kind: 'custom' });
  if (!selectedRoots.value.includes(path)) selectedRoots.value.push(path);
  manualPath.value = '';
}
function fullSearch() { skipHidden.value = false; skipSystem.value = false; minKB.value = 0; void start(); }
async function start() {
  if (locked.value || initializing.value) return;
  if (!chatMode.value && (!Number.isFinite(minKB.value) || minKB.value < 0 || minKB.value > 1048576)) { error.value = '最小文件大小应为 0–1048576 KB。'; return; }
  starting.value = true;
  clearResults();
  try {
    const options = chatMode.value
      ? { roots: [], chat: { ...chat.value }, includeVideos: false, skipHidden: false, skipSystem: true, minBytes: 0 }
      : { roots: [...selectedRoots.value], includeVideos: includeVideos.value, skipHidden: skipHidden.value, skipSystem: skipSystem.value, minBytes: Math.floor(minKB.value * 1024) };
    const jobId = await invoke('discovery_start', { libraryId: props.libraryId, options });
    if (!active) return;
    progress.value = { jobId, phase: 'searching', chat: options.chat };
    page.value = 0; query.value = ''; await refresh();
  } catch (e) { error.value = String(e?.message || e); }
  finally { starting.value = false; }
}
async function stop() {
  stopping.value = true;
  try { await invoke('discovery_cancel', { jobId: progress.value.jobId }); await refresh(); }
  catch (e) { error.value = String(e?.message || e); stopping.value = false; }
}
function selectPage() { selection.value = [...new Set([...selection.value, ...available.value.map(folder => folder.path)])].slice(0, 200); }
async function importSelected() {
  importing.value = true; error.value = ''; message.value = '';
  try {
    const result = await invoke('discovery_import', { libraryId: props.libraryId, jobId: progress.value.jobId, paths: [...selection.value] });
    if (!active) return;
    importSkipped.value = result.skipped;
    const albumIds = result.albums.map(album => album.id);
    message.value = `已加入 ${albumIds.length} 个文件夹并提交索引队列。${result.skipped.length ? `另有 ${result.skipped.length} 项未加入，详见下方。` : ''}可返回图库查看；若索引已暂停，请在主窗口继续。`;
    selection.value = [];
    emit('imported', { libraryId: props.libraryId, albumIds });
    await refresh();
  } catch (e) { error.value = String(e?.message || e); }
  finally { importing.value = false; }
}
function close() { if (viewer.value) { viewer.value = null; return; } if (!importing.value && !starting.value) emit('close'); }
function trapFocus(event) {
  const controls = [...(dialog.value?.querySelectorAll('button:not(:disabled), input:not(:disabled), summary') || [])];
  if (!controls.length) { event.preventDefault(); return; }
  if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === dialog.value)) { event.preventDefault(); controls.at(-1).focus(); }
  else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
}
watch(query, () => { if (!progress.value) return; requestVersion++; clearTimeout(queryTimer); queryTimer = setTimeout(() => { page.value = 0; void refresh(); }, 250); });
watch(view, () => { page.value = 0; if (progress.value) void refresh(); });
watch(page, () => { if (progress.value) void refresh(); });
onMounted(async () => {
  await nextTick(); dialog.value?.focus();
  try {
    await refresh();
    if (!active) return;
    const previous = progress.value;
    if (previous) {
      chatMode.value = !!previous.chat;
      if (previous.chat) chat.value = { ...previous.chat };
      else if (props.openChat) message.value = '磁盘搜索正在运行，停止或完成后可切换到微信 / QQ。';
    }
    if (!chatMode.value) await loadRoots(true);
    if (!active) return;
    initializing.value = false;
    if (chatMode.value && !searching.value && !progress.value && !error.value) await start();
    if (!active) return;
    timer = setInterval(() => { if (searching.value && !pendingRequests) void refresh(); }, 600);
  } catch (e) { if (active) error.value = String(e?.message || e); }
  finally { initializing.value = false; }
});
onBeforeUnmount(() => { active = false; clearInterval(timer); clearTimeout(queryTimer); });
</script>

<style scoped>
.source-switch{display:flex;gap:5px;background:#10191f;padding:4px;border-radius:11px;margin-bottom:20px}
.disk-discovery .source-switch button{flex:1;border:0;font-size:13px;padding:7px 3px;color:#bac9d3;background:transparent}
.disk-discovery .source-switch button[aria-pressed=true]{background:#304440;color:#c8f4da;font-weight:600}
.chat-counts{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px;margin:18px 0}
.chat-counts div{border-left:2px solid #9baeb844;padding-left:13px}
.chat-counts strong{display:block;color:#e9edf0;font:600 26px/1.25 system-ui;font-variant-numeric:tabular-nums}
.chat-counts span,.chat-guidance{font-size:12px;color:#b6c3ce}
.chat-counts .wechat{border-color:#65dfa7}.wechat strong{color:#84e8bd}
.chat-counts .qq{border-color:#83caff}.qq strong{color:#9bd3ff}
.chat-guidance p{margin:4px 0;color:inherit}
.chat-guidance details{margin:8px 0;overflow-wrap:anywhere}
.chat-guidance ul{max-height:144px;overflow:auto;padding:4px 0}
.chat-guidance summary{cursor:pointer;color:#b3e5ca}
.chat-tag{position:absolute;top:8px;right:8px;border-radius:5px;padding:2px 7px;background:#0a2322df;color:#90f2bf;font-size:11px;pointer-events:none}
.chat-tag.qq,.chat-tag.qqPreview{background:#0c2238df;color:#a6d7ff}
.photo-card:has(.photo-badge) .chat-tag{top:34px}
.folder-source{color:#b3e5ca}

.locations-heading{display:flex;justify-content:space-between;align-items:center;gap:8px}.locations-heading button{font-size:11px;padding:4px 8px}.root-actions{display:flex;gap:6px;flex-wrap:wrap}.root-actions button{font-size:11px}.manual-location{display:flex;gap:6px;margin:0 0 8px}.manual-location input{width:0;flex:1;min-width:0;font-size:11px!important}.manual-location button{padding:5px 8px!important;font-size:11px!important}.scope{display:block;margin:6px 0;overflow-wrap:anywhere}.scan-help{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:16px;padding:12px;border-radius:8px;background:#b3e5ca08}.scan-help button{font-size:12px}.live-result{font-size:12px;color:#b3e5ca!important;margin-top:14px!important}
.view-switch{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0}.view-switch button[aria-pressed=true]{color:#b3e5ca;border-color:#b3e5ca88;background:#b3e5ca12}.view-switch small{margin-left:auto}.photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(165px,1fr));gap:14px;max-height:650px;overflow:auto;padding:2px}.photo-card{position:relative;border:1px solid #ffffff15;border-radius:11px;overflow:hidden;background:#121b21;min-width:0}.photo-card.selected{border-color:#b3e5ca}.photo-open{position:relative;display:block;width:100%;height:180px;border:0!important;border-radius:0!important;padding:0!important;overflow:hidden}.photo-open:hover{background:#11191e!important}.photo-caption{display:flex;align-items:center;gap:9px;padding:10px;cursor:pointer}.photo-caption span{min-width:0}.photo-caption strong,.photo-caption small{display:block;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:11px;font-weight:400}.photo-caption strong{font-size:12px;color:#e9edf0;margin-bottom:2px}.media-kind{position:absolute;right:8px;bottom:8px;padding:2px 6px;background:#0b1117c9;border-radius:4px;font-size:10px}.photo-badge{position:absolute;left:7px;top:7px;font-size:10px;background:#101d17dc;color:#b3e5ca;padding:2px 6px;border-radius:4px;pointer-events:none}.folder-row .folder-previews{display:flex;gap:4px;flex:0 0 auto;max-width:180px}.folder-previews button{width:55px;height:58px;padding:0!important;overflow:hidden;border-radius:5px!important}.photo-grid>.empty{grid-column:1/-1}.photo-open:focus-visible{outline:2px solid #b3e5ca;outline-offset:-3px}@media(max-width:1000px){.photo-grid{grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:10px}.photo-open{height:150px}.folder-row .folder-previews button:not(:first-child){display:none}.view-switch small{margin-left:0}}@media(max-width:760px){.photo-grid{max-height:none}}
.disk-discovery{position:fixed;inset:40px 0 0;z-index:999;background:#121b21;color:#e9edf0;overflow:auto;padding:28px 38px;font:14px/1.6 system-ui,"Microsoft YaHei",sans-serif;outline:0;user-select:text}.disk-discovery header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:24px}.eyebrow{font-size:11px;letter-spacing:2px;color:#b3e5ca}.disk-discovery h1{font-size:27px;font-weight:600;margin:5px 0}.disk-discovery h2{font-size:17px;font-weight:600;margin:0 0 7px}.disk-discovery p{color:#9ca7b2;margin:4px 0 14px}.disk-discovery button{border:1px solid #ffffff22;background:#ffffff08;color:inherit;border-radius:9px;padding:8px 13px;font:inherit;cursor:pointer;white-space:nowrap}.disk-discovery button:hover:enabled{background:#ffffff18}.disk-discovery button:disabled{opacity:.4;cursor:default}.disk-discovery button.primary{background:#b3e5ca;color:#143426;font-weight:600;border-color:transparent}.wide{width:100%;margin:12px 0}.discovery-layout{display:grid;grid-template-columns:290px minmax(0,1fr);gap:24px}.card{background:#1c252b;border:1px solid #ffffff14;border-radius:16px;padding:22px}.settings{align-self:start}.settings>small{display:block;margin-top:12px}.disk-discovery small{font-size:12px;color:#9ca7b2;overflow-wrap:anywhere}.root-option{display:flex;align-items:center;gap:11px;padding:10px 0;border-bottom:1px solid #ffffff0c;cursor:pointer}.root-option span{min-width:0}.root-option strong,.root-option small{display:block}.root-option strong{font-weight:500}.disk-discovery input[type=checkbox]{accent-color:#b3e5ca;width:16px;height:16px;flex-shrink:0}.check{display:flex;gap:10px;align-items:center;margin:12px 0}.filter-title{margin-top:20px!important}.size-filter{display:block;color:#9ca7b2;margin-top:14px}.disk-discovery input:not([type=checkbox]){border:1px solid #ffffff22;border-radius:8px;background:#10191f;color:#e9edf0;padding:9px 11px;font:inherit;box-sizing:border-box;outline:none}.disk-discovery input:focus{border-color:#b3e5ca}.size-filter input{width:100%;display:block;margin:5px 0}.discovery-layout main{min-width:0}.summary-title{display:flex;justify-content:space-between}.statistics{display:flex;gap:42px;margin:18px 0}.statistics strong{display:block;font-size:29px;color:#b3e5ca;font-weight:600;font-variant-numeric:tabular-nums}.statistics span{font-size:12px;color:#9ca7b2}.current-path{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.results{margin-top:20px}.result-heading{display:flex;justify-content:space-between;gap:20px;align-items:center}.result-heading p{font-size:12px}.result-heading input{width:240px;min-width:160px}.selection-bar{display:flex;align-items:center;gap:10px;margin:14px 0;font-size:12px;flex-wrap:wrap}.selection-bar span{color:#9ca7b2}.folder-list{max-height:460px;overflow:auto}.folder-row{display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid #ffffff14;cursor:pointer}.folder-row>div{flex:1;min-width:0}.folder-row strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}.folder-row small{display:block}.samples{opacity:.65;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.folder-icon{font-size:25px;color:#b3e5ca}.badge{font-size:11px;color:#b3e5ca;background:#b3e5ca12;border-radius:5px;padding:3px 7px;flex-shrink:0}.pagination{display:flex;align-items:center;justify-content:center;gap:15px;font-size:12px;margin:15px 0}.import-bar{display:flex;align-items:center;justify-content:space-between;gap:15px;border-top:1px solid #ffffff14;padding-top:18px;margin-top:15px;flex-wrap:wrap}.notice{padding:12px 16px;border:1px solid #b3e5ca33;border-radius:10px;background:#b3e5ca08;color:#b3e5ca!important;margin:16px 0!important}.error{border-color:#fca5a544;background:#fca5a508;color:#fecaca!important}.empty{text-align:center;padding:70px 24px;color:#9ca7b2}.empty-icon{font-size:66px;color:#b3e5ca}.spinner{width:20px;height:20px;border:2px solid #b3e5ca33;border-top-color:#b3e5ca;border-radius:50%;animation:spin 1s linear infinite}.disk-discovery details{font-size:12px;color:#9ca7b2;overflow-wrap:anywhere;margin-top:12px}.disk-discovery summary{cursor:pointer}@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:1000px){.disk-discovery{padding:22px}.discovery-layout{grid-template-columns:250px minmax(0,1fr);gap:16px}.card{padding:17px}.result-heading{flex-direction:column;align-items:stretch}.result-heading input{width:100%}.statistics{gap:20px}.statistics strong{font-size:25px}}@media(max-width:760px){.discovery-layout{grid-template-columns:1fr}.disk-discovery header{flex-direction:column}}

.disk-discovery.chat-mode{padding:20px 30px}
.disk-discovery.chat-mode header{margin-bottom:16px;align-items:center}
.chat-mode header h1{margin:0}
.chat-mode header p,.chat-mode .result-heading p{margin:0}
.chat-mode .scan-summary{padding:15px 20px}
.chat-mode .chat-counts{margin:10px 0;gap:8px}
.chat-mode .chat-guidance p{margin:2px 0}
.chat-mode .chat-guidance details{margin:5px 0}
.chat-mode .results{margin-top:14px;padding:16px 20px}
.chat-mode .view-switch{margin:8px 0}
.chat-mode .selection-bar{margin:8px 0 12px}
.chat-mode .view-switch button,.chat-mode .selection-bar button{padding:5px 10px}
@media(max-width:800px){.disk-discovery.chat-mode{padding:16px}.chat-mode .results,.chat-mode .scan-summary{padding:14px}}
@media(max-height:800px) and (min-width:800px){
  .chat-mode header .eyebrow{display:none}
  .chat-mode .chat-counts div{display:flex;align-items:center;gap:8px}
  .chat-mode .chat-counts strong{font-size:21px}
  .chat-mode .chat-counts{grid-template-columns:repeat(auto-fit,minmax(120px,1fr))}
}
</style>
