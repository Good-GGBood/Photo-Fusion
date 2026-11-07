import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source=await readFile(new URL('../src/common/api.js',import.meta.url),'utf8');
async function fixture(invoke){
  const config={settings:{groupRawJpegPairs:true}},libConfig={_libraryId:'first'};
  const context=vm.createContext({console:{error(){},log(){}},Boolean});
  const imports={
    '@/common/availability':{setAlbumAccessibility(){}},
    '@tauri-apps/api/core':{invoke},'@tauri-apps/api/event':{listen(){}},
    '@/common/config':{config,libConfig},
    '@/common/utils':{separator:'\\',localeComp(){},formatTimestamp(){}},
    './rawDisplay':{getRawDisplayOptions(){}},'./toast':{useToast(){return {error(){}};}},
  };
  const module=new vm.SourceTextModule(source,{context});
  await module.link(name=>{
    assert.ok(imports[name],name);
    const values=imports[name];
    return new vm.SyntheticModule(Object.keys(values),function(){for(const [k,v] of Object.entries(values))this.setExport(k,v);},{context});
  });
  await module.evaluate();return {api:module.namespace,config,libConfig};
}
const plain=value=>JSON.parse(JSON.stringify(value));

test('directory copy pins its selected library and RAW policy while the native task runs',async()=>{
  let release,received;
  const f=await fixture((command,args)=>{received={command,args:plain(args)};return new Promise(resolve=>release=resolve);});
  const pending=f.api.copyFolder('C:\\相册\\旅行','D:\\图库',9,'replace');
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  release('D:\\图库\\旅行');
  assert.equal(await pending,'D:\\图库\\旅行');
  assert.deepEqual(received,{command:'copy_folder',args:{folderPath:'C:\\相册\\旅行',newFolderPath:'D:\\图库',newAlbumId:9,conflictPolicy:'replace',libraryId:'first',groupRawJpegPairs:true}});
});

test('date organization carries a fixed library, whole-family policy and caller batch through a pending command',async()=>{
  let release,received;const f=await fixture((command,args)=>{received={command,args:plain(args)};return new Promise(r=>release=r);});
  const pending=f.api.importAndOrganize(2,'C:\\source','D:\\target','day',['C:\\source\\done.JPG'],'first','date-batch',true);
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;release();await pending;
  assert.deepEqual(received,{command:'import_and_organize',args:{albumId:2,sourcePath:'C:\\source',destinationPath:'D:\\target',layout:'day',completedPaths:['C:\\source\\done.JPG'],libraryId:'first',importBatchId:'date-batch',groupRawJpegPairs:true}});
});

test('date cancellation names the original batch and library after UI selection changes',async()=>{
  const calls=[];const f=await fixture(async(command,args)=>calls.push({command,args:plain(args)}));
  f.libConfig._libraryId='second';await f.api.cancelImportAndOrganize('original-batch','first');
  assert.deepEqual(calls,[{command:'cancel_import_and_organize',args:{batchId:'original-batch',libraryId:'first'}}]);
});

test('date start/cancel failures reach their dialog without reporting successful work',async()=>{
  const error=new Error('date scope changed');const f=await fixture(async()=>{throw error;});
  await assert.rejects(f.api.importAndOrganize(1,'source','target','none'),e=>e===error);
  await assert.rejects(f.api.cancelImportAndOrganize('batch'),e=>e===error);
});

test('copy pins its library and RAW policy before a pending native call completes',async()=>{
  let release,received;
  const f=await fixture((command,args)=>{received={command,args:plain(args)};return new Promise(r=>release=r);});
  const pending=f.api.copyFile('C:\\源\\照片.JPG','D:\\图库','rename');
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  release('D:\\图库\\照片 (1).JPG');
  assert.equal(await pending,'D:\\图库\\照片 (1).JPG');
  assert.deepEqual(received,{command:'copy_file',args:{filePath:'C:\\源\\照片.JPG',newFolderPath:'D:\\图库',conflictPolicy:'rename',libraryId:'first',groupRawJpegPairs:true}});
});

