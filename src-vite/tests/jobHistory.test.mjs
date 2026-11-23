// Pure presentation and actual component script in a Node VM. No DOM/native IPC E2E.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {errorMessage,errorPage,preserveTerminalJobs} from '../src/fusion/cloud/job-history.mjs';
import {latestRequest} from '../src/fusion/cloud/catalog.mjs';

test('error messages show human text without exposing source keys or raw objects',()=>{
  assert.equal(errorMessage({message:'中文失败',source_key:'private-technical-key'}),'中文失败');
  assert.equal(errorMessage({error:'read failed'}),'read failed');
  assert.equal(errorMessage(42),'42');assert.equal(errorMessage(false),'false');
  assert.equal(errorMessage({source_key:'hidden'}),'这条记录没有可读的文字说明。');
});
test('paged errors are capped25 and legacy full arrays retain correct positions',()=>{
  const raw=Array.from({length:60},(_,n)=>`error-${n}`);
  const legacy={result:{errors:raw,error_count:60}};
  assert.deepEqual(errorPage(legacy,25),{rows:raw.slice(25,50),count:60,next:50});
  assert.equal(errorPage(legacy,50).next,null);
  const paged={...legacy,fusion_job:{error_count:90,errors_page:{limit:25,next_offset:50}}};
  assert.deepEqual(errorPage(paged,25),{rows:raw.slice(0,25),count:90,next:50});
  assert.equal(errorPage(null,0).rows.length,0);
});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function component(){
  const text=await readFile(new URL('../src/fusion/cloud/CloudTaskDetails.vue',import.meta.url),'utf8');
  const script=text.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?\n/gm,'');
  const requests=[],hooks={},props={jobId:1,scope:1,service:(action,payload)=>new Promise((resolve,reject)=>requests.push({action,payload,resolve,reject}))};
  const context=vm.createContext({errorMessage,errorPage,defineProps:()=>props,defineEmits:()=>{},ref:value=>({value}),computed:fn=>({get value(){return fn();}}),watch:(_,fn)=>{hooks.watch=fn;fn();},onUnmounted:fn=>{hooks.unmount=fn;}});
  vm.runInContext(script+'\n globalThis.qa={job,offset,loading,error,turn,refresh};',context);
  return {requests,hooks,props,state:context.qa};
}
test('a delayed closed/previous task cannot overwrite the current detail',async()=>{
  const c=await component();assert.equal(c.requests[0].payload.id,1);
  c.props.jobId=2;c.props.scope=2;c.hooks.watch();
  c.requests[1].resolve({id:2,result:{errors:[]}});await tick();
  c.requests[0].resolve({id:1,result:{errors:['late']}});await tick();
  assert.equal(c.state.job.value.id,2);
  const refresh=c.state.refresh();c.hooks.unmount();c.requests[2].resolve({id:3});await refresh;
  assert.equal(c.state.job.value.id,2);
});
test('detail paging sends offsets and refresh clears a later page before loading the first',async()=>{
  const c=await component();c.requests[0].resolve({id:1,result:{errors:['first']}});await tick();
  const turn=c.state.turn(25);assert.equal(c.state.job.value,null);assert.equal(c.requests[1].payload.offset,25);
  c.requests[1].resolve({id:1,result:{errors:['last']}});await turn;
  const refresh=c.state.refresh();assert.equal(c.state.job.value,null);assert.equal(c.requests[2].payload.offset,0);
  c.requests[2].reject(Error('offline'));await refresh;
  assert.equal(c.state.error.value,'offline');assert.equal(c.state.job.value,null);
});
async function fileManagerComponent(){
  const text=await readFile(new URL('../src/fusion/cloud/CloudFileManager.vue',import.meta.url),'utf8');
  const script=text.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?\n/gm,'');
  const requests=[],hooks={},timers=new Map(),storage=new Map();let nextTimer=0,nextOperation=0;
  const props={photoId:'photo-test',api:(action,payload)=>new Promise((resolve,reject)=>requests.push({action,payload,resolve,reject}))};
  const context=vm.createContext({defineProps:()=>props,defineEmits:()=>()=>{},ref:value=>({value}),computed:fn=>({get value(){return fn();}}),onMounted:fn=>{hooks.mount=fn;},onUnmounted:fn=>{hooks.unmount=fn;},
    setTimeout:(callback,delay)=>{const id=++nextTimer;timers.set(id,{callback,delay});return id;},clearTimeout:id=>timers.delete(id),
    localStorage:{setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),getItem:key=>storage.get(key)||null},crypto:{randomUUID:()=> `generated-operation-${++nextOperation}`} });
  vm.runInContext(script+'\n globalThis.qa={job,busy,error,source,name,pending,accept,poll,jobAction,confirm,reset};',context);
  return {requests,hooks,props,timers,storage,state:context.qa};
}

