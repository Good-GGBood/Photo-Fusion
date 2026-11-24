import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { browserRuntime } from './browser-test-runtime.cjs';

const root = path.resolve(import.meta.dirname, '..');
const work = path.join(root, 'work/phase7/media-context');
await mkdir(work, { recursive: true });
const { createServer } = await import(pathToFileURL(path.join(root, 'src-vite/node_modules/vite/dist/node/index.js')));
const { chromium, launchOptions } = browserRuntime();
const html = `<!doctype html><html><body><div id="app"></div><script type="module">
import { createApp, h, ref } from 'vue';
import { createPinia } from 'pinia';
import { createI18n } from 'vue-i18n';
import Viewer from '/src/fusion/cloud/CloudPhotoViewer.vue';
import Media from '/src/fusion/cloud/CloudMedia.vue';
const photos = ref([{ id: 'old-video', image_hash: 'old-video' }, { id: 'new-still', image_hash: 'new-still' }]);
const photo = ref(photos.value[0]);
const userId = ref(1);
const api = (action, payload = {}) => window.__invoke('cloud_catalog', { action, payload });
createApp({ setup: () => () => h('main', [
  h('button', { id: 'next-photo', onClick: () => { photo.value = photos.value[1]; } }, 'Next photo'),
  h('button', { id: 'next-account', onClick: () => { userId.value = 2; } }, 'Next account'),
  h('div', { id: 'cover' }, [h(Media, { userId: userId.value, hash: photo.value.image_hash, kind: 'square_thumbnails' })]),
  h(Viewer, { photo: photo.value, photos: photos.value, userId: userId.value, contextScope: 'media-review-' + userId.value, api, onNavigate: value => { photo.value = value; } })
]) }).use(createPinia()).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} } })).mount('#app');
</script></body></html>`;
const server = await createServer({
  root: path.join(root, 'src-vite'),
  configFile: path.join(root, 'src-vite/vite.config.js'),
  mode: 'test',
  plugins: [{ name: 'phase7-media-context', configureServer(s) {
    s.middlewares.use('/phase7-media-context', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(await s.transformIndexHtml('/phase7-media-context', html));
    });
  } }],
  server: { host: '127.0.0.1', port: 0, strictPort: false }
});
await server.listen();
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext();
const page = await context.newPage();
page.setDefaultTimeout(10000);
const errors = [];
const checks = [];
page.on('pageerror', error => errors.push(error.message));
await page.exposeFunction('__invoke', async (command, args = {}) => {
  assert.equal(command, 'cloud_catalog');
  const { action, payload = {} } = args;
  if (action === 'photo') {
    const hash = payload.hash;
    return {
      id: hash,
      video: hash === 'old-video',
      embedded_media: hash === 'new-still' ? [{ type: 'video', id: 'new-motion' }] : [],
      captions_json: {},
      image_path: [hash + (hash === 'old-video' ? '.mp4' : '.jpg')],
      width: 64,
      height: 48
    };
  }
  if (action === 'photo-tags' || action === 'albums' || action === 'file-jobs') return { results: [] };
  if (action === 'file-source') return { position: { name: 'fixture.jpg', path: 'fixture.jpg' } };
  if (action === 'file-folders') return { folders: [], results: [] };
  throw new Error('Unexpected cloud_catalog action: ' + action);
});
await page.addInitScript(() => {
  window.__TAURI_INTERNALS__ = {
    invoke: (command, args) => window.__invoke(command, args),
    transformCallback: () => 1,
    convertFileSrc: file => location.origin + '/fixture-media/' + file
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
});
await page.route('**/fixture-media/**', async route => {
  const requestUrl = route.request().url();
  if (requestUrl.includes('/photos/')) {
    await route.fulfill({ status: 200, contentType: 'video/mp4', body: Buffer.from('generated-phase7-video') });
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jp1sAAAAASUVORK5CYII=', 'base64')
  });
});
const base = new URL('http://127.0.0.1:' + server.httpServer.address().port + '/phase7-media-context');
try {
  await page.goto(base.href);
  await page.locator('.viewer-canvas>video').waitFor();
  const oldVideo = await page.locator('.viewer-canvas>video').elementHandle();
  await page.locator('#next-photo').dispatchEvent('click');
  await page.locator('.viewer-canvas>img').waitFor();
  await oldVideo.evaluate(element => element.dispatchEvent(new Event('error')));
  await page.waitForTimeout(50);
  assert.equal(await page.locator('.viewer-media-error').count(), 0, 'late video error must not affect the new photo');
  checks.push('A late error from a detached video element cannot overwrite the newly selected photo.');

  const oldImage = await page.locator('.viewer-canvas>img').elementHandle();
  const oldCover = await page.locator('#cover img').elementHandle();
  await page.locator('#next-account').dispatchEvent('click');
  await page.waitForFunction(() => document.querySelector('.viewer-canvas>img')?.getAttribute('src')?.includes('/fixture-media/2/'));
  await page.waitForFunction(() => document.querySelector('#cover img')?.getAttribute('src')?.includes('/fixture-media/2/'));
  await oldImage.evaluate(element => element.dispatchEvent(new Event('error')));
  await oldCover.evaluate(element => element.dispatchEvent(new Event('error')));
  await page.waitForTimeout(50);
  assert.equal(await page.locator('.viewer-media-error').count(), 0, 'late image error must not affect the new account');
  assert.equal(await page.locator('#cover .media-retry').count(), 0, 'late cover error must not affect the new account');
  checks.push('A late error from the previous account cannot overwrite the current account media or cover.');

  const currentCover = await page.locator('#cover img').elementHandle();
  await currentCover.evaluate(element => element.dispatchEvent(new Event('error')));
  await page.locator('#cover .media-retry').waitFor();
  assert.equal(await page.locator('#cover img').count(), 0);
  await page.locator('#cover .media-retry').dispatchEvent('click');
  await page.waitForFunction(() => document.querySelector('#cover img')?.getAttribute('src')?.endsWith('r=1'));
  checks.push('A current cover error exposes its retry control, and retry remounts the cover resource.');

  const currentImage = await page.locator('.viewer-canvas>img').elementHandle();
  await currentImage.evaluate(element => element.dispatchEvent(new Event('error')));
  await page.getByRole('button', { name: '重试', exact: true }).waitFor();
  const before = await page.locator('.viewer-canvas>img').getAttribute('src');
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.viewer-canvas>img')?.getAttribute('src')?.endsWith('r=1'));
  assert.notEqual(await page.locator('.viewer-canvas>img').getAttribute('src'), before);
  assert.equal(await page.locator('.viewer-media-error').count(), 0);
  checks.push('A current media error still shows retry, and retry remounts the resource with a new revision.');

  assert.deepEqual(errors, []);
  const report = {
    passed: true,
    checks,
    pageErrors: errors,
    scope: 'Actual CloudPhotoViewer.vue in headless Chrome with generated loopback media, mocked Tauri IPC, and explicitly dispatched stale media errors; not native Tauri, codec, device, or real-library acceptance.'
  };
  await writeFile(path.join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  await context.close();
  await browser.close();
  await server.close();
}
