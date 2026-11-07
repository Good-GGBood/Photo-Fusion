// Real Vue component + real standalone HTTP/native DB, with a test-only Tauri
// IPC adapter. This is explicitly NOT a native Windows or Android E2E test.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work/integration-phase9');
const qa=JSON.parse(await readFile(path.join(root,'work/desktop-host/qa.json'),'utf8'));
const fixture=JSON.parse(await readFile(path.join(work,'ui-fixture.json'),'utf8'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const contract='C:/PhotoFusion/work/catalog-contract-target/debug/catalog-contract.exe';
async function request(method,endpoint,body){const response=await fetch(qa.url+'/api/'+endpoint,{method,headers:{'X-Photo-Fusion-Desktop':qa.nonce,...body?{'Content-Type':'application/json'}:{}},body:body?JSON.stringify(body):undefined});const value=await response.json();if(!response.ok)throw Error(value.detail||'HTTP '+response.status);return value;}
const owner=await request('GET','fusion/desktop/');const checks=[],errors=[],calls=[];
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'file-ui-qa',configureServer(s){s.middlewares.use('/file-ui-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/file-ui-qa',`<html data-theme="light"><style>body{padding:20px}#app{max-width:500px}</style><div id="app" class="fusion"></div><script type="module">import {createApp,h} from 'vue';import Manager from '/src/fusion/cloud/CloudFileManager.vue';import '/src/assets/app.css';import '/src/fusion/workspace.css';createApp({setup:()=>()=>h(Manager,{photoId:${JSON.stringify(fixture.photo_id)},api:(action,payload={})=>window.__qaApi(action,payload)})}).mount('#app');</script></html>`));});}}],server:{port:3597,host:'127.0.0.1',strictPort:true}});await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const page=await browser.newPage({viewport:{width:900,height:940}});
await page.exposeFunction('__qaApi',async(action,payload)=>{calls.push(action);const [method,url,body]=JSON.parse(execFileSync(contract,{input:JSON.stringify({action,payload,user:owner.user.id}),encoding:'utf8'}));return request(method,url,body);});
page.on('pageerror',e=>errors.push(e.message));
const passed=label=>{checks.push(label);console.log('PASS '+label);};
try{
 await page.goto('http://127.0.0.1:3597/file-ui-qa');await page.getByLabel('新文件名',{exact:true}).waitFor();
 await page.getByLabel('新文件名',{exact:true}).fill('UI-renamed.jpg');await page.getByRole('button',{name:'预览文件操作',exact:true}).click();await page.getByRole('status').filter({hasText:'UI-renamed.jpg'}).waitFor();
 assert.ok(!calls.includes('file-apply'));passed('Preview uses the actual native plan without executing a file mutation');
 await page.getByRole('button',{name:'确认重命名',exact:true}).click();await page.getByRole('status').filter({hasText:'已完成'}).waitFor({timeout:40000});
 let info=await request('GET','file-operations/source/?photo_id='+fixture.photo_id);assert.equal(info.position.name,'UI-renamed.jpg');passed('Vue confirm submits one real native rename and polls its persisted completion');
 await page.getByRole('button',{name:'继续整理',exact:true}).click();await page.getByLabel('文件整理操作',{exact:true}).selectOption('move');
 const roots=await request('GET','file-operations/folders/?photo_id='+fixture.photo_id);const source=await request('GET','file-operations/source/?photo_id='+fixture.photo_id);const rootFolder=roots.folders.find(f=>f.path===source.position.folder);assert.ok(rootFolder);await page.getByRole('button',{name:'📁 '+rootFolder.name,exact:true}).click();await page.getByRole('button',{name:'📁 '+fixture.target_name,exact:true}).click();
 await page.getByRole('button',{name:'预览文件操作',exact:true}).click();await page.getByRole('button',{name:'确认移动',exact:true}).click();await page.getByRole('status').filter({hasText:'已完成'}).waitFor({timeout:40000});
 info=await request('GET','file-operations/source/?photo_id='+fixture.photo_id);assert.equal(info.position.folder,fixture.target_folder);assert.equal(info.position.name,'UI-renamed.jpg');passed('Actual folder picker and keep-both policy move the same native photo to the selected directory');
 await page.reload();await page.getByText('当前：UI-renamed.jpg',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('photo-fusion-file-request-v1:')).length),0);passed('Reopening reads the committed native state and a confirmed receipt clears its local pending request');
 await page.getByLabel('新文件名',{exact:true}).waitFor({state:'visible'});await page.waitForFunction(()=>!document.querySelector('input').disabled);
 const light=await page.locator('input').evaluate(e=>getComputedStyle(e).backgroundColor);
 await page.screenshot({path:path.join(work,'file-manager-light.png'),fullPage:true});await page.locator('html').evaluate(e=>e.dataset.theme='dark');
 const dark=await page.locator('input').evaluate(e=>getComputedStyle(e).backgroundColor);assert.notEqual(light,dark);
 await page.screenshot({path:path.join(work,'file-manager-dark.png'),fullPage:true});passed('Input and folder controls use the same light/dark theme variables as Photo Fusion');
 assert.deepEqual(errors,[]);await writeFile(path.join(work,'ui-report.json'),JSON.stringify({passed:true,checks,scope:'Actual Vue, real standalone HTTP and native SQLite; test-only Tauri IPC adapter, no full native E2E or physical device claim'},null,2));
}finally{await browser.close();await server.close();}
