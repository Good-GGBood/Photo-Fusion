// Actual Vue + shipped native route builder + isolated frozen HTTP/ONNX data.
// Chromium Tauri IPC/media mapping is replaced; this is not native GUI E2E.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work/integration-phase30');
const qa=JSON.parse(await readFile(path.join(work,'qa-private.json'),'utf8'));assert.match(qa.url,/^http:\/\/127\.0\.0\.1:\d+$/);assert.ok(!qa.url.endsWith(':8000'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const html=`<html data-theme="light"><style>html,body,#app{margin:0;height:100%}</style><div id="app"></div><script type="module">import {createApp,h} from 'vue';import Gallery from '/src/fusion/cloud/NativeCloudGallery.vue';import '/src/assets/app.css';createApp({setup:()=>()=>h(Gallery,{initialRoute:'scenes'})}).mount('#app');</script></html>`;
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'scene-qa',configureServer(s){s.middlewares.use('/scene-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/scene-qa',html));});}}],server:{port:3678,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});const context=await browser.newContext({viewport:{width:1320,height:950}}),page=await context.newPage();
const contract='C:/PhotoFusion/work/catalog-contract-target/debug/catalog-contract.exe';
const errors=[],checks=[],calls=[];let delayScene=false,releaseScene;
async function request(method,url,body){const r=await fetch(qa.url+'/api/'+url,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});const value=await r.json();if(!r.ok)throw Error(value.detail||'HTTP'+r.status);return value;}
await page.exposeFunction('__sceneInvoke',async(command,args={})=>{
 assert.equal(command,'cloud_catalog');calls.push(args.action);const [method,url,body]=JSON.parse(execFileSync(contract,{input:JSON.stringify({action:args.action,payload:args.payload,user:qa.userId}),encoding:'utf8'}));
 const result=await request(method,url,body);if(args.action==='scene'&&delayScene)await new Promise(resolve=>{releaseScene=resolve;});return result;
});
await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__sceneInvoke(c,a),convertFileSrc:(file,protocol)=>`http://${protocol}.localhost/${file}`};});
await page.route('http://cloudmedia.localhost/**',async route=>{const [,user,kind,hash]=new URL(route.request().url()).pathname.split('/');assert.equal(Number(user),qa.userId);const r=await fetch(`${qa.url}/media/${kind}/${hash}`,{headers:{'X-Photo-Fusion-Desktop':qa.nonce}});await route.fulfill({status:r.status,body:Buffer.from(await r.arrayBuffer()),headers:{'Content-Type':r.headers.get('content-type')||'image/jpeg','Access-Control-Allow-Origin':'*'}});});
page.on('pageerror',e=>errors.push(e.message));const passed=s=>{checks.push(s);console.log('PASS '+s);};
try{
 await page.goto('http://127.0.0.1:3678/scene-qa');await page.getByRole('region',{name:'共享场景分类说明'}).waitFor({timeout:60000});await page.locator('.cloud-card').first().waitFor();assert.equal(await page.locator('.cloud-card').count(),8);
 assert.equal(await page.getByRole('textbox',{name:/密码/}).count(),0);assert.ok((await page.locator('.cloud-card').allTextContents()).some(x=>x.includes('宠物')&&x.includes('1 项')));
 passed('Actual themed Vue scene cards read eight real native-model categories without another login');
 await page.locator('.cloud-card').filter({hasText:'宠物'}).locator('strong').click();await page.locator('.cloud-photo').first().waitFor();assert.equal(await page.locator('.cloud-photo').count(),1);assert.equal(await page.getByRole('button',{name:'重命名',exact:true}).count(),0);
 await page.locator('.cloud-photo').first().click();await page.locator('.cloud-lightbox').waitFor();await page.getByRole('button',{name:'关闭照片查看器',exact:true}).click();await page.getByRole('button',{name:'← 返回场景',exact:true}).click();await page.locator('.cloud-card').first().waitFor();
 passed('Scene detail shows the real cat photo, opens the shared viewer and returns to scenes; automatic names have no rename control');
 const light=await page.locator('.native-cloud').evaluate(e=>getComputedStyle(e).color);await page.screenshot({path:path.join(work,'scenes-light.png')});await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 const dark=await page.locator('.native-cloud').evaluate(e=>getComputedStyle(e).color);assert.notEqual(light,dark);await page.screenshot({path:path.join(work,'scenes-dark.png')});
 passed('Scene cards/details use the existing light and dark theme tokens');
 await page.getByRole('button',{name:'更新场景分类',exact:true}).click();await page.getByText('场景任务已提交，可在任务页查看进度；索引更新后也会自动重新分类。',{exact:true}).waitFor();
 await page.getByText('one：分类已更新',{exact:true}).waitFor({timeout:25000});assert.ok(calls.includes('scene-refresh'));
 passed('Update button submits a real durable scene task and the scene status automatically returns to completed');
 delayScene=true;await page.locator('.cloud-card').filter({hasText:'宠物'}).locator('strong').click();await page.waitForFunction(()=>document.querySelector('.collection-header'));
 const until=Date.now()+15000;while(!releaseScene){assert.ok(Date.now()<until);await new Promise(r=>setTimeout(r,25));}
 await page.getByRole('button',{name:'标签',exact:true}).click();releaseScene();delayScene=false;await page.getByText('暂无图库标签。',{exact:true}).waitFor();assert.equal(await page.locator('.cloud-photo').count(),0);
 passed('A delayed real scene detail cannot replace another page after navigation');
 assert.deepEqual(errors,[]);await writeFile(path.join(work,'scene-ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue controls and themes, actual shipped Rust route builder, real isolated HTTP and native-model scene data; Tauri IPC/media mapping simulated in Chromium. Not native Windows GUI E2E or physical phone.'},null,2));
}catch(error){await page.screenshot({path:path.join(work,'scene-ui-failure.png')});await writeFile(path.join(work,'scene-ui-failure.html'),await page.content());await writeFile(path.join(work,'scene-ui-failure.json'),JSON.stringify({message:String(error),errors,calls,body:await page.locator('body').innerText()},null,2));throw error;}
finally{if(releaseScene)releaseScene();await context.close();await browser.close();await server.close();}
