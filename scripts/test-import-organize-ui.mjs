// Real Vue date dialog with explicit replacements for IPC, source picker,
// selection providers and child dialogs. No disk/HTTP/native GUI claim.
import path from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work',process.env.FUSION_TEST_PHASE||'integration-phase34');
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const zh=JSON.parse(await readFile(path.join(root,'src-vite/src/locales/zh-CN.json'),'utf8'));
const mock=`import {reactive} from 'vue';
window.dateQA={calls:[],events:{},completed:[],closed:0};
export const config=reactive({settings:{groupRawJpegPairs:true,folderSort:0}});
export const libConfig=reactive({_libraryId:'first',destFolder:{}});
window.dateQA.config=config;window.dateQA.library=libConfig;
function subscription(key,fn){(window.dateQA.events[key]??=new Set()).add(fn);return Promise.resolve(()=>window.dateQA.events[key].delete(fn));}
window.dateQA.send=(key,payload)=>{for(const fn of window.dateQA.events[key]||[])fn({payload});};
export const listenImportOrganizeProgress=fn=>subscription('progress',fn);
export const listenImportOrganizeFinished=fn=>subscription('finished',fn);
export const listen=(key,fn)=>subscription(key,fn);
export const importAndOrganize=(...args)=>{window.dateQA.calls.push({method:'start',args});return Promise.resolve();};
export const cancelImportAndOrganize=(...args)=>{window.dateQA.calls.push({method:'cancel',args});return Promise.resolve();};
export const countFolder=async()=>[0,3,1024,0,0];
export const fetchFolder=async()=>({id:2,path:'C:/qa/target',name:'target',children:[]});
export const openFolderDialog=async()=> 'C:/qa/source';
export const formatFileSize=value=>String(value)+' B';
export const useAlbumSelectionProvider=()=>{};
export const useUIStore=()=>({pushInputHandler(){},removeInputHandler(){},isInputActive(){return true;}});`;
const html=`<html data-theme="light"><div id="app"></div><script type="module">
import {createApp,h} from 'vue';import {createI18n} from 'vue-i18n';import zh from '/src/locales/zh-CN.json';import Dialog from '/src/components/ImportOrganizeDialog.vue';import '/src/assets/app.css';
window.mountDate=()=>{window.dateApp=createApp({render:()=>h(Dialog,{album:{id:2,path:'C:/qa/target'},onComplete:r=>window.dateQA.completed.push(r),onCancel:()=>{window.dateQA.closed++;window.dateApp.unmount();}})});window.dateApp.use(createI18n({legacy:false,locale:'zh-CN',messages:{'zh-CN':zh}}));window.dateApp.mount('#app');};window.mountDate();</script></html>`;
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{
 name:'date-dialog-scope-qa',enforce:'pre',resolveId(id){if(id.startsWith('/qa/'))return '\0'+id;},
 load(id){
  if(id==='\0/qa/date-mock.js')return mock;
  if(/^\0\/qa\/(AlbumFolder|ModalDialog|TButton)\.js$/.test(id)){
   const name=id.match(/\/qa\/(\w+)\.js/)[1];
   return "import {h} from 'vue';export default {inheritAttrs:false,props:['title','width','positionKey','children','albumId','rootPath','allowContextMenu','icon','selected','tooltip'],setup(p,{slots,attrs}){return ()=>h('"+(name==='TButton'?'button':'section')+"',attrs,slots.default?.());}};";
  }
 },transform(code,id){
  if(id.endsWith('/ImportOrganizeDialog.vue')){
   for(const name of ['@/common/api','@/common/config','@/common/utils','@/stores/uiStore','@/composables/useAlbumSelection','@tauri-apps/api/event'])code=code.replaceAll("'"+name+"'","'/qa/date-mock.js'");
   for(const name of ['AlbumFolder','ModalDialog','TButton'])code=code.replaceAll("'@/components/"+name+".vue'","'/qa/"+name+".js'");
   return code;
  }
 },configureServer(s){s.middlewares.use(async(req,res,next)=>{
  if(req.url?.split('?')[0]==='/date-dialog-qa'){res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/date-dialog-qa',html));return;}
  next();
 });}
}],server:{port:3681,host:'127.0.0.1',strictPort:true}});
await server.listen();const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});const page=await browser.newPage({viewport:{width:1100,height:900}});const checks=[],errors=[];
page.on('pageerror',e=>errors.push(e.message));function passed(label){checks.push(label);console.log('PASS',label);}
async function send(key,payload){await page.evaluate(({key,payload})=>window.dateQA.send(key,payload),{key,payload});}
async function start(){await page.getByRole('button',{name:zh.album.edit.select_folder,exact:true}).first().click();await page.getByRole('button',{name:zh.import_organize.import,exact:true}).click();await page.waitForFunction(()=>window.dateQA.calls.some(c=>c.method==='start'));return page.evaluate(()=>window.dateQA.calls.filter(c=>c.method==='start').at(-1).args);}
try{
 await page.goto('http://127.0.0.1:3681/date-dialog-qa');const first=await start();assert.equal(first[5],'first');assert.equal(first[7],true);assert.match(first[6],/^[a-f0-9-]{36}$/);
 await send('progress',{batchId:'other',libraryId:'first',processed:99,total:99});assert.equal(await page.locator('progress').getAttribute('value'),null);
 await send('progress',{batchId:first[6],libraryId:'first',phase:'importing',processed:1,total:3,totalSize:100,imported:1,skipped:0,failed:0});assert.equal(await page.locator('progress').getAttribute('value'),'1');
 await send('finished',{batchId:'other',libraryId:'first',result:{cancelled:false,completedPaths:[]}});assert.equal(await page.getByRole('button',{name:zh.msgbox.cancel,exact:true}).count(),1);
 passed('Actual Chinese Vue dialog keeps its batch/library boundary and ignores unrelated progress and completion events');
 await page.evaluate(()=>{window.dateQA.library.destFolder.folderPath='D:/changed-target';window.dateQA.config.settings.groupRawJpegPairs=false;});
 await page.getByRole('button',{name:zh.msgbox.cancel,exact:true}).click();const cancelled=await page.evaluate(()=>window.dateQA.calls.at(-1));assert.deepEqual(cancelled,{method:'cancel',args:[first[6],'first']});
 await send('finished',{batchId:first[6],libraryId:'first',result:{cancelled:true,completedPaths:['C:/qa/source/done.JPG'],total:3,imported:1,skipped:0,failed:0}});
 await page.getByRole('button',{name:zh.import_organize.continue,exact:true}).click();await page.waitForFunction(()=>window.dateQA.calls.filter(c=>c.method==='start').length===2);const second=await page.evaluate(()=>window.dateQA.calls.filter(c=>c.method==='start').at(-1).args);
 assert.equal(second[2],first[2]);assert.equal(second[7],true);assert.notEqual(second[6],first[6]);assert.deepEqual(second[4],['C:/qa/source/done.JPG']);
 passed('Cancel names the original session; Continue retains its original destination/RAW policy and completed inputs while using a new receipt batch');
 const previous=await page.locator('progress').getAttribute('value');await send('progress',{batchId:first[6],libraryId:'first',processed:77,total:77});assert.equal(await page.locator('progress').getAttribute('value'),previous);
 await page.evaluate(()=>window.dateQA.library._libraryId='second');await page.waitForFunction(()=>!document.querySelector('progress'));assert.equal(await page.evaluate(()=>window.dateQA.closed),1);
 await send('finished',{batchId:second[6],libraryId:'first',result:{cancelled:false,completedPaths:[]}});assert.equal(await page.evaluate(()=>window.dateQA.completed.length),1);
 passed('Switching libraries closes the old dialog; delayed old completion cannot render success or mutate the new library');
 assert.deepEqual(errors,[]);await writeFile(path.join(work,'organize-ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue date dialog and Chinese dictionary; IPC, picker, selection providers and child components replaced. No real IO/HTTP/native-window or full GUI claim.'},null,2));
}catch(error){await page.screenshot({path:path.join(work,'organize-ui-failure.png')});await writeFile(path.join(work,'organize-ui-failure.json'),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText()},null,2));throw error;}
finally{await browser.close();await server.close();}
