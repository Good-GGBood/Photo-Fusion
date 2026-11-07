import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { calendarDate, dateFromUnixSeconds } from '../src/common/calendarDate.ts';

const config={settings:{dateTimeFormat:1,language:'en-US'},systemLocale:'en-US'};
const context=vm.createContext({Date,Intl,Number,Math,Map,Set,console,navigator:{userAgent:'Windows',language:'en-US'}});
const source=stripTypeScriptTypes(await readFile(new URL('../src/common/utils.ts',import.meta.url),'utf8'),{mode:'strip'});
const utils=new vm.SourceTextModule(source,{context});
await utils.link(name=>{
  const exports=name==='./calendarDate'?{calendarDate,dateFromUnixSeconds}:
    name==='@/common/config'?{config}:name==='@/stores/uiStore'?{useUIStore:()=>({})}:
    name==='@tauri-apps/plugin-dialog'?{open:()=>{}}:name==='@tauri-apps/api/core'?{convertFileSrc:()=>''}:
    name==='./rawDisplay'?{appendRawDisplayParams:()=>'',rawDisplayKey:()=>''}:null;
  if(!exports)throw new Error('Unexpected utility import: '+name);
  return new vm.SyntheticModule(Object.keys(exports),function(){for(const [key,value]of Object.entries(exports))this.setExport(key,value);},{context});
});
await utils.evaluate();
const {formatTimestamp,formatDate,getCalendarDateRange,getDaysElapsed,formatRelativeTime}=utils.namespace;

test('epoch0 and negative Unix seconds remain real instants, missing/invalid dates stay empty',()=>{
  assert.equal(dateFromUnixSeconds(0).getTime(),0);assert.equal(dateFromUnixSeconds(-1).getTime(),-1000);
  for(const value of [null,undefined,NaN,Infinity,1e20])assert.equal(dateFromUnixSeconds(value),null);
  assert.notEqual(formatTimestamp(0,'date_time'),'');assert.notEqual(formatTimestamp(-1,'date_time'),'');
  assert.equal(formatTimestamp(null,'date_time'),'');assert.equal(formatTimestamp(NaN,'date_time'),'');
  assert(getDaysElapsed(0)>20000);assert.notEqual(formatRelativeTime(0,key=>key),'');
});
test('calendar years1..99 do not turn into1901..1999 and leap dates stay correct',()=>{
  for(const year of [1,4,99,100,1969,1970,2024,9999])assert.equal(calendarDate(year,1,1).getFullYear(),year);
  assert.equal(calendarDate(4,2,29).getDate(),29);assert.equal(calendarDate(99,12,32).getFullYear(),100);
  assert.equal(calendarDate(2024,3,0).getDate(),29);
  assert.equal(new Intl.DateTimeFormat('en',{year:'numeric'}).format(calendarDate(99,1,1)),'99');
  assert.equal(formatDate(99,1,1,'year'),'99');
});
test('native calendar range is a half-open real local day/month/year including pre1970 and0',()=>{
  for(const [year,month,day]of [[1969,12,31],[1970,1,1],[99,2,28],[2024,2,29]]){
    const range=getCalendarDateRange(year,month,day);
    assert.equal(range[0],calendarDate(year,month,day).getTime()/1000);
    assert.equal(range[1],calendarDate(year,month,day+1).getTime()/1000);
    assert(range[1]>range[0]);
  }
  assert.equal(getCalendarDateRange(99,-1,-1)[0],calendarDate(99,1,1).getTime()/1000);
  assert.equal(getCalendarDateRange(99,2,-1)[1],calendarDate(99,3,1).getTime()/1000);
  if(Intl.DateTimeFormat().resolvedOptions().timeZone==='America/New_York'){
    assert.equal(getCalendarDateRange(2024,3,10)[1]-getCalendarDateRange(2024,3,10)[0],23*3600);
    assert.equal(getCalendarDateRange(2024,11,3)[1]-getCalendarDateRange(2024,11,3)[0],25*3600);
  }
});
