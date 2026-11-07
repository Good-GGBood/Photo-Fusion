// Pure presentation and actual component script in a Node VM. No DOM/native IPC E2E.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {errorMessage,errorPage} from '../src/fusion/cloud/job-history.mjs';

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