test('a delayed file-job poll cannot overwrite a terminal action response',async()=>{
  const c=await fileManagerComponent();
  c.state.job.value={id:7,state:'moving',finished:false};
  const pending=c.state.poll();
  assert.equal(c.requests[0].action,'file-job');
  c.state.accept({id:7,state:'done',finished:true,result:{position:{name:'renamed.jpg'}}});
  c.requests[0].resolve({id:7,state:'moving',finished:false});
  await pending;
  assert.equal(c.state.job.value.state,'done');
});

test('an explicit retry can leave needs_attention and return to active recovery',async()=>{
  const c=await fileManagerComponent();
  c.state.job.value={id:8,state:'needs_attention',finished:true};
  const retry=c.state.jobAction('file-retry');
  assert.equal(c.requests[0].action,'file-retry');
  c.requests[0].resolve({id:8,state:'recovering',finished:false});
  await retry;
  assert.equal(c.state.job.value.state,'recovering');
});


test('gallery task list snapshots cannot regress terminal tasks and keep new rows',async()=>{
  const previous=[
    {id:1,finished:true,fusion_job:{state:'done'},progress_current:10},
    {id:2,failed:true,fusion_job:{state:'failed'}},
    {id:3,cancelled:true,fusion_job:{state:'cancelled'}},
    {id:4,finished:false,fusion_job:{state:'processing'},progress_current:3},
  ];
  const incoming=[
    {id:1,finished:false,fusion_job:{state:'running'},progress_current:2},
    {id:2,finished:false,fusion_job:{state:'processing'}},
    {id:3,finished:false,fusion_job:{state:'queued'}},
    {id:4,finished:true,fusion_job:{state:'done'},progress_current:8},
    {id:5,finished:false,fusion_job:{state:'queued'}},
  ];
  const text=await readFile(new URL('../src/fusion/cloud/NativeCloudGallery.vue',import.meta.url),'utf8');
  const reducer=text.match(/function showJobs\(value\)\{[^}]*\}/)?.[0];
  assert.ok(reducer,'gallery job list reducer exists');
  const context=vm.createContext({jobs:{value:previous},jobCount:{value:0},jobMore:{value:false},jobWindowAnchor:0,preserveTerminalJobs});
  vm.runInContext(reducer+'\n globalThis.qa={jobs,jobCount,jobMore,showJobs,getAnchor:()=>jobWindowAnchor};',context);
  context.qa.showJobs({results:incoming,count:5,next:'/next',fusion_task_anchor:42});
  const merged=context.qa.jobs.value;
  assert.equal(merged[0],previous[0]);assert.equal(merged[1],previous[1]);assert.equal(merged[2],previous[2]);
  assert.equal(merged[3],incoming[3]);assert.equal(merged[4],incoming[4]);
  assert.equal(context.qa.jobCount.value,5);assert.equal(context.qa.jobMore.value,true);assert.equal(context.qa.getAnchor(),42);
});

