import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

async function taskListState() {
  const file = await readFile(new URL('../src/fusion/cloud/CloudTaskList.vue', import.meta.url), 'utf8');
  const script = file.match(/<script setup>([\s\S]*?)<\/script>/)[1];
  const context = vm.createContext({
    defineProps: () => ({ pendingCancel: new Set() }),
    defineEmits: () => () => {}
  });
  vm.runInContext(script + '\n globalThis.qa={phase,taskDetail};', context);
  return context.qa;
}

test('analysis task cards show a server retry state and human detail', async () => {
  const state = await taskListState();
  const job = { finished: false, fusion_job: { phase: 'waiting', detail: '模型尚未就绪，请稍后重试' } };
  assert.equal(state.phase(job), '等待重试');
  assert.equal(state.taskDetail(job), '模型尚未就绪，请稍后重试');
});

test('task status fallback does not expose structured error objects', async () => {
  const state = await taskListState();
  const job = { finished: true, fusion_job: { state: 'needs_attention' }, error: { code: 'private-code' } };
  assert.equal(state.phase(job), '需要检查恢复');
  assert.equal(state.taskDetail(job), '');
});

test('gallery passes a context scope and guards duplicate cancellation', async () => {
  const source = await readFile(new URL('../src/fusion/cloud/NativeCloudGallery.vue', import.meta.url), 'utf8');
  assert.match(source, /:scope="jobScope"/);
  assert.ok(source.includes(':key="`${jobScope}:${selectedJob}`"'));
  assert.match(source, /CloudShareDialog v-if="shareSource&&profile" :key="`\$\{profile\.id\}:\$\{shareSource\.album_id \|\| shareSource\.photos\?\.join\(\',\'\) \|\| '\'\}`"/);
  assert.match(source, /CloudSharing v-if="route==='sharing'" :key="String\(profile\.id\)"/);
  assert.match(source, /CloudRuleAlbums v-else-if="route==='smart'" :key="String\(profile\.id\)"/);
  assert.match(source, /CloudFaceReview v-else-if="route==='people' && reviewing" :key="String\(profile\.id\)"/);
  assert.match(source, /CloudPhotoViewer v-if="viewPhoto && profile" :key="String\(profile\.id\)"/);
  assert.match(source, /cancelingJobs\.value\.has\(key\)/);
});

test('pending file operations are scoped to the active desktop account', async () => {
  const manager = await readFile(new URL('../src/fusion/cloud/CloudFileManager.vue', import.meta.url), 'utf8');
  const viewer = await readFile(new URL('../src/fusion/cloud/CloudPhotoViewer.vue', import.meta.url), 'utf8');
  assert.match(manager, /accountScope/);
  assert.match(manager, /storageKey=computed/);
  assert.match(viewer, /:key="\`\$\{detail\.id\}:\$\{userId\}\`"/);
  assert.match(viewer, /:account-scope="String\(userId\)"/);
  assert.match(viewer, /CloudShareDialog v-if="sharing&&detail" :key="\`\$\{detail\.id\}:\$\{userId\}\`"/);
  assert.match(viewer, /playMotion\.value=false;sharing\.value=false/);
  assert.match(viewer, /watch\(\(\)=>\[props\.photo\.image_hash,props\.userId\],load\)/);
  const fileJobs = await readFile(new URL('../src/fusion/cloud/CloudFileJobs.vue', import.meta.url), 'utf8');
  assert.match(fileJobs, /scope:\[String,Number\]/);
  assert.match(fileJobs, /generation=0/);
  assert.match(fileJobs, /generation\+\+;busy\.value=false/);
});
