const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { browserRuntime } = require('./browser-test-runtime.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const { createServer } = await import(pathToFileURL(path.join(root, 'src-vite/node_modules/vite/dist/node/index.js')));
  const html = `<!doctype html><html><body><div id="app"></div><script type="module">
import {createApp,h,ref} from 'vue';import TaskList from '/src/fusion/cloud/CloudTaskList.vue';
const pending=ref(new Set());window.fixtureActions=[];window.markPending=()=>{pending.value=new Set(['42']);};
createApp({setup:()=>()=>h(TaskList,{jobs:[{id:42,job_type_str:'共享 AI 分析',fusion_job:{phase:'waiting',detail:'模型尚未就绪，请稍后重试'}}],loading:false,page:1,count:1,more:false,pendingCancel:pending.value,onDetails:id=>window.fixtureActions.push(['details',id])})}).mount('#app');
</script></body></html>`;
  const server = await createServer({ root: path.join(root, 'src-vite'), configFile: path.join(root, 'src-vite/vite.config.js'), mode: 'test',
    plugins: [{ name: 'task-dom-fixture', configureServer(s) { s.middlewares.use('/task-dom-fixture', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html'); res.end(await s.transformIndexHtml('/task-dom-fixture', html));
    }); } }], server: { host: '127.0.0.1', port: 0 } });
  let browser, context;
  try {
    await server.listen();
    const { chromium, launchOptions } = browserRuntime();
    browser = await chromium.launch(launchOptions); context = await browser.newContext();
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/task-dom-fixture');
    await page.getByText('等待重试',{exact:true}).waitFor();
    await page.getByText('模型尚未就绪，请稍后重试',{exact:true}).waitFor();
    await page.getByRole('button',{name:/任务详情/}).click();
    assert.deepEqual(await page.evaluate(()=>window.fixtureActions),[['details',42]]);
    await page.evaluate(()=>window.markPending());
    const cancel=page.getByRole('button',{name:'正在取消…',exact:true});await cancel.waitFor();
    assert.equal(await cancel.isDisabled(),true);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,actualSfc:'CloudTaskList.vue',mountedDom:true,browserSandbox:true,checks:4,scope:'Actual browser DOM with generated props/emitted actions; no Tauri IPC, native window or device claim.'}));
  } finally { await context?.close(); await browser?.close(); await server.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
