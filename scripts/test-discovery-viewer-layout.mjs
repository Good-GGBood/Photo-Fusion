// Real DiscoveryViewer + Image SFCs, browser layout/input; native IPC is stubbed.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir, writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {browserRuntime} from './browser-test-runtime.cjs';

const root = path.resolve(import.meta.dirname, '..');
const work = path.join(root, 'work/gui-acceptance-20261130');
await mkdir(work, {recursive: true});
const report = path.resolve(root, process.argv[2] || 'work/gui-acceptance-20261130/discovery-layout.json');
assert.ok(report.startsWith(path.join(root, 'work') + path.sep));
const {createServer} = await import(pathToFileURL(path.join(root, 'src-vite/node_modules/vite/dist/node/index.js')));
const {chromium, launchOptions} = browserRuntime();
const html = String.raw`<!doctype html><html data-theme="dark"><body><div id="app"></div><script type="module">
import {createApp,h,ref} from 'vue';import {createPinia} from 'pinia';
import {i18n} from '/src/common/i18n.js';import Viewer from '/src/fusion/DiscoveryViewer.vue';
import '/src/assets/app.css';
const names=['003-blue.jpg','002-green.jpg','001-red.jpg'];
const folder='C:\\generated\\'+('very-long-photo-folder-照片目录\\'.repeat(28));
createApp({setup(){const visible=ref(false),index=ref(1);return()=>[
  h('button',{id:'open',onClick:()=>{index.value=1;visible.value=true}},'Open generated viewer'),
  visible.value?h(Viewer,{item:{name:names[index.value],path:folder+names[index.value],fileType:1},
    src:'/layout-photo.svg?index='+index.value,thumb:'/layout-photo.svg?index='+index.value,
    position:index.value,total:3,busy:false,onStep:delta=>index.value+=delta,onClose:()=>visible.value=false}):null];}})
.use(createPinia()).use(i18n).mount('#app');
</script></body></html>`;
const server = await createServer({root:path.join(root,'src-vite'),configFile:path.join(root,'src-vite/vite.config.js'),mode:'test',
  plugins:[{name:'discovery-layout-fixture',configureServer(s){
    s.middlewares.use('/discovery-layout-fixture',async(_req,res)=>{
      res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml('/discovery-layout-fixture',html));
    });
    s.middlewares.use('/layout-photo.svg',(req,res)=>{
      const index=Number(new URL(req.url,'http://127.0.0.1').searchParams.get('index'));
      res.setHeader('Content-Type','image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200"><rect width="1600" height="1200" fill="'+['blue','green','red'][index]+'"/></svg>');
    });
  }}],server:{host:'127.0.0.1',port:0,strictPort:false}});
await server.listen();
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext();
const page = await context.newPage();page.setDefaultTimeout(10000);
const errors=[],checks=[],geometry=[];
page.on('pageerror',error=>errors.push(error.message));
await page.exposeFunction('__invoke',async(command)=>{
  if(command==='get_ffmpeg_backed_image_extensions')return [];
  if(command==='plugin:event|listen')return 1;
  if(command==='plugin:event|unlisten')return null;
  throw new Error('Unexpected fixture IPC: '+command);
});
await page.addInitScript(()=>{
  window.__TAURI_INTERNALS__={invoke:(command,args)=>window.__invoke(command,args),
    transformCallback:()=>1,convertFileSrc:file=>file,
    metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}}};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
});
const result={passed:false,scope:'Real Vue SFCs and browser pixels/layout/input; generated SVG media and stubbed native IPC. Not Windows global-input E2E.',checks,geometry,errors};
try {
  const url='http://127.0.0.1:'+server.httpServer.address().port+'/discovery-layout-fixture';
  for(const width of [1200,760,360,1920]){
    await page.setViewportSize({width,height:800});await page.goto(url);
    await page.getByRole('button',{name:'Open generated viewer'}).click();
    const viewer=page.getByRole('dialog',{name:'照片查看器'});await viewer.waitFor();
    await page.waitForFunction(()=>[...document.querySelectorAll('.viewer-stage img')].some(img=>img.complete&&img.naturalWidth===1600));
    assert.equal(await viewer.locator('.viewer-title strong').textContent(),'002-green.jpg');
    assert.equal(await viewer.locator('.viewer-count').textContent(),'2 / 3');
    const bounds=await viewer.evaluate(el=>({
      width:innerWidth,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,
      buttons:[...el.querySelectorAll('button')].map(button=>{
        const r=button.getBoundingClientRect();return {name:button.getAttribute('aria-label')||button.textContent.trim(),left:r.left,right:r.right,top:r.top,bottom:r.bottom};
      })}));
    geometry.push(bounds);
    for(const button of bounds.buttons){
      assert.ok(button.left>=-1&&button.right<=width+1,`${width}px: ${button.name} outside viewport (${button.left}..${button.right})`);
      assert.ok(button.top>=39&&button.bottom<=801,`${width}px: ${button.name} outside vertical viewport`);
    }
    assert.ok(bounds.scrollWidth<=bounds.clientWidth+1,`${width}px: viewer overflows horizontally`);
    await viewer.getByRole('button',{name:'下一张',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.viewer-count')?.textContent==='3 / 3');
    assert.equal(await viewer.locator('.viewer-title strong').textContent(),'001-red.jpg');
    assert.equal(await viewer.getByRole('button',{name:'下一张',exact:true}).isDisabled(),true);
    await viewer.getByRole('button',{name:'上一张',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.viewer-count')?.textContent==='2 / 3');
    await viewer.focus();await page.keyboard.press('ArrowLeft');
    await page.waitForFunction(()=>document.querySelector('.viewer-count')?.textContent==='1 / 3');
    assert.equal(await viewer.locator('.viewer-title strong').textContent(),'003-blue.jpg');
    assert.equal(await viewer.getByRole('button',{name:'上一张',exact:true}).isDisabled(),true);
    await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
    assert.equal(await page.locator('#open').evaluate(el=>el===document.activeElement),true);
    await page.getByRole('button',{name:'Open generated viewer'}).click();
    await page.getByRole('button',{name:'关闭查看器 · Esc',exact:true}).click();
    await viewer.waitFor({state:'detached'});
    checks.push(`${width}px: all controls remain inside viewport; second/third/first image mapping, boundaries, keyboard Escape/focus return and close button passed`);
  }
  assert.deepEqual(errors,[]);result.passed=true;
} catch(error){result.failure=error.message;throw error;}
finally{await writeFile(report,JSON.stringify(result,null,2)+'\n');await context.close();await browser.close();await server.close();}
console.log(JSON.stringify({passed:true,checks:checks.length,report}));
