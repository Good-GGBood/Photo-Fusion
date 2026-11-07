import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const qa=JSON.parse(await readFile(path.join(root,'work/integration-phase4/qa.json'),'utf8'));
assert.ok(qa.url.startsWith('http://127.0.0.1:')&&!qa.url.endsWith(':8000'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'ai-qa',configureServer(s){s.middlewares.use('/ai-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/ai-qa',`<html data-theme="light"><style>html,body,#app{margin:0;height:100%}</style><div id="app" class="fusion"></div><script type="module">import {createApp,h} from 'vue';import Gallery from '/src/fusion/cloud/NativeCloudGallery.vue';import '/src/assets/app.css';import '/src/fusion/workspace.css';createApp({setup:()=>()=>h(Gallery,{initialRoute:'jobs'})}).mount('#app');</script></html>`));});}}],server:{port:3598,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1320,height:940}}),page=await context.newPage();
const errors=[],checks=[];
const contract='C:/PhotoFusion/work/catalog-contract-target/debug/catalog-contract.exe';
async function request(method,endpoint,body){const res=await fetch(qa.url+'/api/'+endpoint,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});const result=await res.json();if(!res.ok)throw Error(result.detail||'HTTP '+res.status);return result;}
await page.exposeFunction('__qaInvoke',async(command,args={})=>{
 if(command==='cloud_request'){
  if(args.action==='jobs')return request('GET','jobs/?page=1&page_size=30&mine=true');
  if(args.action==='scan')return request('POST','scanphotos/');
  if(args.action==='cancel-job')return request('POST',`jobs/${args.payload.id}/cancel/`);
 }
 assert.equal(command,'cloud_catalog');const [method,url,body]=JSON.parse(execFileSync(contract,{input:JSON.stringify({action:args.action,payload:args.payload,user:qa.userId}),encoding:'utf8'}));return request(method,url,body);
});
await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__qaInvoke(c,a),convertFileSrc:(file,protocol)=>`http://${protocol}.localhost/${file}`};});
await page.route('http://cloudmedia.localhost/**',async route=>{const [,uid,kind,hash]=new URL(route.request().url()).pathname.split('/');assert.equal(Number(uid),qa.userId);const res=await fetch(`${qa.url}/media/${kind}/${hash}`,{headers:{'X-Photo-Fusion-Desktop':qa.nonce}});await route.fulfill({status:res.status,body:Buffer.from(await res.arrayBuffer()),headers:{'Content-Type':res.headers.get('content-type')||'image/jpeg','Access-Control-Allow-Origin':'*'}});});
page.on('pageerror',e=>errors.push(e.message));
const passed=s=>{checks.push(s);console.log('PASS '+s);};
try{
 await page.goto('http://127.0.0.1:3598/ai-qa');await page.getByRole('heading',{name:'共享 AI 分析任务',exact:true}).waitFor({timeout:60000});
 await page.getByText(/已建立索引 5 \/ 5 项/).waitFor();assert.equal(await page.getByRole('textbox',{name:/密码/}).count(),0);
 passed('Native Vue task page shows real shared model/index status without another login');
 await page.getByRole('button',{name:'生成共享 AI 索引',exact:true}).click();await page.getByText('已提交共享 AI 索引任务。',{exact:true}).waitFor({timeout:60000});
 await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByText(/已建立索引 5 \/ 5 项/).waitFor();passed('Actual Vue scan button runs the shared durable queue through the real service');
 await page.evaluate(async()=>{document.documentElement.setAttribute('data-theme','dark');await Promise.allSettled(document.getAnimations().filter(a=>a instanceof CSSTransition).map(a=>a.finished));});await page.waitForTimeout(350);await page.screenshot({path:path.join(root,'work/integration-phase4/jobs-dark.png')});
 await page.getByRole('navigation',{name:'智能图库导航'}).getByRole('button',{name:'智能搜索',exact:true}).click();
 await page.getByLabel('智能搜索内容',{exact:true}).fill('a red photograph');await page.getByRole('button',{name:'搜索',exact:true}).click();await page.getByRole('button',{name:'查看照片',exact:true}).first().waitFor({timeout:60000});
 assert.equal(await page.getByRole('button',{name:'查看照片',exact:true}).count(),5);await page.getByRole('button',{name:'查看照片',exact:true}).first().click();await page.locator('.cloud-lightbox').waitFor();
 await page.getByRole('button',{name:'关闭照片查看器',exact:true}).click();passed('Semantic search displays actual native-model results and opens the shared photo viewer');
 assert.deepEqual(errors,[]);await writeFile(path.join(root,'work/integration-phase4/ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue controls, Rust route builder, real isolated standalone and Windows native ONNX model. Tauri IPC/media mapping is simulated in Chromium; not full native click E2E or a physical phone test.'},null,2));
}finally{await context.close();await browser.close();await server.close();}
