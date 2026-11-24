// Actual gallery/viewer/file-manager + current Rust routes + frozen HTTP.
// Tauri IPC/scheme are adapted in the browser; no native-window/device claim.
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {browserRuntime} from './browser-test-runtime.cjs';
const root=path.resolve(import.meta.dirname,'..');
const qa=JSON.parse(await readFile(process.env.PHOTO_FUSION_SERVICE_QA,'utf8'));
assert.equal(new URL(qa.url).hostname,'127.0.0.1');
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium,launchOptions}=browserRuntime();
const actions=[],ranges=[],errors=[],checks=[];
let lostReply=false;
async function api(action,payload={}){
  actions.push({action,payload});
  const [method,url,body]=JSON.parse(execFileSync(qa.contract,{input:JSON.stringify({action,payload,user:qa.userId}),encoding:'utf8'}));
  const response=await fetch(qa.url+'/api/'+url,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});
  const value=await response.json();if(!response.ok)throw Error(value.detail||`HTTP ${response.status}`);
  if(action==='file-apply'&&!lostReply){lostReply=true;throw Error('Generated lost reply after production service accepted the operation');}
  return value;
}
const html=`<html><div id="app"></div><script type="module">
import {createApp,h} from 'vue';import {createPinia} from 'pinia';import {createI18n} from 'vue-i18n';
import Gallery from '/src/fusion/cloud/NativeCloudGallery.vue';import '/src/assets/app.css';import '/src/fusion/workspace.css';
createApp({setup:()=>()=>h(Gallery,{initialRoute:'photos'})}).use(createPinia()).use(createI18n({legacy:false,locale:'en',messages:{en:{}}})).mount('#app');
</script></html>`;
const vite=await createServer({root:path.join(root,'src-vite'),configFile:path.join(root,'src-vite/vite.config.js'),mode:'test',
  plugins:[{name:'actual-service-qa',configureServer(s){
    s.middlewares.use('/phase7-service-ui',async(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/phase7-service-ui',html));});
    s.middlewares.use('/_qa_media',async(req,res)=>{
      try{
        const [,user,...rest]=new URL(req.url,'http://127.0.0.1').pathname.split('/');assert.equal(Number(user),qa.userId);
        const range=req.headers.range;
        const response=await fetch(qa.url+'/media/'+rest.join('/'),{headers:{'X-Photo-Fusion-Desktop':qa.nonce,...range?{Range:range}:{}}});
        ranges.push({range,status:response.status,path:rest.join('/')});
        res.statusCode=response.status;
        for(const header of ['content-type','content-length','content-range','accept-ranges','cache-control'])if(response.headers.has(header))res.setHeader(header,response.headers.get(header));
        res.end(Buffer.from(await response.arrayBuffer()));
      }catch(error){res.statusCode=500;res.end(String(error));}
    });
  }}],server:{host:'127.0.0.1',port:0}});
await vite.listen();
const browser=await chromium.launch(launchOptions),context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
page.setDefaultTimeout(30000);page.on('pageerror',e=>errors.push(e.message));
await page.exposeFunction('__qaInvoke',async(command,args)=>{assert.equal(command,'cloud_catalog');return api(args.action,args.payload);});
await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__qaInvoke(c,a),convertFileSrc:file=>location.origin+'/_qa_media/'+file,transformCallback:()=>1};window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};});
const pass=s=>{checks.push(s);console.log('PASS '+s);};
const tile=hash=>page.locator(`button.cloud-photo:has(img[src*="${hash}"])`);
try{
  await page.goto('http://127.0.0.1:'+vite.httpServer.address().port+'/phase7-service-ui');
  await tile(qa.video).waitFor();pass('Actual NativeCloudGallery loads real generated service catalog via current Rust route builder.');
  await tile(qa.video).click();await page.locator('.viewer-canvas>video').waitFor();
  await page.locator('.viewer-canvas>video').evaluate(async v=>{v.muted=true;await v.play();});
  await page.waitForFunction(()=>{const v=document.querySelector('.viewer-canvas>video');return v?.readyState>=2&&v.videoWidth===160&&v.videoHeight===120;});
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>video')?.currentTime>.15);
  await page.locator('.viewer-canvas>video').evaluate(v=>{v.pause();v.currentTime=2.5;});
  await page.waitForFunction(()=>Math.abs(document.querySelector('.viewer-canvas>video').currentTime-2.5)<.15);
  assert.ok(ranges.some(r=>r.status===206&&r.range));pass('Actual viewer decodes generated H.264, advances playback and seeks through production HTTP 206.');
  await page.getByRole('button',{name:'关闭照片查看器',exact:true}).click();
  await tile(qa.motion).click();await page.getByRole('button',{name:'播放实况',exact:true}).click();
  await page.locator('.viewer-canvas>video').evaluate(async v=>{v.muted=true;await v.play();});
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>video')?.readyState>=2);
  await page.waitForFunction(()=>document.querySelector('.viewer-canvas>video')?.currentTime>.15);
  await page.getByRole('button',{name:'返回静态照片',exact:true}).click();assert.equal(await page.locator('.viewer-canvas>video').count(),0);
  pass('Generated motion-photo bytes decode in the actual viewer and return to the still image.');
  await page.getByRole('button',{name:'关闭照片查看器',exact:true}).click();
  await tile(qa.rename).click();const manager=page.getByRole('region',{name:'原片文件整理'});
  await manager.getByLabel('新文件名',{exact:true}).fill('phase7-reviewed-rename.jpg');
  await manager.getByRole('button',{name:'预览文件操作',exact:true}).click();
  await manager.getByRole('button',{name:'确认重命名',exact:true}).waitFor();
  const countBefore=actions.filter(a=>a.action==='file-apply').length;assert.equal(countBefore,0);
  await manager.getByRole('button',{name:'确认重命名',exact:true}).click();
  await manager.getByRole('button',{name:'继续查询任务',exact:true}).click();
  await manager.getByRole('status').filter({hasText:'已完成'}).waitFor();
  const submissions=actions.filter(a=>a.action==='file-apply');assert.equal(submissions.length,2);
  assert.equal(submissions[0].payload.operation_id,submissions[1].payload.operation_id);
  const current=await api('file-source',{photo_id:qa.renamePhotoId});assert.equal(current.position.name,'phase7-reviewed-rename.jpg');
  pass('Actual file manager previews without mutation, retries a lost reply with the same UUID and observes one persisted rename.');
  await page.reload();await tile(qa.rename).waitFor();await tile(qa.rename).click();
  await manager.getByText('当前：phase7-reviewed-rename.jpg',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('photo-fusion-file-request-v1:')).length),0);
  pass('Reloaded real gallery/file manager reads the completed receipt and clears the pending request.');
  assert.deepEqual(errors,[]);
  await writeFile(path.join(qa.work,'browser-report.json'),JSON.stringify({passed:true,checks,ranges,actions:actions.map(a=>({action:a.action,operationId:a.payload?.operation_id})),errors,
    scope:'Actual gallery/viewer/file-manager, current Rust route builder, frozen production HTTP and SQLite/file journal; generated H.264/motion media; adapted Tauri IPC/scheme, not native window/device/hardware codec acceptance.'},null,2));
}catch(error){
  const media=await page.locator('.viewer-canvas>video').evaluateAll(items=>items.map(v=>({src:v.currentSrc,readyState:v.readyState,width:v.videoWidth,height:v.videoHeight,currentTime:v.currentTime,error:v.error&&{code:v.error.code,message:v.error.message},support:v.canPlayType('video/mp4; codecs="avc1.42E01E"')}))).catch(()=>[]);
  await writeFile(path.join(qa.work,'browser-failure.json'),JSON.stringify({error:String(error),checks,ranges,errors,media},null,2));throw error;
}finally{await context.close();await browser.close();await vite.close();}
