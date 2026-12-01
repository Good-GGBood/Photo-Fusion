// Production position adapters and Content watchers with Vue's real scheduler.
// Generated lists and substituted IPC; this is not native Windows E2E.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const {ref,watch,nextTick}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vue/index.mjs')));
const {default:ts}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/typescript/lib/typescript.js')));
const source=await readFile(path.join(root,'src-vite/src/components/Content.vue'),'utf8');
const api=await readFile(path.join(root,'src-vite/src/common/api.js'),'utf8');
function between(text,start,end){const a=text.indexOf(start),b=text.indexOf(end,a);assert.ok(a>=0&&b>a);return text.slice(a,b)}
const adapters=between(api,'export async function getQueryFilePosition(', '// collection')+'\n'+
 between(api,'export async function getSmartQueryFilePosition(', '// albums');
const restore=between(source,'async function restoreFocusedFileAfterListRefresh()', 'async function waitForGroupedGridLayout()');
const observer=between(source,'watch([fileList, contentReady]', 'function clearLoadedSelectionFlags()');
const code=ts.transpile(adapters.replaceAll('export async','async')+'\n'+restore+'\n'+observer,{target:ts.ScriptTarget.ES2022});
function fixture({smart=false}={}){
 const files=ref([{id:1},{id:2},{id:3}]),index=ref(2),ready=ref(true),count=ref(3),grouped=ref(false);
 const state={position:null,fail:false,pending:3,request:1,selectionRestore:false};
 const factory=new Function('ref','watch','nextTick','invoke','state','fileList','selectedItemIndex','contentReady','totalFileCount','groupedModeActive',`
 let pendingFocusedFileId=state.pending,isRestoringFocusedFile=false,currentContentRequestId=1,pendingSelectionRestore=null;
 const gridViewRef=ref(null),resolveGroupedFileIndex=async()=>state.position,scrollToGroupedFile=async()=>{};
 const getCurrentQueryFilePosition=id=>${smart?'getSmartQueryFilePosition':'getQueryFilePosition'}({},id);
 const restoreSelectionAfterFileListRefresh=()=>{state.selectionRestore=true};
 ${code}
 return {refresh(list,{focus=3,selection=false}={}){pendingFocusedFileId=focus;pendingSelectionRestore=selection?{}:null;contentReady.value=false;fileList.value=[];totalFileCount.value=list.length;fileList.value=list;contentReady.value=true},
 pending:()=>pendingFocusedFileId,advanceRequest(){currentContentRequestId++},lookup:getCurrentQueryFilePosition};`);
 const instance=factory(ref,watch,nextTick,async()=>{if(state.fail)throw Error('generated IPC failure');return await state.position},state,files,index,ready,count,grouped);
 return {...instance,state,files,index,ready,count,grouped};
}
const checks=[];
async function settle(){await nextTick();await new Promise(setImmediate);await nextTick()}
for(const smart of [false,true]){
 const f=fixture({smart});f.refresh([{id:1}]);await settle();
 assert.equal(f.index.value,0);assert.equal(f.pending(),null);assert.equal(f.files.value[f.index.value].id,1);
 checks.push(`${smart?'Smart':'Regular'} query: missing selected photo falls back to the first favorite, with a valid open target.`);
 f.state.position=0;assert.equal(await f.lookup(1),0);
 f.state.position=2;assert.equal(await f.lookup(3),2);
 f.state.fail=true;assert.equal(await f.lookup(3),null);
 checks.push(`${smart?'Smart':'Regular'} query: position zero is valid; IPC failure remains distinct from a missing photo.`);
}
{
 const f=fixture();f.state.position=1;f.refresh([{id:4},{id:3},{id:1}]);await settle();
 assert.equal(f.index.value,1);assert.equal(f.files.value[f.index.value].id,3);
 checks.push('Reordering retains the same focused photo at its new position.');
}
{
 const f=fixture();f.state.fail=true;f.refresh([{id:1}]);await settle();
 assert.equal(f.index.value,0);assert.equal(f.pending(),3);
 f.state.fail=false;f.state.position=0;f.refresh([{id:3}]);await settle();
 assert.equal(f.index.value,0);assert.equal(f.pending(),null);
 checks.push('A failed lookup cannot leave a shorter list out of bounds; focus can recover on the next refresh.');
}
{
 const f=fixture();f.refresh([]);await settle();assert.equal(f.index.value,-1);
 f.index.value=2;f.refresh(Array.from({length:5},(_,i)=>({id:`ph-${i}`,isPlaceholder:true})),{focus:null});await settle();
 assert.equal(f.index.value,2);
 checks.push('Empty results have no active item; a valid restored index survives a virtual placeholder list.');
}
{
 const f=fixture();f.refresh([{id:1}],{selection:true});await settle();
 assert.equal(f.state.selectionRestore,true);assert.equal(f.pending(),3);assert.equal(f.index.value,0);
 checks.push('Multi-selection restoration retains priority over asynchronous single-file focus.');
}
{
 const f=fixture();let release,retry;f.state.position=new Promise(resolve=>{release=resolve});
 f.refresh([{id:1},{id:2},{id:3}]);await nextTick();f.advanceRequest();
 f.state.position=new Promise(resolve=>{retry=resolve});release(1);await settle();
 assert.equal(f.index.value,2);assert.equal(f.pending(),3);
 retry(0);await settle();assert.equal(f.index.value,0);assert.equal(f.pending(),null);
 checks.push('A stale asynchronous result cannot move the active item; the current request can restore focus afterwards.');
}
const work=path.join(root,'work/content-focus');await mkdir(work,{recursive:true});
await writeFile(path.join(work,'report.json'),JSON.stringify({passed:true,scope:'Production adapters and extracted Content handlers, Vue scheduler, generated lists and substituted IPC. Not native E2E.',checks},null,2)+'\n');
console.log(JSON.stringify({passed:true,checks:checks.length}));
