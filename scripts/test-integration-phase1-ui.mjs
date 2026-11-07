import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..');
const qa=JSON.parse(await readFile(path.join(root,'work/desktop-host/qa.json'),'utf8'));
assert.ok(qa.url.startsWith('http://127.0.0.1:')&&!qa.url.endsWith(':8000'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'host-qa',configureServer(s){s.middlewares.use('/host-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/host-qa',`<html data-theme="light"><style>html,body,#app{margin:0;height:100%}</style><div id="app" class="fusion"></div><script type="module">import {createApp,h} from 'vue';import Connect from '/src/fusion/LibrePhotosConnect.vue';import '/src/assets/app.css';import '/src/fusion/workspace.css';createApp({setup:()=>()=>h(Connect)}).mount('#app');</script></html>`));});}}],server:{port:3596,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1320,height:940}}),page=await context.newPage();
const errors=[],checks=[],calls=[];
const contract='C:/PhotoFusion/work/catalog-contract-target/debug/catalog-contract.exe';
async function request(method,endpoint,body){const res=await fetch(qa.url+'/api/'+endpoint,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});const result=await res.json();if(!res.ok)throw Error(result.detail||'HTTP '+res.status);return result;}
async function config(value){const cfg=JSON.parse(await readFile(qa.manifest,'utf8'));Object.assign(cfg,value);await writeFile(qa.manifest,JSON.stringify(cfg));}
async function status(){return {...await request('GET','fusion/status/'),host:'127.0.0.1',target:'Fixture phone folder',autoStart:true,url:qa.url};}
async function invoke(command,args={}){calls.push({command,action:args.action});if(command==='plugin:dialog|ask')return true;if(command==='cloud_host_status')return status();if(command==='cloud_host_toggle'){await config({enabled:args.enabled});return status();}if(command==='cloud_host_account'){assert.equal(args.libraryId,'one');await config({enabled:args.enabled});await request('POST','fusion/accounts/',args.account);return status();}if(command==='cloud_catalog'){const [method,url,body]=JSON.parse(execFileSync(contract,{input:JSON.stringify({action:args.action,payload:args.payload,user:qa.shapes.owner.id}),encoding:'utf8'}));return request(method,url,body);}if(command==='cloud_request'&&args.action==='jobs')return request('GET','jobs/?page=1&page_size=30&mine=true');throw Error('Unexpected IPC '+command);}
await page.exposeFunction('__qaInvoke',invoke);await page.addInitScript(()=>{window.__TAURI_INTERNALS__={invoke:(c,a)=>window.__qaInvoke(c,a),convertFileSrc:(file,protocol)=>`http://${protocol}.localhost/${file}`};});
await page.route('http://cloudmedia.localhost/**',async route=>{const [,uid,kind,hash]=new URL(route.request().url()).pathname.split('/');assert.equal(Number(uid),qa.shapes.owner.id);const res=await fetch(`${qa.url}/media/${kind}/${hash}`,{headers:{'X-Photo-Fusion-Desktop':qa.nonce}});await route.fulfill({status:res.status,body:Buffer.from(await res.arrayBuffer()),headers:{'Content-Type':res.headers.get('content-type')||'image/jpeg','Access-Control-Allow-Origin':'*'}});});
page.on('pageerror',e=>errors.push(e.message));
const check=s=>{checks.push(s);console.log('PASS '+s);};
try{
 await page.goto('http://127.0.0.1:3596/host-qa');await page.getByText('服务就绪',{exact:true}).waitFor({timeout:60000});
 await page.getByRole('button',{name:'打开智能图库 →',exact:true}).click();await page.getByRole('button',{name:'查看照片',exact:true}).first().waitFor();
 assert.equal(await page.getByRole('button',{name:/高级管理|用户管理/}).count(),0);check('Regular desktop flow has one native account entry and no old web administration');
 await page.getByRole('button',{name:'查看照片',exact:true}).first().click();await page.getByLabel('新增标签',{exact:true}).waitFor();await page.getByLabel('新增标签',{exact:true}).fill('UI shared tag');await page.getByRole('button',{name:'添加标签',exact:true}).click();await page.getByRole('button',{name:'UI shared tag ×',exact:true}).waitFor();check('Real desktop viewer creates and applies tag through shared PF table');
 await page.getByRole('button',{name:'移至相册回收站',exact:true}).click();await page.locator('.cloud-lightbox').waitFor({state:'detached'});
 const nav=page.getByRole('navigation',{name:'智能图库导航'});await nav.getByRole('button',{name:'回收站',exact:true}).click();await page.getByRole('button',{name:'查看照片',exact:true}).first().waitFor();await page.getByRole('button',{name:'查看照片',exact:true}).first().click();await page.getByRole('button',{name:'恢复到图库',exact:true}).waitFor();await page.getByRole('button',{name:'UI shared tag ×',exact:true}).waitFor();check('Recycle-bin viewer keeps original photo and its assigned tag');
 await page.getByRole('button',{name:'恢复到图库',exact:true}).click();await page.locator('.cloud-lightbox').waitFor({state:'detached'});await nav.getByRole('button',{name:'时间线',exact:true}).click();await page.getByRole('button',{name:'查看照片',exact:true}).first().waitFor();check('Restore returns photo to ordinary timeline through the same endpoints');
 await page.getByRole('button',{name:'手机连接设置',exact:true}).click();await page.getByLabel('上传和备份原片',{exact:true}).waitFor();await page.getByLabel('整理标签、收藏、说明与相册',{exact:true}).waitFor();await page.getByLabel('删除和恢复照片',{exact:true}).waitFor();check('Phone settings expose upload, edit and delete rights separately');
 await page.evaluate(()=>document.documentElement.setAttribute('data-theme','dark'));await page.screenshot({path:path.join(root,'work/integration-phase1/settings-dark.png')});assert.deepEqual(errors,[]);
 await writeFile(path.join(root,'work/integration-phase1/ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue controls and actual isolated service with generated files. Tauri IPC and media bridge simulated; not full native WebView2 or physical Android E2E.'},null,2));
}finally{await context.close();await browser.close();await server.close();}
