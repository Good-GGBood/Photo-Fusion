import assert from 'node:assert/strict';
import {browserRuntime} from './browser-test-runtime.cjs';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium,launchOptions}=browserRuntime();
const work=path.join(root,'work/cloud-viewer-retry');await mkdir(work,{recursive:true});
const html=`<!doctype html><html><body><div id="app"></div><script type="module">
import {createApp,h,ref} from 'vue';import {createPinia} from 'pinia';import {createI18n} from 'vue-i18n';
import Viewer from '/src/fusion/cloud/CloudPhotoViewer.vue';import Gallery from '/src/fusion/cloud/NativeCloudGallery.vue';
const gallery=new URL(location.href).searchParams.get('mode')==='gallery';
const photo=ref({id:'review-photo',image_hash:'review-photo'}),userId=ref(1);
const api=(action,payload={})=>window.__invoke('cloud_catalog',{action,payload});
createApp({setup:()=>()=>gallery?h(Gallery,{initialRoute:'jobs'}):h('main',[h('button',{id:'next-photo',onClick:()=>photo.value={id:'review-next',image_hash:'review-next'}},'Next fixture'),h('button',{id:'next-account',onClick:()=>userId.value=2},'Next account'),h(Viewer,{photo:photo.value,photos:[photo.value],userId:userId.value,contextScope:'review-scope-'+userId.value,api})])})
.use(createPinia()).use(createI18n({legacy:false,locale:'en',messages:{en:{}}})).mount('#app');
</script></body></html>`;
const server=await createServer({root:path.join(root,'src-vite'),configFile:path.join(root,'src-vite/vite.config.js'),mode:'test',plugins:[{
  name:'maintainer-product-behavior',configureServer(s){s.middlewares.use('/maintainer-product-review',async(req,res)=>{
    res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/maintainer-product-review',html));
  });}
}],server:{host:'127.0.0.1',port:0,strictPort:false}});
await server.listen();
const browser=await chromium.launch(launchOptions);
const context=await browser.newContext();const page=await context.newPage();page.setDefaultTimeout(8000);
const checks=[],findings=[],errors=[];let mode='still',account=1,cancelCount=0,cancelled=false,releaseCancel,delayPreferences=false,releasePreferences;
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/fixture-media/**',route=>route.fulfill({status:200,contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII=','base64')}));
await page.exposeFunction('__invoke',async(command,args={})=>{
  const action=args.action;
  if(command==='plugin:event|listen')return 1;
  if(command==='plugin:event|unlisten')return null;
  if(command==='get_image_search_model_status')return {activeModel:0,multilingualAvailable:false,download:{state:'idle'}};
  if(command==='cloud_catalog'){
    if(action==='photo')return {id:args.payload?.hash||'review-photo',video:mode==='video',embedded_media:mode==='live'?[{type:'video',id:'review-motion'}]:[],captions_json:{},image_path:['fixture.jpg']};
    if(action==='photo-tags'||action==='albums'||action==='dates'||action==='file-jobs')return {results:[]};
    if(action==='file-source')return {position:{name:'fixture.jpg',path:'fixture.jpg'}};
    if(action==='file-folders')return {results:[]};
    if(action==='preferences'){
      const snapshot=account;
      if(delayPreferences){delayPreferences=false;await new Promise(resolve=>{releasePreferences=resolve;});}
      return {id:snapshot,username:'review-account-'+snapshot,scan_directory:'generated-fixtures',photo_count:0};
    }
    if(action==='analysis-status')return {loaded:true,indexed:0,total:0,model:{activeModel:0}};
  }
  if(command==='cloud_request'){
    if(action==='jobs')return {results:[{id:1,job_type_str:'review-account-'+account+'-analysis',finished:cancelled,cancelled,fusion_job:{phase:cancelled?'cancelled':'waiting',detail:'review generated task'}}]};
    if(action==='cancel-job'){cancelCount++;await new Promise(resolve=>{releaseCancel=resolve;});cancelled=true;return {status:true};}
    if(action==='job')return {id:1,job_id:'review-task',fusion_job:{phase:'waiting'},result:{errors:[]}};
  }
  throw Error('Unexpected generated fixture call: '+command+' '+action);
});
await page.addInitScript(()=>{
  window.__TAURI_INTERNALS__={invoke:(command,args)=>window.__invoke(command,args),transformCallback:()=>1,convertFileSrc:file=>location.origin+'/fixture-media/'+file};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
});
const url=new URL('http://127.0.0.1:'+server.httpServer.address().port+'/maintainer-product-review');
async function open(value){mode=value;url.searchParams.set('mode',value);await page.goto(url.href);}
try{
  await open('still');await page.getByRole('button',{name:'保存说明',exact:true}).waitFor();
  const img=page.locator('.viewer-canvas>img');await img.evaluate(e=>{e.dataset.reviewIdentity='original';e.dispatchEvent(new Event('error'));});
  const stillBefore=await img.getAttribute('src');await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>img')?.getAttribute('src')?.endsWith('r=1'));
  assert.notEqual(await img.getAttribute('src'),stillBefore);assert.equal(await img.getAttribute('data-review-identity'),null);checks.push('Still image retry remounts the actual SFC image with a new revision.');
  await open('video');await page.getByRole('button',{name:'保存说明',exact:true}).waitFor();
  await page.locator('.viewer-canvas>video').evaluate(e=>e.dispatchEvent(new Event('error')));
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>video')?.getAttribute('src')?.endsWith('r=1'));
  checks.push('Ordinary video retry remounts the actual SFC video with a new revision.');
  await open('live');await page.getByRole('button',{name:'播放实况',exact:true}).click();
  await page.locator('textarea').fill('Unsaved fixture caption');
  await page.locator('.viewer-canvas>video').evaluate(e=>e.dispatchEvent(new Event('error')));
  const liveBefore=await page.locator('.viewer-canvas>video').getAttribute('src');
  await page.getByRole('button',{name:'重试',exact:true}).click();await page.getByRole('button',{name:'保存说明',exact:true}).waitFor();
  const liveAfter={videoCount:await page.locator('.viewer-canvas>video').count(),stillCount:await page.locator('.viewer-canvas>img').count(),playButtonCount:await page.getByRole('button',{name:'播放实况',exact:true}).count()};
  assert.equal(liveAfter.videoCount,1,'Retry must keep live-photo motion active');
  assert.equal(liveAfter.stillCount,0);assert.equal(liveAfter.playButtonCount,0);
  assert.notEqual(await page.locator('.viewer-canvas>video').getAttribute('src'),liveBefore);
  assert.match(await page.locator('.viewer-canvas>video').getAttribute('src'),/embedded_media\/review-motion\?r=1$/);
  assert.equal(await page.locator('textarea').inputValue(),'Unsaved fixture caption');
  checks.push('Live-motion retry keeps the video active, remounts its resource, and preserves the unsaved caption.');
  await page.locator('#next-photo').dispatchEvent('click');
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>img')?.getAttribute('src')?.includes('review-next'));
  assert.equal(await page.locator('.viewer-canvas>video').count(),0);
  await page.getByRole('button',{name:'播放实况',exact:true}).waitFor();
  await page.getByRole('button',{name:'播放实况',exact:true}).click();
  await page.locator('.viewer-canvas>video').waitFor();
  await page.locator('#next-account').dispatchEvent('click');
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>img')?.getAttribute('src')?.includes('/fixture-media/2/'));
  assert.equal(await page.locator('.viewer-canvas>video').count(),0);
  assert.equal(await page.locator('textarea').inputValue(),'');
  checks.push('Photo/account changes reset motion playback and the prior caption instead of restoring the previous media.');
  await open('gallery');await page.getByText('review-account-1-analysis',{exact:true}).waitFor();
  await page.getByRole('button',{name:'取消任务',exact:true}).click();await page.getByRole('button',{name:'正在取消…',exact:true}).waitFor();
  await page.getByRole('button',{name:'正在取消…',exact:true}).dispatchEvent('click');assert.equal(cancelCount,1);releaseCancel();
  await page.getByText('已取消',{exact:true}).waitFor();assert.equal(cancelCount,1);checks.push('Actual NativeCloudGallery cancellation rejects a duplicate event while the first request is pending.');
  await page.getByRole('button',{name:/任务详情/}).click();await page.getByRole('dialog',{name:'任务详情'}).waitFor();
  account=2;await page.locator('.native-header').getByRole('button',{name:'刷新',exact:true}).click();
  await page.getByText('review-account-2-analysis',{exact:true}).waitFor();assert.equal(await page.getByText('review-account-1-analysis',{exact:true}).count(),0);assert.equal(await page.getByRole('dialog',{name:'任务详情'}).count(),0);
  checks.push('Actual gallery refresh changes account context, clears the previous task row and closes old task details.');
  account=1;delayPreferences=true;await open('gallery');
  while(!releasePreferences)await new Promise(resolve=>setTimeout(resolve,10));
  account=2;await page.getByRole('navigation',{name:'智能图库导航'}).getByRole('button',{name:'任务',exact:true}).click();
  await page.getByText('review-account-2-analysis',{exact:true}).waitFor();
  releasePreferences();releasePreferences=null;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.getByText('review-account-1-analysis',{exact:true}).count(),0);
  assert.equal(await page.getByRole('heading',{name:'正在准备电脑主图库',exact:true}).count(),0);
  assert.match(await page.locator('.native-header small').innerText(),/review-account-2/);
  checks.push('Navigation during delayed initial preferences loads the current profile and rejects the late previous profile instead of leaving the gallery uninitialized.');
  assert.deepEqual(errors,[]);
  const result={scope:'Actual Vue SFCs and headless sandboxed Chrome with generated metadata, mocked Tauri IPC, and dispatched media error events; no native Tauri/codec/device claim.',checks,findings,pageErrors:errors};
  await writeFile(path.join(work,'report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}finally{if(releaseCancel)releaseCancel();if(releasePreferences)releasePreferences();await context.close();await browser.close();await server.close();}