test('gallery job polling ignores older overlapping responses and preserves terminal rows',async()=>{
  const requests=latestRequest(),first=requests.begin(),second=requests.begin();
  const previous=[{id:12,finished:false,fusion_job:{state:'processing'}}];
  let rows=previous;
  const newer={results:[{id:12,finished:true,fusion_job:{state:'done'}}]};
  if(requests.current(second))rows=preserveTerminalJobs(rows,newer.results);
  const older={results:[{id:12,finished:false,fusion_job:{state:'processing'}}]};
  if(requests.current(first))rows=preserveTerminalJobs(rows,older.results);
  assert.equal(rows[0].fusion_job.state,'done');
  const source=await readFile(new URL('../src/fusion/cloud/NativeCloudGallery.vue',import.meta.url),'utf8');
  assert.match(source,/jobPollRequests=latestRequest\(\)/);
  assert.match(source,/jobPollRequests\.begin\(\)/);
  assert.match(source,/jobPollRequests\.current\(poll\)/);
});
test('duplicate task actions are ignored while the first request is pending',async()=>{
  const c=await fileManagerComponent();
  c.state.job.value={id:9,state:'needs_attention',finished:true};
  const first=c.state.jobAction('file-retry');
  assert.equal(c.requests.length,1);
  const duplicate=c.state.jobAction('file-retry');
  await duplicate;
  assert.equal(c.requests.length,1);
  c.requests[0].resolve({id:9,state:'recovering',finished:false});
  await first;
  assert.equal(c.state.job.value.state,'recovering');
});

test('a late file-job result is ignored after the component unmounts',async()=>{
  const c=await fileManagerComponent();
  c.state.job.value={id:10,state:'moving',finished:false};
  const pending=c.state.poll();
  c.hooks.unmount();
  c.requests[0].resolve({id:10,state:'done',finished:true});
  await pending;
  assert.equal(c.state.job.value.state,'moving');
});

test('cancellation pauses polling until its response and a subsequent poll observes completion',async()=>{
  const c=await fileManagerComponent();c.state.accept({id:20,state:'moving',finished:false});
  const action=c.state.jobAction('file-cancel');
  const suppressedPoll=c.state.poll();
  assert.deepEqual(c.requests.map(r=>r.action),['file-cancel']);
  await suppressedPoll;
  assert.equal(c.timers.size,0);
  c.requests[0].resolve({id:20,state:'moving',finished:false});await action;
  assert.equal(c.state.busy.value,false);assert.equal(c.timers.size,1);
  const next=c.state.poll();c.requests[1].resolve({id:20,state:'done',finished:true});await next;
  assert.equal(c.state.job.value.state,'done');assert.equal(c.timers.size,0);
});

test('an in-flight poll cannot supersede a cancellation response in either arrival order',async()=>{
  for(const pollFirst of [true,false]){
    const c=await fileManagerComponent();c.state.job.value={id:21,state:'moving',finished:false};
    const poll=c.state.poll(),action=c.state.jobAction('file-cancel');
    if(pollFirst){c.requests[0].resolve({id:21,state:'moving',finished:false});await poll;}
    c.requests[1].resolve({id:21,state:'cancelled',finished:true});await action;
    if(!pollFirst){c.requests[0].resolve({id:21,state:'moving',finished:false});await poll;}
    assert.equal(c.state.job.value.state,'cancelled');assert.equal(c.timers.size,0);
  }
});

test('a late polling failure cannot replace the result or schedule a timer after cancellation',async()=>{
  const c=await fileManagerComponent();c.state.job.value={id:22,state:'moving',finished:false};
  const poll=c.state.poll(),action=c.state.jobAction('file-cancel');
  c.requests[1].resolve({id:22,state:'cancelled',finished:true});await action;
  c.requests[0].reject(Error('old disconnected request'));await poll;
  assert.equal(c.state.error.value,'');assert.equal(c.timers.size,0);
});

test('a failed cancellation resumes polling and a fresh result clears the transient error',async()=>{
  const c=await fileManagerComponent();c.state.accept({id:23,state:'moving',finished:false});
  const action=c.state.jobAction('file-cancel');c.requests[0].reject(Error('temporary connection failure'));await action;
  assert.equal(c.state.busy.value,false);assert.match(c.state.error.value,/temporary connection failure/);
  assert.equal(c.timers.size,1);
  const poll=c.state.poll();c.requests[1].resolve({id:23,state:'done',finished:true});await poll;
  assert.equal(c.state.job.value.state,'done');assert.equal(c.state.error.value,'');assert.equal(c.timers.size,0);
});

