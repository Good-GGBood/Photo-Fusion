import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createServer as createViteServer } from '../src-vite/node_modules/vite/dist/node/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(ROOT, 'work/phase6/browser-tools/node_modules/playwright-core'));
const requests = [];
let cancelCount = 0;
const http = createHttpServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  requests.push(req.url);
  if (req.url === '/cancel/1' && req.method === 'POST') {
    cancelCount += 1;
    res.setHeader('Content-Type', 'application/json');
    setTimeout(() => res.end(JSON.stringify({ id: 1, cancelled: true })), 40);
    return;
  }
  if (req.url?.startsWith('/jobs/1')) {
    const offset = Number(new URL(req.url, 'http://127.0.0.1').searchParams.get('offset') || 0);
    const errors = Array.from({ length: 30 }, (_, index) => `错误-${index + 1}`);
    const rows = offset === 0 ? errors.slice(0, 25) : errors.slice(25);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 1, job_type_str: '共享 AI 分析', progress_current: 3, progress_target: 3, progress_step: '等待模型', job_id: 'fixture-job', fusion_job: { phase: 'waiting', detail: '模型尚未就绪，请稍后重试', library_name: '隔离图库', state: 'pending', error_count: 30, errors_page: { limit: 25, next_offset: offset === 0 ? 25 : null } }, result: { errors: rows, error_count: 30 } }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'not found' }));
});
await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
const servicePort = http.address().port;
const vite = await createViteServer({
  root: path.join(ROOT, 'src-vite'),
  configFile: path.join(ROOT, 'src-vite/vite.config.js'),
  mode: 'test',
  plugins: [{
    name: 'phase6-task-browser',
    configureServer(server) {
      server.middlewares.use('/phase6-task-ui', async (_req, res) => {
        const html = `<!doctype html><html><body><div id="app"></div><script type="module">
import { createApp, h, ref } from 'vue';
import TaskList from '/src/fusion/cloud/CloudTaskList.vue';
import TaskDetails from '/src/fusion/cloud/CloudTaskDetails.vue';
const job = ref({ id: 1, job_type_str: '共享 AI 分析', progress_current: 3, progress_target: 3, progress_step: '等待模型', fusion_job: { phase: 'waiting', detail: '模型尚未就绪，请稍后重试', library_name: '隔离图库', error_count: 30 } });
const pendingCancel = ref(new Set());
const service = async (action, payload) => {
  if (action === 'cancel-job') {
    const result = await (await fetch('http://127.0.0.1:${servicePort}/cancel/' + payload.id, { method: 'POST' })).json();
    job.value = { ...job.value, finished: true, cancelled: true, fusion_job: { ...job.value.fusion_job, phase: 'cancelled' } };
    return result;
  }
  return (await fetch('http://127.0.0.1:${servicePort}/jobs/' + payload.id + '?offset=' + (payload.offset || 0))).json();
};
const cancel = async (id) => {
  const key = String(id);
  if (pendingCancel.value.has(key)) return;
  pendingCancel.value = new Set([...pendingCancel.value, key]);
  try { await service('cancel-job', { id }); } finally {
    const next = new Set(pendingCancel.value); next.delete(key); pendingCancel.value = next;
  }
};
const Root = { setup() { const open = ref(false); return () => h('main', [h(TaskList, { jobs: [job.value], loading: false, page: 1, count: 1, more: false, pendingCancel: pendingCancel.value, onDetails: () => { open.value = true; }, onCancel: cancel }), open.value ? h(TaskDetails, { key: 'fixture-detail', jobId: 1, scope: 'fixture', service, onClose: () => { open.value = false; } }) : null]); } };
createApp(Root).mount('#app');
</script></body></html>`;
        res.setHeader('Content-Type', 'text/html');
        res.end(await server.transformIndexHtml('/phase6-task-ui', html));
      });
    }
  }],
  server: { host: '127.0.0.1', port: 0, strictPort: false }
});
await vite.listen();
const vitePort = vite.httpServer.address().port;
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.goto(`http://127.0.0.1:${vitePort}/phase6-task-ui`);
  await page.getByText('等待重试', { exact: true }).waitFor();
  await page.getByText('模型尚未就绪，请稍后重试', { exact: true }).waitFor();
  await page.getByRole('button', { name: /任务详情/ }).click();
  const dialog = page.getByRole('dialog', { name: '任务详情' });
  await dialog.waitFor();
  await dialog.getByText('错误-1', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '下一页' }).click();
  await page.getByText('错误-26', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭' }).click();
  assert.equal(await page.getByRole('dialog', { name: '任务详情' }).count(), 0);
  await page.getByRole('button', { name: /任务详情/ }).click();
  await page.getByRole('dialog', { name: '任务详情' }).waitFor();
  await page.getByRole('button', { name: '关闭' }).click();
  const cancel = page.getByRole('button', { name: '取消任务' });
  await cancel.click();
  await page.getByRole('button', { name: '正在取消…' }).waitFor();
  await page.getByRole('button', { name: '正在取消…' }).dispatchEvent('click');
  await page.getByText('已取消', { exact: true }).waitFor();
  assert.equal(cancelCount, 1);
  assert.equal(await page.getByRole('button', { name: '取消任务' }).count(), 0);
  assert.deepEqual(requests, ['/jobs/1?offset=0', '/jobs/1?offset=25', '/jobs/1?offset=0', '/cancel/1']);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, browser: 'installed public Chrome headless', loopbackHttp: true, actualSfc: ['CloudTaskList.vue', 'CloudTaskDetails.vue'], covered: ['waiting detail', 'paged errors', 'close/reopen', 'duplicate cancel guard'], scope: 'Real browser DOM plus isolated loopback HTTP; not Tauri/native/device acceptance.' }));
} finally {
  await context.close();
  await browser.close();
  await vite.close();
  await new Promise(resolve => http.close(resolve));
}
