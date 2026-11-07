// UI demonstration only: real photo access is provided by the Tauri adapter.
import { createApp } from 'vue';
import FusionWorkspace from './FusionWorkspace.vue';
import '../assets/app.css';
import { emptyState } from './core.mjs';
const demoTags = [{ id: 1, name: '旅行' }, { id: 2, name: '杭州' }, { id: 3, name: '家人' }, { id: 4, name: '灵感素材' }];
const demoAssets = [
  ...Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `西湖漫步_${String(i + 1).padStart(3, '0')}.jpg`, file_path: `D:\\照片\\2026\\杭州\\西湖漫步_${i + 1}.jpg`, taken_date: 1780286400 + i * 1800, hasCaptureDate: true, geo_name: '杭州' })),
  ...Array.from({ length: 5 }, (_, i) => ({ id: i + 20, name: `周末聚会_${i + 1}.heic`, file_path: `D:\\照片\\2026\\家人\\周末聚会_${i + 1}.heic`, taken_date: 1780977600 + i * 600, hasCaptureDate: true, geo_name: '上海' })),
];
let state = emptyState();
state.tagParents = { 2: [1] }; state.tagAliases = { 2: ['Hangzhou', '西湖'] };
state.fields = [{ id: 'source', name: '素材来源', type: 'text' }, { id: 'project', name: '所属项目', type: 'text' }];
try { state = JSON.parse(localStorage.getItem('photo-fusion-demo') || 'null') || state; } catch {}
const adapter = {
  async load() { return state; },
  async save(next) { state = structuredClone(next); localStorage.setItem('photo-fusion-demo', JSON.stringify(next)); },
  async assets(progress) { progress?.(demoAssets.length); return demoAssets; },
  async tags() { return [...demoTags]; },
  async createTag(name) { demoTags.push({ id: Math.max(...demoTags.map(t => t.id)) + 1, name }); },
  async applyTags() {}, async saveEvent() {},
  async remote() { throw new Error('当前为示例界面；请在桌面开发版中连接真实 LibrePhotos 服务。'); },
  async open() { throw new Error('当前为示例界面，未打开外部服务。'); },
};
createApp(FusionWorkspace, { adapter, demo: true, onClose: () => { location.href = '/fusion-preview.html'; } }).mount('#app');