test('late active snapshots cannot reopen final file jobs, while explicit recovery remains available',async()=>{
  for(const state of ['done','failed','cancelled','needs_attention']){
    const c=await fileManagerComponent();c.state.accept({id:24,state,finished:true});
    c.state.accept({id:24,state:'moving',finished:false});
    assert.equal(c.state.job.value.state,state);assert.equal(c.timers.size,0);
  }
  const c=await fileManagerComponent();c.state.accept({id:25,state:'needs_attention',finished:true});
  const retry=c.state.jobAction('file-retry');c.requests[0].resolve({id:25,state:'recovering',finished:false});await retry;
  assert.equal(c.state.job.value.state,'recovering');assert.equal(c.timers.size,1);
});

test('closing the file panel during its source request prevents subsequent requests and state writes',async()=>{
  const c=await fileManagerComponent(),loading=c.hooks.mount();c.hooks.unmount();
  c.requests[0].resolve({position:{name:'generated.jpg'}});await tick();
  assert.equal(c.requests.length,1);await loading;assert.equal(c.state.source.value,null);assert.equal(c.timers.size,0);
});

test('a repeated confirmation preserves the original pending operation and receipt',async()=>{
  const c=await fileManagerComponent();c.state.source.value={position:{name:'generated.jpg'}};c.state.name.value='renamed.jpg';
  const first=c.state.confirm(),operation=c.state.pending.value.operation_id;
  await c.state.confirm();
  assert.equal(c.requests.length,1);assert.equal(c.state.pending.value.operation_id,operation);
  assert.equal(c.requests[0].payload.operation_id,operation);
  c.requests[0].resolve({id:26,state:'done',finished:true});await first;
  assert.equal(c.state.pending.value,null);assert.equal(c.storage.size,0);
});

test('terminal task refreshes retain new details and task identifiers prevent reuse across datasets',()=>{
  const previous=[{id:1,job_id:'old-task',finished:true,fusion_job:{state:'done'},result:{error_count:0}}];
  const refreshed={...previous[0],result:{error_count:2,errors:['new detail']}};
  assert.equal(preserveTerminalJobs(previous,[refreshed])[0],refreshed);
  const replacement={id:1,job_id:'different-task',finished:false,fusion_job:{state:'queued'}};
  assert.equal(preserveTerminalJobs(previous,[replacement])[0],replacement);
  assert.deepEqual(preserveTerminalJobs(previous,[]),[]);
});

async function fileJobsComponent(){
  const text=await readFile(new URL('../src/fusion/cloud/CloudFileJobs.vue',import.meta.url),'utf8');
  const script=text.match(/<script setup>([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?\n/gm,'');
  const requests=[],hooks={},props={api:(action,payload)=>new Promise((resolve,reject)=>requests.push({action,payload,resolve,reject}))};
  const context=vm.createContext({defineProps:()=>props,ref:value=>({value}),onMounted:fn=>{hooks.mount=fn;},onUnmounted:fn=>{hooks.unmount=fn;},watch:(_,fn)=>{hooks.watch=()=>fn();},setInterval:()=>1,clearInterval(){}});
  vm.runInContext(script+'\n globalThis.qa={jobs,busy,error,load,action};',context);
  return {requests,hooks,state:context.qa};
}

test('closing the file task list during an action prevents its follow-up refresh',async()=>{
  const c=await fileJobsComponent(),action=c.state.action({id:30},'file-cancel');c.hooks.unmount();
  c.requests[0].resolve({id:30,state:'cancelled',finished:true});await tick();
  assert.equal(c.requests.length,1);await action;
});

test('a disposed file task list does not start a refresh',async()=>{
  const c=await fileJobsComponent();c.hooks.unmount();const loading=c.state.load();assert.equal(c.requests.length,0);await loading;
});

test('a late file-task list response cannot repopulate a new account scope',async()=>{
  const c=await fileJobsComponent();
  const oldLoad=c.state.load();
  assert.equal(c.requests.length,1);
  c.hooks.watch();
  assert.equal(c.requests.length,2);
  c.requests[0].resolve({results:[{id:31,state:'done'}]});
  await oldLoad;
  // Normalize the vm-created array/object boundary before asserting state.
  assert.equal(c.state.jobs.value.length, 0);
  c.requests[1].resolve({results:[{id:32,state:'queued'}]});
  await tick();
  assert.equal(c.state.jobs.value.length, 1);
  assert.equal(c.state.jobs.value[0].id, 32);
  assert.equal(c.state.jobs.value[0].state, 'queued');
});
