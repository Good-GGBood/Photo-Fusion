// Actual GridView/Thumbnail SFCs and Content handlers; generated media and IPC.
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {browserRuntime} from './browser-test-runtime.cjs';

const root=path.resolve(import.meta.dirname,'..');
const work=path.join(root,'work/thumbnail-recovery');await mkdir(work,{recursive:true});
const content=await readFile(path.join(root,'src-vite/src/components/Content.vue'),'utf8');
const handler=content.slice(content.indexOf('function handleThumbnailError('),content.indexOf('function preserveLoadedThumbnails('));
const fetcher=content.slice(content.indexOf('async function getFileListThumb('),content.indexOf('// Open the image viewer window'));
const listener=content.slice(content.indexOf("  unlistenThumbnailReady = await listen('thumbnail_ready'"),content.indexOf('  // listen for external refresh requests'));
assert.ok(handler&&fetcher&&listener);
const {default:ts}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/typescript/lib/typescript.js')));
const runtime=ts.transpile(handler+'\n'+fetcher+'\n'+listener,{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext});
const html=`<!doctype html><html data-theme="dark"><body><div id="app" style="width:900px;height:700px;display:flex"></div><script type="module">
import {createApp,h,ref,nextTick} from 'vue';import {createPinia,setActivePinia} from 'pinia';
import {i18n,initializeLanguage} from '/src/common/i18n.js';import Grid from '/src/components/GridView.vue';
import {config} from '/src/common/config';
import {getThumbUrl,setThumbLibraryId,getThumbnailDataUrl,getCachedThumbnailDataUrl} from '/src/common/utils';
import '/src/assets/app.css';
const pinia=createPinia();setActivePinia(pinia);await initializeLanguage('en');setThumbLibraryId('restore-fixture');
const fileList=ref([{id:42,name:'generated.jpg',file_path:'C:/generated/image.jpg',file_type:1,album_id:1,thumbnail:getThumbUrl(42)}]);
const selectedItemIndex=ref(0),thumbnailPlaceholder='',yieldToMain=()=>Promise.resolve();
let currentThumbRequestId=1,trustCachedThumbnailRequestId=-1,unlistenThumbnailReady;
let nativeReady=false,fetches=0;
const getFileThumbs=async files=>{fetches++;return files.map(f=>nativeReady?{file_id:f.fileId,error_code:0,thumb_data_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII='}:null)};
const listen=async(_name,callback)=>{window.nativeEvent=callback;return()=>{}};
const clearCachedThumbnailDataUrl=()=>{},getFileInfo=async()=>null;
${runtime}
window.state=()=>({stale:!!fileList.value[0].rawThumbnailStale,fetches,src:fileList.value[0].thumbnail});
window.ready=()=>{nativeReady=true;return window.nativeEvent({payload:{file_ids:[42],invalidate:false}})};
window.unrelated=()=>window.nativeEvent({payload:{file_ids:[999],invalidate:false}});
window.staleErrors=()=>{
 const before=!!fileList.value[0].rawThumbnailStale;
 handleThumbnailError({...fileList.value[0]},getThumbUrl(42));
 handleThumbnailError(fileList.value[0],'http://thumb.localhost/previous-library/42');
 return before===!!fileList.value[0].rawThumbnailStale;
};
createApp({setup:()=>()=>h(Grid,{fileList:fileList.value,gridSize:150,contentReady:true,selectedItemIndex:0,onThumbnailError:handleThumbnailError})})
.use(pinia).use(i18n).mount('#app');
</script></body></html>`;
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const server=await createServer({root:path.join(root,'src-vite'),configFile:path.join(root,'src-vite/vite.config.js'),mode:'test',
 plugins:[{name:'thumbnail-recovery-fixture',configureServer(s){s.middlewares.use('/thumbnail-recovery-fixture',async(_req,res)=>{
 res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/thumbnail-recovery-fixture',html));
 });}}],server:{host:'127.0.0.1',port:0,strictPort:false}});
await server.listen();const {chromium,launchOptions}=browserRuntime();
const browser=await chromium.launch(launchOptions),context=await browser.newContext(),page=await context.newPage();
page.setDefaultTimeout(12000);const errors=[],checks=[];let requests=0;
page.on('pageerror',e=>errors.push(e.message));
await page.route('http://thumb.localhost/**',route=>{requests++;return route.fulfill({status:404,contentType:'text/plain',body:'Cache is rebuilding'});});
await page.exposeFunction('__invoke',async command=>{
 if(command==='get_ffmpeg_backed_image_extensions')return [];
 if(command==='plugin:event|listen')return 1;
 if(command==='plugin:event|unlisten')return null;
 throw Error('Unexpected fixture IPC: '+command);
});
await page.addInitScript(()=>{
 window.__TAURI_INTERNALS__={invoke:(command,args)=>window.__invoke(command,args),transformCallback:()=>1,convertFileSrc:file=>file,
 metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}}};
 window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
});
const report={passed:false,scope:'Actual GridView/Thumbnail SFCs and extracted production Content handlers; generated media and substituted native IPC. Not Windows native E2E.',checks,errors};
try{
 await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/thumbnail-recovery-fixture');
 await page.waitForFunction(()=>window.state?.().stale===true);
 assert.equal(await page.evaluate(()=>window.staleErrors()),true);
 checks.push('Failed protocol image propagates through GridView to the current Content item; recycled items and previous-library paths are ignored.');
 await page.evaluate(()=>window.unrelated());
 assert.equal((await page.evaluate(()=>window.state())).fetches,0);
 checks.push('Unrelated native completion does not refresh the failed item.');
 await page.waitForFunction(()=>document.querySelector('[data-thumbnail-container] img')?.getAttribute('src')?.includes('t='));
 const before=requests;assert.equal(before,2,'Only one immediate HTTP retry is allowed');
 await page.evaluate(()=>window.ready());
 await page.waitForFunction(()=>{const i=document.querySelector('[data-thumbnail-container] img');return i?.complete&&i.naturalWidth===1&&i.classList.contains('opacity-100')});
 assert.equal((await page.evaluate(()=>window.state())).stale,false);
 assert.equal((await page.evaluate(()=>window.state())).fetches,1);
 checks.push('Native rebuild completion replaces the failed request with decoded image bytes without reopening the gallery.');
 const loaded=await page.locator('[data-thumbnail-container] img').getAttribute('src');
 await page.evaluate(()=>window.ready());
 assert.equal((await page.evaluate(()=>window.state())).fetches,1);
 assert.equal(await page.locator('[data-thumbnail-container] img').getAttribute('src'),loaded);
 assert.equal(requests,before);
 checks.push('Successful image retains its pixels and incurs no repeated fetch or unbounded HTTP retry.');
 assert.deepEqual(errors,[]);report.passed=true;
}catch(error){report.failure=error.message;throw error;}
finally{await writeFile(path.join(work,'report.json'),JSON.stringify(report,null,2)+'\n');await context.close();await browser.close();await server.close();}
console.log(JSON.stringify({passed:true,checks:checks.length,report:path.join(work,'report.json')}));
