// Actual Vue/Pinia/i18n component and theme; Tauri IPC/download events mocked.
// This verifies UI lifecycle/races, not native transfer or ONNX inference.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work/integration-phase15');await mkdir(work,{recursive:true});
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const html=`<html data-theme="light"><style>body{margin:0;padding:25px}#app{max-width:720px}</style><div id="app"></div><script type="module">
import {createApp,h,ref} from 'vue';import {createPinia} from 'pinia';import {createI18n} from 'vue-i18n';import Model from '/src/fusion/ModelControl.vue';import zh from '/src/locales/zh-CN.json';import en from '/src/locales/en.json';import '/src/assets/app.css';import '/src/fusion/workspace.css';
const i18n=createI18n({legacy:false,locale:'zh-CN',messages:{'zh-CN':zh,en}});createApp({setup(){const show=ref(true);return()=>h('div',{},[h('button',{onClick:()=>show.value=!show.value},'Toggle panel'),h('button',{onClick:()=>i18n.global.locale.value=i18n.global.locale.value==='en'?'zh-CN':'en'},'Switch language'),show.value?h(Model):null]);}}).use(createPinia()).use(i18n).mount('#app');</script></html>`;
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'model-control-qa',configureServer(s){s.middlewares.use('/model-control-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/model-control-qa',html));});}}],server:{port:3663,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1000,height:800}}),page=await context.newPage();
let state={activeModel:0,multilingualAvailable:false,download:{state:'paused',downloadId:10,progress:20,downloadedBytes:104857600,totalBytes:543571767,file:'text_model.onnx',error:null}},handler,resolveRun,rejectRun;
const calls=[],checks=[],errors=[];const snapshot=()=>structuredClone(state);
await page.exposeFunction('__modelInvoke',async(command,args={})=>{
 calls.push(command);
 if(command==='plugin:event|listen'){handler=args.handler;return 1;}
 if(command==='plugin:event|unlisten')return;
 if(command==='plugin:event|emit'){assert.equal(args.event,'settings-imageSearchModel-changed');return;}
 if(command==='get_image_search_model_status')return snapshot();
 if(command==='set_image_search_model'){assert.ok([0,1].includes(args.model));state.activeModel=args.model;return snapshot();}
 if(command==='download_multilingual_image_search_model'){
  state.download={...state.download,state:'downloading',downloadId:state.download.downloadId+1,error:null};
  return new Promise((resolve,reject)=>{resolveRun=resolve;rejectRun=reject;});
 }
 if(command==='cancel_multilingual_image_search_model_download'){state.download.state='paused';state.download.error=null;rejectRun?.(new Error('Download canceled'));return;}
 throw new Error('Unexpected IPC '+command);
});
await page.addInitScript(()=>{let counter=1;window.__modelCallbacks={};window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__modelInvoke(c,a),transformCallback:fn=>{const id=counter++;window.__modelCallbacks[id]=fn;return id;},convertFileSrc:(f,p)=>`http://${p}.localhost/${f}`};window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};});
page.on('pageerror',e=>errors.push(e.message));
async function event(value=state.download){await page.evaluate(({handler,payload})=>window.__modelCallbacks[handler]?.({event:'image_search_model_download_progress',id:1,payload}),{handler,payload:structuredClone(value)});}
async function complete(){state.multilingualAvailable=true;state.download={...state.download,state:'complete',progress:100,downloadedBytes:state.download.totalBytes,file:'complete'};resolveRun?.();await event();}
const passed=s=>{checks.push(s);console.log('PASS '+s);};
try{
 await page.goto('http://127.0.0.1:3663/model-control-qa');await page.getByText('下载已暂停，可继续',{exact:true}).waitFor();await page.getByText(/100.0 \/ 518.4 MB/).waitFor();
 assert.equal(calls.filter(c=>c==='set_image_search_model').length,0);passed('Reopened panel displays persisted paused bytes without selecting another model');
 await page.getByRole('button',{name:'继续下载',exact:true}).click();await event();await page.getByRole('button',{name:'暂停下载',exact:true}).waitFor();
 state.download={...state.download,progress:45,downloadedBytes:244000000};await event();await page.getByText(/232.7 \/ 518.4 MB/).waitFor();
 state.download={...state.download,state:'retrying',error:'测试连接中断，正在自动重试'};await event();await page.getByText('网络中断，稍后自动继续',{exact:true}).waitFor();
 await page.getByRole('button',{name:'暂停下载',exact:true}).click();await page.getByText('下载已暂停，可继续',{exact:true}).waitFor();assert.equal(calls.filter(c=>c==='cancel_multilingual_image_search_model_download').length,1);
 assert.equal(await page.getByRole('alert').count(),0);
 passed('Resume and pause reflect backend events and retained progress; cancellation is handled without an error alert');
 await page.getByRole('button',{name:'继续下载',exact:true}).click();await event();await page.getByRole('button',{name:'暂停下载',exact:true}).waitFor();
 await page.getByRole('button',{name:'Toggle panel',exact:true}).click();await page.getByRole('button',{name:'Toggle panel',exact:true}).click();await page.getByRole('button',{name:'暂停下载',exact:true}).waitFor();
 assert.equal(calls.filter(c=>c==='cancel_multilingual_image_search_model_download').length,1);passed('Unmount/reopen retains the ongoing run and does not send an implicit cancellation');
 await complete();await page.getByText('多语言模型安装完成',{exact:true}).waitFor();assert.equal(await page.getByRole('combobox',{name:'选择模型',exact:true}).inputValue(),'0');assert.equal(calls.filter(c=>c==='set_image_search_model').length,0);
 passed('Finishing a background download leaves the selected model unchanged');
 await page.getByRole('combobox',{name:'选择模型',exact:true}).selectOption('1');assert.equal(state.activeModel,1);await page.getByRole('button',{name:'重新安装多语言模型',exact:true}).click();await event();
 await page.getByRole('combobox',{name:'选择模型',exact:true}).selectOption('0');await complete();await page.getByText('多语言模型安装完成',{exact:true}).waitFor();assert.equal(await page.getByRole('combobox',{name:'选择模型',exact:true}).inputValue(),'0');assert.equal(state.activeModel,0);
 passed('Default model remains selectable during a download and completion cannot overwrite the later choice');
 const old={...state.download,downloadId:1,state:'downloading',progress:0};await event(old);await page.getByText('多语言模型安装完成',{exact:true}).waitFor();await event({...state.download,state:'downloading',progress:999});await page.getByText('多语言模型安装完成',{exact:true}).waitFor();
 passed('Old run events and malformed progress cannot replace current UI state');
 const light=await page.getByRole('region',{name:'共用本地 AI 模型',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor);
 await page.screenshot({path:path.join(work,'model-control-light-zh.png')});await page.getByRole('button',{name:'Switch language',exact:true}).click();await page.getByRole('button',{name:'Reinstall multilingual model',exact:true}).waitFor();
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.waitForTimeout(300);const dark=await page.getByRole('region',{name:'Shared local AI model',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor);assert.notEqual(light,dark);await page.screenshot({path:path.join(work,'model-control-dark-en.png')});
 passed('Real Chinese/English resources render and the shared control follows the active DaisyUI theme');
 assert.deepEqual(errors,[]);await writeFile(path.join(work,'model-control-ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue component, Pinia and i18n/theme in Chromium. Tauri IPC and download event responses are mocked; not native E2E, real HTTP transfer, or ONNX validation.'},null,2));
}finally{resolveRun?.();await context.close();await browser.close();await server.close();}
