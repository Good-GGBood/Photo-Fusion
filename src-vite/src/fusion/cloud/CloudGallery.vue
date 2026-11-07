<template>
  <section class="cloud-gallery" :style="{top: titleHeight + 'px'}" aria-label="Photo Fusion 智能图库">
    <header><div><strong>Photo Fusion <span>智能图库</span></strong><small>{{ username }} · LibrePhotos</small></div><div class="actions"><button class="btn btn-sm rounded-box" @click="refresh">刷新图库</button><button class="btn btn-sm btn-primary rounded-box" @click="$emit('close')">返回桌面设置</button></div></header>
    <nav aria-label="智能图库导航"><button v-for="item in routes" :key="item.id" class="btn btn-sm btn-ghost rounded-box" :class="{active: current === item.id}" @click="navigate(item.id)">{{ item.label }}</button></nav>
    <p v-if="error" class="notice error" role="alert">{{ error }} <button class="btn btn-sm rounded-box" @click="mountView">重试</button></p>
    <div ref="stage" class="cloud-stage"><p role="status">{{ error ? '请返回设置检查服务和账号。' : '正在打开智能图库…' }}</p></div>
    <small class="cloud-footer">本机服务 · 照片、相册与手机共用 · LibrePhotos MIT</small>
  </section>
</template>
<script setup>
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
defineProps({ username: String });const emit = defineEmits(['close', 'error']);
const stage = ref(null), error = ref(''), current = ref('photos');
const titleHeight = document.querySelector('[data-tauri-drag-region]') ? 40 : 0;
const routes = [{id:'photos',label:'时间线'}, {id:'search',label:'智能搜索'}, {id:'people',label:'人脸'}, {id:'albums',label:'相册与地图'}, {id:'sharing',label:'共享'}, {id:'jobs',label:'任务'}, {id:'settings',label:'设置'}, {id:'admin',label:'用户管理'}];
let resizeObserver, themeObserver, frame, alive = true, mounted = false, resizing = false;
const view = (action, payload) => invoke('cloud_view', { action, payload });
function bounds() { const r = stage.value.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height,dpr:window.devicePixelRatio}; }
function palette() {
  const css = getComputedStyle(document.documentElement), canvas = document.createElement('canvas');canvas.width=canvas.height=1;
  const context = canvas.getContext('2d', {willReadFrequently:true});
  const color = name => { context.clearRect(0,0,1,1);context.fillStyle=css.getPropertyValue(`--color-${name}`).trim()||'#808080';context.fillRect(0,0,1,1);return '#'+[...context.getImageData(0,0,1,1).data].slice(0,3).map(n=>n.toString(16).padStart(2,'0')).join(''); };
  const bg=color('base-300'),text=color('base-content');
  const luminance=value=>[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)).reduce((a,b)=>a+b,0);
  const mix=(a,b)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*.8+parseInt(b.slice(i,i+2),16)*.2).toString(16).padStart(2,'0')).join('');
  return {bg,text,panel:color('base-200'),surface:color('base-100'),muted:mix(text,bg),primary:color('primary'),onPrimary:color('primary-content'),border:mix(bg,text),dark:luminance(bg)<luminance(text),radius:parseFloat(css.getPropertyValue('--radius-box'))*16||8,lang:document.documentElement.lang.startsWith('en')?'en':'zh_Hans'};
}
async function updateTheme() { if(alive) try{await view('theme',palette());}catch(e){error.value=String(e);} }
async function mountView() {error.value='';await nextTick();try{await updateTheme();await view('show',{route:current.value,bounds:bounds()});mounted=true;if(!alive)await view('hide');}catch(e){error.value=String(e);emit('error',error.value);} }
async function resize() {if(!alive||!mounted||resizing)return;resizing=true;try{await view('resize',{bounds:bounds()});}catch(e){error.value=String(e);}finally{resizing=false;} }
function scheduleResize(){cancelAnimationFrame(frame);frame=requestAnimationFrame(resize);}
async function navigate(route){try{if(!mounted){current.value=route;await mountView();return;}await view('navigate',{route});current.value=route;}catch(e){error.value=String(e);} }
async function refresh(){try{await view('reload');}catch(e){error.value=String(e);} }
onMounted(async()=>{await mountView();if(!alive)return;resizeObserver=new ResizeObserver(scheduleResize);resizeObserver.observe(stage.value);themeObserver=new MutationObserver(()=>{void updateTheme();scheduleResize();});themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','style','class','lang']});window.addEventListener('resize',scheduleResize);});
onUnmounted(()=>{alive=false;resizeObserver?.disconnect();themeObserver?.disconnect();window.removeEventListener('resize',scheduleResize);cancelAnimationFrame(frame);void view('hide');});
</script>
<style scoped>
.cloud-gallery{position:fixed;inset:0;z-index:1100;display:flex;flex-direction:column;background:var(--color-base-300);color:var(--color-base-content)}header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 20px;background:var(--color-base-200);border-bottom:1px solid var(--fusion-line)}header strong{font-size:16px}header span{color:var(--color-primary);font-weight:500;margin-left:8px}header small{display:block}small{color:var(--fusion-muted)}.actions{display:flex;gap:8px}.fusion .cloud-gallery nav{margin:0;padding:8px 16px;border-radius:0;flex-shrink:0;flex-wrap:wrap}.cloud-stage{flex:1;min-height:40px;position:relative;display:grid;place-items:center;background:var(--color-base-300)}.cloud-footer{padding:6px 20px;border-top:1px solid var(--fusion-line)}
</style>
