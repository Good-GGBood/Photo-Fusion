// Component test only. No real files, OS dialogs or credentials.
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from '../src-vite/node_modules/vite/dist/node/index.js';
import runtime from './browser-test-runtime.cjs';

const root = resolve(import.meta.dirname, '../src-vite');
const { chromium, launchOptions } = runtime.browserRuntime();
const server = await createServer({
  root,
  mode: 'test',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
  plugins: [
    {
      name: 'vault-fixture',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          if (req.url !== '/vault-fixture.html') return next();
          const html = await server.transformIndexHtml(
            req.url,
            `<!doctype html>
          <html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"></head>
          <body><div id="app"></div><script type="module">
            import {createApp} from 'vue'
            import '/src/assets/app.css'
            import PrivateVault from '/src/fusion/PrivateVault.vue'
            createApp(PrivateVault).mount('#app')
          </script></body></html>`,
          );
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(html);
        });
      },
    },
  ],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch(launchOptions);
  const page = await browser.newPage({ viewport: { width: 1120, height: 760 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    let photos = [],
      callback;
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const original = URL.createObjectURL.bind(URL),
      revoke = URL.revokeObjectURL.bind(URL);
    const urls = new Set();
    URL.createObjectURL = (data) => {
      const url = original(data);
      urls.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      urls.delete(url);
      revoke(url);
    };
    const state = (window.testVault = {
      calls: [],
      live: () => urls.size,
      nativeLock: () => callback({ payload: null }),
    });
    window.__TAURI_INTERNALS__ = {
      transformCallback(cb) {
        callback = cb;
        return 1;
      },
      async invoke(action, args) {
        if (action === 'plugin:event|listen') return 1;
        if (action.startsWith('plugin:dialog|')) return 'C:/Test.pfvault';
        if (action === 'vault_lock') {
          state.calls.push('lock');
          return;
        }
        if (action === 'vault_preview') {
          return new Promise((resolve) =>
            canvas.toBlob(async (b) => resolve(await b.arrayBuffer()), 'image/jpeg'),
          );
        }
        if (action !== 'vault_command') throw Error('Unexpected command ' + action);
        const { op, query, id, page, password } = args.request;
        state.calls.push(op);
        if (op === 'create' || op === 'unlock') {
          if (password !== 'fixture-only-secret') throw 'password';
          return { token: 'fixture-session' };
        }
        if (args.request.token !== 'fixture-session') throw 'locked';
        if (op === 'foreground') return !state.away;
        if (op === 'import') {
          photos = Array.from({ length: 25 }, (_, i) => ({
            name: 'private-example-' + i + '.jpg',
            id: String(i),
            width: 8,
            height: 8,
            size: 128,
          }));
          window.dispatchEvent(new Event('blur'));
          return { added: 25, duplicates: 1, skipped: 0 };
        }
        if (op === 'list') {
          const rows = photos.filter((x) => x.name.includes(query));
          return {
            items: rows.slice(24 * page, 24 * (page + 1)),
            count: rows.length,
            total: photos.length,
            page,
          };
        }
        if (op === 'remove') {
          photos = photos.filter((x) => x.id !== id);
          return;
        }
        if (op === 'export') return null; // cancelled native dialog
        if (op !== 'activity' && op !== 'change') throw Error(op);
      },
    };
  });
  await page.goto(new URL('/vault-fixture.html', server.resolvedUrls.local[0]).href);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const pass = page.locator('input[type=password]');
  const waitText = (text) => page.getByText(text, { exact: false }).first().waitFor();
  const layout = async () => {
    assert(
      await page.evaluate(() => {
        const d = document.querySelector('dialog');
        return (
          d.open && d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().bottom <= innerHeight + 1
        );
      }),
    );
  };
  const locked = async () => {
    await btn('打开已有相册').waitFor();
    assert(
      await page.evaluate(
        () =>
          !document.body.textContent.includes('private-example-') &&
          !document.querySelector('dialog img,dialog input') &&
          testVault.live() === 0 &&
          testVault.calls.includes('lock') &&
          !/fixture-only-secret|private-example-/.test(JSON.stringify([localStorage, sessionStorage])),
      ),
    );
  };
  await btn('新建私密相册').waitFor();
  await layout();
  await btn('新建私密相册').click();
  await pass.first().fill('fixture-only-secret');
  await pass.last().fill('different');
  await btn('创建并打开').click();
  await waitText('两次输入的新密码不一致');
  await pass.last().fill('fixture-only-secret');
  await btn('创建并打开').click();
  // WebView2 keyboard focus may remain on a native child of the same app.
  await page.evaluate(() => {
    document.hasFocus = () => false;
  });
  await page.locator('[data-vault-import]').click();
  await waitText('已加密 25 张');
  await page.locator('.tile img').nth(23).waitFor();
  await layout();
  await page.locator('.tile').last().click();
  await page.keyboard.press('ArrowRight');
  await waitText('25 / 25');
  await btn('上一张').click();
  await waitText('24 / 25');
  await btn('导出原图').click();
  await btn('取消').click();
  assert.equal(await page.evaluate(() => testVault.calls.includes('export')), false);
  await btn('导出原图').click();
  await btn('选择保存位置').click();
  await btn('返回').click();
  await page.getByRole('searchbox').fill('example-17');
  await waitText('找到 1 张');
  await page.locator('.tile').click();
  await btn('移除').click();
  await btn('确认移除').click();
  await waitText('没有匹配的照片');
  await page.keyboard.press('Control+l');
  await locked();
  async function unlock(wrong = false) {
    await btn('打开已有相册').click();
    if (wrong) {
      await pass.fill('incorrect');
      await btn('解锁').click();
      await waitText('密码不正确');
      assert.equal(await pass.inputValue(), '');
    }
    await pass.fill('fixture-only-secret');
    await btn('解锁').click();
    await page.locator('.tile img').first().waitFor();
  }
  await unlock(true);
  await btn('修改密码').click();
  await pass.nth(0).fill('fixture-only-secret');
  for (const n of [1, 2]) await pass.nth(n).fill('second-test-password');
  await btn('更新密码').click();
  await waitText('密码已更新');
  await page.locator('.tile').first().click();
  await page.locator('.stage img').waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await locked();
  await unlock();
  await page.evaluate(() => {
    testVault.away = true;
  });
  await page.locator('[data-vault-import]').click();
  await locked();
  await page.evaluate(() => {
    testVault.away = false;
  });
  await page.setViewportSize({ width: 440, height: 580 });
  await layout();
  await unlock();
  await layout();
  await page.evaluate(() => testVault.nativeLock());
  await locked();
  await unlock();
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 301000;
  });
  await locked();
  assert.deepEqual(errors, []);
  console.log(
    'Vault browser fixture passed: creation, pagination, preview, cancellation, filtering, removal, password change, blur, native and idle locks, object URL cleanup.',
  );
} finally {
  await browser?.close();
  await server.close();
}
