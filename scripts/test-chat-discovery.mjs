// Browser layout and behavior using the production discovery SFC and generated media.
// Native path resolution, traversal and file filtering are tested in t_discovery/chat.rs.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { browserRuntime } from './browser-test-runtime.cjs';

const root = path.resolve(import.meta.dirname, '..');
const output = path.resolve(root, 'work/chat668/browser');
await mkdir(output, { recursive: true });
const { createServer } = await import(pathToFileURL(path.resolve(root, 'src-vite/node_modules/vite/dist/node/index.js')));
const { chromium, launchOptions } = browserRuntime();
const html = `<!doctype html><html data-theme="dark"><body><div id="app"></div><script type="module">
import {createApp,h} from 'vue';
import {createPinia} from 'pinia';
import {i18n} from '/src/common/i18n.js';
import '/src/assets/app.css';
import Discovery from '/src/fusion/DiskDiscovery.vue';
createApp({render:()=>h(Discovery,{libraryId:"fixture",openChat:!location.search})}).use(createPinia()).use(i18n).mount('#app');
</script></body></html>`;
const server = await createServer({
  root:path.join(root,'src-vite'), configFile:path.join(root,'src-vite/vite.config.js'), mode:'test',
  plugins:[{name:'chat-search-fixture',configureServer(s){
    s.middlewares.use('/chat-fixture',async (_req,res)=>{
      res.setHeader('Content-Type','text/html');
      res.end(await s.transformIndexHtml('/chat-fixture',html));
    });
    s.middlewares.use('/fixture-image',(_req,res)=>{
      res.setHeader('Content-Type','image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="224" height="184"><rect width="224" height="184" fill="#8ec5de"/><circle cx="163" cy="61" r="25" fill="#fff0cf"/><path fill="#427571" d="M0 165L89 58 224 183H0Z"/><path fill="#285559" d="M70 184l84-77 70 42v35Z"/></svg>');
    });
  }}],server:{host:'127.0.0.1',port:0,strictPort:false},
});
await server.listen();
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage();
page.setDefaultTimeout(8500);
const errors=[], calls=[], checks=[];
let job, imported, running=false, current, bad=false, folder;
page.on('pageerror',e=>errors.push(e.message));
await page.exposeFunction('__invoke', (command,args)=>{
  calls.push(command);
  if(command==='plugin:event|listen')return 1;
  if(command==='plugin:event|unlisten')return null;
  if(command==='get_ffmpeg_backed_image_extensions')return [];
  if(command==='plugin:dialog|open')return 'D:\\示例\\Tencent Files';
  if(command==='discovery_roots')return [{kind:'disk',path:'C:\\',label:'本地磁盘'}];
  if(command==='discovery_start'){
    if(bad)throw Error('此位置没有所选应用的图片目录。');
    current=args.options;
    const source=current.chat;
    const jobId='generated-'+calls.length;
    folder='D:\\示例\\'+'很长的测试图片目录\\'.repeat(12)+'2026-12\\Ori';
    const media=Array.from({length:103},(_,i)=>({
      id:i+1,source:source?(source.wechat&&i%2===0?'wechatPreview':'qq'):null,
      name:'sample-'+(i+1)+'.jpg',fileType:1,path:folder+'\\sample-'+(i+1)+'.jpg',folder,
    }));
    const count=media.filter(item=>item.source==='wechatPreview').length;
    job={media,progress:{jobId,chat:source,phase:running?'searching':'complete',matched:media.length,visited:114,folderCount:1,
      roots:[folder],chatCounts:{wechat:count,qq:media.length-count,previews:count,dat:source?.wechat?11:0}},
      folders:[{path:folder,images:103,videos:0,raw:0,bytes:41000,previewIds:[1,2],source:media[0].source}]};
    return jobId;
  }
  if(command==='discovery_cancel'){job.progress.phase='cancelled';return null;}
  if(command==='discovery_status')return job?{progress:job.progress,folders:job.folders,total:1}:null;
  if(command==='discovery_media'){
    const filtered=job.media.filter(m=>m.name.includes(args.query));
    return {media:filtered.slice(args.offset,args.offset+args.limit),total:filtered.length};
  }
  if(command==='discovery_import'){imported=args.paths;return {skipped:[],albums:[{id:7}]};}
  throw Error('Unexpected command '+command);
});
await page.addInitScript(()=>{
  window.__TAURI_INTERNALS__={invoke:(command,args)=>window.__invoke(command,args),
    transformCallback:()=>1,convertFileSrc:()=>'/fixture-image/',metadata:{currentWindow:{label:'main'},currentWebview:{label:'main'}}};
  window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
});
const url='http://127.0.0.1:'+server.httpServer.address().port+'/chat-fixture';
const button=name=>page.getByRole('button',{name,exact:true});
const find=text=>page.getByText(text,{exact:true});
try {
  for (const width of [1344,980,720,390]){
    job=null;calls.length=0;
    await page.setViewportSize({width,height:850});
    await page.goto(url);
    await find('找到 103 张聊天图片').waitFor();
    assert.deepEqual(current.roots,[]);
    assert.equal(current.includeVideos,false);
    assert.deepEqual(current.chat,{wechat:true,qq:true,wechatPreviews:true,qqPreviews:false,extra:null});
    assert(!calls.includes('discovery_roots') && !calls.includes('discovery_import'));
    assert.equal(await page.locator('.chat-tag.wechatPreview').count(),50);
    assert.equal(await page.locator('.chat-tag.qq').count(),50);
    await page.waitForFunction(()=>document.querySelector('.photo-open img')?.naturalWidth===224);
    const overflow=await page.locator('.disk-discovery').evaluate(el=>el.scrollWidth-el.clientWidth);
    await page.screenshot({path:path.join(output,'chat-'+width+'.png')});
    assert(overflow<=1,'Horizontal overflow '+overflow+' at '+width);
    checks.push('chat-'+width);
  }
  await page.setViewportSize({width:1200,height:820});
  await page.goto(url);
  await find('找到 103 张聊天图片').waitFor();
  assert.equal(calls.filter(c=>c==='discovery_start').length,1);
  await page.getByRole('button',{name:/文件夹$/}).filter({hasText:'▤'}).click();
  await page.locator('.folder-source').waitFor();
  assert.equal(await page.locator('.folder-row').count(),1);
  await page.getByRole('button',{name:/照片墙$/}).click();
  await button('下一页').waitFor();
  checks.push('reopen-and-folder-view');
  await button('下一页').click();
  await button('查看 sample-101.jpg').click();
  const viewer=page.getByRole('dialog',{name:'照片查看器'});
  await viewer.waitFor();
  await viewer.getByRole('button',{name:'上一张'}).click();
  await viewer.getByText('sample-100.jpg',{exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await viewer.waitFor({state:'hidden'});
  await page.getByRole('textbox',{name:'筛选照片或文件夹'}).fill('103.jpg');
  await page.waitForFunction(()=>document.querySelectorAll('.photo-card').length===1);
  assert(!imported);
  await page.locator('.photo-caption input').first().check();
  await button('加入所选 1 个文件夹并建立索引').click();
  await page.getByText(/已加入 1 个文件夹/).waitFor();
  assert.deepEqual(imported,[folder]);
  checks.push('preview-filter-and-explicit-import');
  await page.getByRole('checkbox',{name:'微信',exact:true}).uncheck();
  await page.getByRole('checkbox',{name:'包含 QQ 缩略图'}).check();
  await button('指定聊天目录').click();
  await button('更换目录').waitFor();
  running=true;
  await button('搜索聊天图片').click();
  await button('停止搜索并保留结果').waitFor();
  assert.equal(current.chat.wechat,false);
  assert.equal(current.chat.qqPreviews,true);
  assert.equal(current.chat.extra,'D:\\示例\\Tencent Files');
  assert.equal(await button('磁盘搜索').isDisabled(),true);
  await button('停止搜索并保留结果').click();
  await find('搜索已停止').waitFor();
  checks.push('custom-qq-and-cancel');
  running=false;bad=true;
  await button('搜索聊天图片').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('.photo-card').count(),0);
  await button('恢复自动').click();
  bad=false;
  await button('磁盘搜索').click();
  await button('开始搜索').click();
  await find('搜索完成').waitFor();
  assert.deepEqual(current.roots,['C:\\']);
  assert.equal(current.chat,undefined);
  assert.equal(current.includeVideos,true);
  await button('微信 / QQ').click();
  await find('找到 103 张聊天图片').waitFor();
  assert.deepEqual(current.roots,[]);
  assert.equal(current.chat.extra,null);
  checks.push('no-fallback-to-disks-and-mode-separation');
  await page.getByRole('checkbox',{name:'QQ',exact:true}).uncheck();
  assert.equal(await button('搜索聊天图片').isDisabled(),true);
  await page.goto(url+'?disk');
  await button('开始搜索').waitFor();
  assert.equal(await page.locator('.chat-tag').count(),0);
  assert.equal(await page.locator('.photo-card').count(),0);
  checks.push('empty-selection-and-no-chat-leak-into-disk');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({passed:true,checks}));
} finally {
  await writeFile(path.join(output,'checks.json'),JSON.stringify({checks,errors},null,2));
  await browser.close();
  await server.close();
}
