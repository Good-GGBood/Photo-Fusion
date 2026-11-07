import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const qa=JSON.parse(await readFile(path.join(root,'work/integration-phase3/qa.json'),'utf8'));
assert.ok(qa.url.startsWith('http://127.0.0.1:')&&!qa.url.endsWith(':8000'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'media-place-qa',configureServer(s){s.middlewares.use('/media-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/media-qa',`<html data-theme="light"><style>html,body,#app{margin:0;height:100%}</style><div id="app" class="fusion"></div><script type="module">import {createApp,h} from 'vue';import Gallery from '/src/fusion/cloud/NativeCloudGallery.vue';import '/src/assets/app.css';import '/src/fusion/workspace.css';createApp({setup:()=>()=>h(Gallery,{initialRoute:'places'})}).mount('#app');</script></html>`));});}}],server:{port:3597,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1320,height:940}}),page=await context.newPage();
const errors=[],checks=[];
const contract='C:/PhotoFusion/work/catalog-contract-target/debug/catalog-contract.exe';
async function request(method,endpoint,body){const res=await fetch(qa.url+'/api/'+endpoint,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});const result=await res.json();if(!res.ok)throw Error(result.detail||'HTTP '+res.status);return result;}
await page.exposeFunction('__qaInvoke',async(command,args={})=>{assert.equal(command,'cloud_catalog');const [method,url,body]=JSON.parse(execFileSync(contract,{input:JSON.stringify({action:args.action,payload:args.payload,user:qa.userId}),encoding:'utf8'}));return request(method,url,body);});
await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__qaInvoke(c,a),convertFileSrc:(file,protocol)=>`http://${protocol}.localhost/${file}`};});
await page.route('http://cloudmedia.localhost/**',async route=>{const [,uid,kind,hash]=new URL(route.request().url()).pathname.split('/');assert.equal(Number(uid),qa.userId);const res=await fetch(`${qa.url}/media/${kind}/${hash}`,{headers:{'X-Photo-Fusion-Desktop':qa.nonce}});await route.fulfill({status:res.status,body:Buffer.from(await res.arrayBuffer()),headers:{'Content-Type':res.headers.get('content-type')||'image/jpeg','Access-Control-Allow-Origin':'*'}});});
page.on('pageerror',e=>errors.push(e.message));
const check=s=>{checks.push(s);console.log('PASS '+s);};
try{
 await page.goto('http://127.0.0.1:3597/media-qa');await page.getByRole('button',{name:'Nanning 2 项',exact:true}).waitFor({timeout:60000});
 await page.getByRole('button',{name:'Nanning 2 项',exact:true}).click();await page.getByRole('button',{name:'← 返回地点',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'重命名',exact:true}).count(),0);await page.getByRole('button',{name:'查看照片',exact:true}).first().waitFor();
 check('Native Vue place card opens the matching shared photo group and read-only back navigation');
 await page.getByRole('button',{name:'查看照片',exact:true}).first().click();await page.locator('.cloud-lightbox').waitFor();
 await page.getByRole('button',{name:'关闭照片查看器',exact:true}).click();await page.locator('.cloud-lightbox').waitFor({state:'detached'});
 await page.getByRole('button',{name:'← 返回地点',exact:true}).click();await page.getByRole('button',{name:'Nanning 2 项',exact:true}).waitFor();check('Place photo viewer closes and returns to the same shared place list');
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.screenshot({path:path.join(root,'work/integration-phase3/places-dark.png')});assert.deepEqual(errors,[]);
 check('Place screens inherit desktop theme without a separate web-client layout');
 await writeFile(path.join(root,'work/integration-phase3/ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue components, actual Rust route builder and real isolated service with generated files. Tauri IPC/media proxy simulated in Chromium; not full native WebView2 E2E.'},null,2));
}finally{await context.close();await browser.close();await server.close();}
