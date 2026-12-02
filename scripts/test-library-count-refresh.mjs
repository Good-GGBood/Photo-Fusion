// Production Library.vue handlers with Vue's real scheduler and substituted IPC.
// Native import/count rendering is verified separately in the Windows QA app.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const {reactive,watch,nextTick,effectScope}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vue/index.mjs')));
const {default:ts}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/typescript/lib/typescript.js')));
const source=await readFile(path.join(root,'src-vite/src/components/Library.vue'),'utf8');
const begin=source.indexOf('let libraryCountRequest ='),end=source.indexOf('const libraryItems =',begin);
assert.ok(begin>=0&&end>begin);
const code=ts.transpile(source.slice(begin,end),{target:ts.ScriptTarget.ES2022});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve}};
const counts=n=>({all:n,favorite:1,today:0,rated:0,unrated:n,rating1:0,rating2:0,rating3:0,rating4:0,rating5:0,pick:0,reject:0,unreviewed:n});
async function settle(){await nextTick();await new Promise(setImmediate);await nextTick()}
function fixture({registration}={}){
 const libConfig=reactive({_libraryId:'alpha',activePane:'main',library:{counts:{all:0}}});
 const config=reactive({main:{sidebarIndex:2}}),state={value:50,calls:0,stops:0,listener:null,fetch:null};
 const hooks={},scope=effectScope();
 const factory=new Function('libConfig','config','watch','onMounted','onBeforeUnmount','listen','getLibraryVisibleCounts','SIDEBAR','CULLING',code);
 scope.run(()=>factory(libConfig,config,watch,fn=>hooks.mount=fn,fn=>hooks.unmount=fn,
  async(name,fn)=>{assert.equal(name,'library-total-refreshed');state.listener=fn;if(registration)await registration.promise;return()=>state.stops++},
  async()=>{state.calls++;return state.fetch?state.fetch():counts(state.value)},
  {LIBRARY:1},{PICK:'pick',REJECT:'reject',UNREVIEWED:'unreviewed'}));
 return{libConfig,config,state,mount:()=>hooks.mount(),close(){hooks.unmount();scope.stop()}};
}
const checks=[];
{
 const f=fixture();await f.mount();await settle();assert.equal(f.libConfig.library.counts.all,50);
 f.state.value=58;f.state.listener({payload:{source:'content'}});await settle();
 assert.equal(f.config.main.sidebarIndex,2);assert.equal(f.libConfig.library.counts.all,58);assert.equal(f.libConfig.library.counts.culling.unreviewed,58);
 checks.push('Scan completion refreshes all and culling counts while an album remains selected.');
 const before=f.state.calls;f.state.listener({payload:{libraryId:'other'}});await settle();assert.equal(f.state.calls,before);
 checks.push('Notifications explicitly targeting another library are ignored.');f.close();assert.equal(f.state.stops,1);
}
{
 const f=fixture();await f.mount();await settle();const old=deferred();f.state.fetch=()=>old.promise;
 f.state.listener({payload:{}});await settle();f.state.fetch=async()=>counts(70);f.libConfig._libraryId='beta';await settle();
 assert.equal(f.libConfig.library.counts.all,70);old.resolve(counts(999));await settle();assert.equal(f.libConfig.library.counts.all,70);
 checks.push('A library switch fetches its own counts and rejects an earlier library response.');f.close();
}
{
 const registration=deferred(),f=fixture({registration});const pending=f.mount();f.close();registration.resolve();await pending;await settle();
 assert.equal(f.state.stops,1);assert.equal(f.state.calls,0);assert.equal(f.libConfig.library.counts.all,0);
 checks.push('Unmount during listener registration immediately releases the late listener without issuing a count query.');
}
{
 const pending=deferred(),f=fixture();f.state.fetch=()=>pending.promise;await f.mount();await settle();f.close();pending.resolve(counts(999));await settle();
 assert.equal(f.state.stops,1);assert.equal(f.libConfig.library.counts.all,0);
 checks.push('An in-flight count response cannot update disposed component state.');
}
const work=path.join(root,'work/library-count-refresh');await mkdir(work,{recursive:true});
await writeFile(path.join(work,'report.json'),JSON.stringify({passed:true,checks,scope:'Extracted production Library.vue handlers; real Vue reactivity; substituted event/IPC boundary. Not native E2E.'},null,2)+'\n');
console.log(JSON.stringify({passed:true,checks:checks.length}));
