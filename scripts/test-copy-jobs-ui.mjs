// Actual Vue task panel and isolated real HTTP receipts. Props/IPC are bridged;
// this verifies the component, not native Windows GUI end-to-end behavior.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work',process.env.FUSION_TEST_PHASE||'integration-phase31');
const qa=JSON.parse(await readFile(path.join(work,'qa-private.json'),'utf8'));
assert.match(qa.url,/^http:\/\/127\.0\.0\.1:\d+$/);assert.ok(!qa.url.endsWith(':8000'));
const {createServer}=await import(pathToFileURL(path.join(root,'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium}=createRequire(import.meta.url)('playwright');
const html=`<html data-theme="light"><div id="app"></div><script type="module">import {createApp,h} from 'vue';import Jobs from '/src/fusion/cloud/CloudFileJobs.vue';import '/src/assets/app.css';window.copyApp=createApp({setup:()=>()=>h(Jobs,{api:(action,args)=>window.copyJobsApi(action,args)})});window.copyApp.mount('#app');</script></html>`;
const server=await createServer({configFile:path.join(root,'src-vite/vite.config.js'),root:path.join(root,'src-vite'),mode:'test',plugins:[{name:'copy-jobs-qa',configureServer(s){s.middlewares.use('/copy-jobs-qa',async(req,res)=>{res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/copy-jobs-qa',html));});}}],server:{port:3679,host:'127.0.0.1',strictPort:true}});
await server.listen();
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const context=await browser.newContext({viewport:{width:1200,height:900}}),page=await context.newPage();
const checks=[],errors=[];let requests=0,delayed=false,release;
page.on('pageerror',error=>errors.push(error.message));
await page.exposeFunction('copyJobsApi',async(action)=>{
  assert.equal(action,'file-jobs');requests++;
  const response=await fetch(qa.url+'/api/file-operations/',{headers:{'X-Photo-Fusion-Desktop':qa.nonce}});
  assert.equal(response.status,200);const value=await response.json();
  if(delayed)await new Promise(r=>release=r);return value;
});
function passed(label){checks.push(label);console.log('PASS '+label);}
try{
  await page.goto('http://127.0.0.1:3679/copy-jobs-qa');
  await page.locator('.cloud-jobs article').first().waitFor({timeout:30000});
  const titles=await page.locator('.cloud-jobs article strong').allTextContents();
  assert.ok(titles.some(t=>t.startsWith('复制 · ')));assert.ok(titles.some(t=>t.startsWith('导入 · ')));assert.ok(titles.some(t=>t.includes('中文')));
  assert.ok((await page.locator('.cloud-jobs article').allTextContents()).some(t=>t.includes('目标位置：')));
  assert.ok((await page.locator('.cloud-jobs article').allTextContents()).every(t=>t.includes('已完成')));
  assert.equal(await page.getByRole('button',{name:'取消任务',exact:true}).count(),0);
  passed('Actual Vue panel labels real native copy/import receipts in Chinese, displays their committed paths, and offers no cancel for completed work');
  const before=requests;await page.getByRole('button',{name:'刷新文件任务',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('.cloud-jobs button').disabled);assert.ok(requests>before);
  assert.deepEqual(await page.locator('.cloud-jobs article strong').allTextContents(),titles);
  passed('Refresh reads the real shared task endpoint and retains the same receipts without a new file operation');
  const light=await page.locator('.cloud-jobs').evaluate(e=>getComputedStyle(e).color);
  await page.screenshot({path:path.join(work,'copy-jobs-light.png')});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  const dark=await page.locator('.cloud-jobs').evaluate(e=>getComputedStyle(e).color);assert.notEqual(light,dark);
  await page.screenshot({path:path.join(work,'copy-jobs-dark.png')});
  passed('The shared task panel follows the existing light/dark theme tokens');
  delayed=true;await page.getByRole('button',{name:'刷新文件任务',exact:true}).click();
  const deadline=Date.now()+15000;while(!release){assert.ok(Date.now()<deadline);await new Promise(r=>setTimeout(r,25));}
  await page.evaluate(()=>window.copyApp.unmount());release();delayed=false;
  await page.waitForFunction(()=>!document.querySelector('.cloud-jobs'));assert.deepEqual(errors,[]);
  passed('Closing the panel while a real receipt request is delayed leaves it closed without a stale render or component exception');
  await writeFile(path.join(work,'copy-jobs-ui-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Actual Vue component and real isolated HTTP/native journal data; props/IPC bridged in Chromium. No file writes, no Windows native GUI E2E or physical phone claim.'},null,2));
}catch(error){await page.screenshot({path:path.join(work,'copy-jobs-failure.png')});await writeFile(path.join(work,'copy-jobs-failure.json'),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText()},null,2));throw error;}
finally{if(release)release();await context.close();await browser.close();await server.close();}