test('a multi-file import retains one caller-provided library, pairing policy and receipt batch across settings changes',async()=>{
  const calls=[];const f=await fixture(async(command,args)=>{calls.push({command,args:plain(args)});return {id:10};});
  const library=f.libConfig._libraryId,raw=f.config.settings.groupRawJpegPairs,batch='4d903616-5f49-4bb0-a194-802f4f15b5e6';
  await f.api.importFile('C:\\源\\Live.JPG',2,'D:\\图库',true,library,batch,raw);
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  await f.api.importFile('C:\\源\\Live.MOV',2,'D:\\图库',true,library,batch,raw);
  assert.equal(calls.length,2);
  for(const call of calls){assert.equal(call.command,'import_file');assert.equal(call.args.libraryId,'first');assert.equal(call.args.groupRawJpegPairs,true);assert.equal(call.args.importBatchId,batch);}
});

test('copy honors an explicit earlier library and pairing policy after a UI change',async()=>{
  let received;const f=await fixture(async(_,args)=>{received=plain(args);return 'D:\\copied.jpg';});
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  await f.api.copyFile('C:\\source.jpg','D:\\target','keep_both','first',true);
  assert.equal(received.libraryId,'first');assert.equal(received.groupRawJpegPairs,true);
});

test('failed native imports preserve strict batch errors; tolerant callers and copy return no success',async()=>{
  const error=new Error('source changed');const f=await fixture(async()=>{throw error;});
  await assert.rejects(f.api.importFile('C:\\a.jpg',1,'D:\\target',true),e=>e===error);
  assert.equal(await f.api.importFile('C:\\a.jpg',1,'D:\\target'),null);
  assert.equal(await f.api.copyFile('C:\\a.jpg','D:\\target'),null);
});

test('download, clipboard and byte callers retain their destination library and pairing settings',async()=>{
  const calls=[];const f=await fixture(async(command,args)=>{calls.push({command,args:plain(args)});return {id:11};});
  const library=f.libConfig._libraryId,raw=f.config.settings.groupRawJpegPairs;
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  await f.api.importUrl('http://127.0.0.1/image',2,'D:\\图库',library,raw);
  await f.api.importFileBytes([1,2,3],'中文.JPG',2,'D:\\图库',library,raw);
  await f.api.importClipboard(2,'D:\\图库',library,raw);
  await f.api.importFromDrag(2,'D:\\图库',library,raw);
  assert.deepEqual(calls.map(c=>c.command),['import_url','import_file_bytes','import_clipboard','import_from_drag']);
  for(const call of calls){assert.equal(call.args.libraryId,'first');assert.equal(call.args.groupRawJpegPairs,true);assert.equal(call.args.folderId,2);assert.equal(call.args.folderPath,'D:\\图库');}
});

test('staging multiple DOM resources shares one opaque batch and its pinned library through finalization',async()=>{
  const calls=[];const id='c917848a-475a-469c-ad74-843781ddbbac';
  const f=await fixture(async(command,args)=>{calls.push({command,args:plain(args)});return command==='begin_import_sources'?id:command==='finish_import_sources'?[{id:12}]:undefined;});
  const library=f.libConfig._libraryId,raw=f.config.settings.groupRawJpegPairs;
  const batch=await f.api.beginImportSources(2,'D:\\图库',library,raw);
  f.libConfig._libraryId='second';f.config.settings.groupRawJpegPairs=false;
  await f.api.stageImportSource(batch,[1,2],'实况.JPG',library,0);
  await f.api.stageImportSource(batch,[3,4],'实况.MOV',library);
  assert.deepEqual(plain(await f.api.finishImportSources(batch,library)),[{id:12}]);
  assert.equal(calls[0].args.groupRawJpegPairs,true);
  assert.equal(calls[1].args.modifiedAt,0);
  for(const call of calls.slice(1)){assert.equal(call.args.batchId,id);assert.equal(call.args.libraryId,'first');}
});

test('staging and finalization errors reach the UI rather than reporting successful empty imports',async()=>{
  const error=new Error('staged source changed');const f=await fixture(async()=>{throw error;});
  await assert.rejects(f.api.beginImportSources(2,'D:\\图库'),e=>e===error);
  await assert.rejects(f.api.stageImportSource('batch',[1],'a.jpg'),e=>e===error);
  await assert.rejects(f.api.finishImportSources('batch'),e=>e===error);
});
