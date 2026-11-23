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
  assert.match(source, /CloudShareDialog v-if="shareSource&&profile" :key="`\$\{profileScope\}:\$\{shareSource\.album_id \|\| shareSource\.photos\?\.join\(\',\'\) \|\| '\'\}`"/);
  assert.match(source, /CloudSharing v-if="route==='sharing'" :key="profileScope"/);
  assert.match(source, /CloudRuleAlbums v-else-if="route==='smart'" :key="profileScope"/);
  assert.match(source, /CloudFaceReview v-else-if="route==='people' && reviewing" :key="profileScope"/);
  assert.match(source, /CloudPhotoViewer v-if="viewPhoto && profile" :key="profileScope"/);
  assert.match(source, /cancelingJobs\.value\.has\(key\)/);
});

test('pending file operations are scoped to the active desktop account', async () => {
  const manager = await readFile(new URL('../src/fusion/cloud/CloudFileManager.vue', import.meta.url), 'utf8');
  const viewer = await readFile(new URL('../src/fusion/cloud/CloudPhotoViewer.vue', import.meta.url), 'utf8');
  assert.match(manager, /accountScope/);
  assert.match(manager, /storageKey=computed/);
  assert.match(viewer, /:key="\`\$\{detail\.id\}:\$\{viewerScope\}\`"/);
  assert.match(viewer, /:account-scope="viewerScope"/);
  assert.match(viewer, /CloudShareDialog v-if="sharing&&detail" :key="\`\$\{detail\.id\}:\$\{viewerScope\}\`"/);
  assert.match(viewer, /playMotion\.value=false;sharing\.value=false/);
  assert.match(viewer, /retryMedia/);
  assert.match(viewer, /mediaRevision/);
  assert.match(viewer, /contextScope/);
  assert.match(viewer, /viewerScope=computed/);
  assert.match(viewer, /watch\(\(\)=>\[props\.photo\.image_hash,props\.userId,props\.contextScope\],load\)/);
  const ruleAlbums = await readFile(new URL('../src/fusion/cloud/CloudRuleAlbums.vue', import.meta.url), 'utf8');
  assert.match(ruleAlbums, /contextScope/);
  const fileJobs = await readFile(new URL('../src/fusion/cloud/CloudFileJobs.vue', import.meta.url), 'utf8');
  assert.match(fileJobs, /scope:\[String,Number\]/);
  assert.match(fileJobs, /generation=0/);
  assert.match(fileJobs, /generation\+\+;busy\.value=false/);
});

test('profile scope reset clears account/library state before the next catalog response', async () => {
  const gallery = await readFile(new URL('../src/fusion/cloud/NativeCloudGallery.vue', import.meta.url), 'utf8');
  assert.match(gallery, /function applyProfile\(value\)\{const previous=profileScope\.value;profile\.value=value;if\(profileScope\.value!==previous\)resetProfileScopedState\(\);\}/);
  assert.doesNotMatch(gallery, /watch\(profileScope/);
  assert.equal((gallery.match(/applyProfile\(user\);await load\(n\);/g) || []).length, 3);
  assert.match(gallery, /CloudFolderTrash v-if="route==='trash'" :key="profileScope"/);
  const reset = gallery.match(/function resetProfileScopedState\(\)\{[\s\S]*?\n\}/)?.[0];
  assert.ok(reset, 'profile reset function is present');
  const ref = value => ({ value });
  let resetJobsCalls = 0;
  const context = vm.createContext({
    resetJobs: () => { resetJobsCalls += 1; },
    groups: ref(['old-photo']), cards: ref(['old-card']), jobs: ref(['old-job']), moreCards: ref(true), jobCount: ref(4), jobMore: ref(true), newTitle: ref('old-new-title'), collection: ref({ id: 1 }),
    analysis: ref({ indexed: 1 }), sceneStatus: ref({ libraries: ['old'] }), cancelingJobs: ref(new Set(['42'])),
    shareSource: ref({ photos: ['old-photo'] }), selectSharing: ref(true), shareSelection: ref(new Set(['old-photo'])),
    viewPhoto: ref({ image_hash: 'old-photo' }), photoChanged: ref(true), editTarget: ref({ id: 1 }), editTitle: ref('old'),
    message: ref('old-message'), error: ref('old-error'), dayPages: new Map([[1, 2]]), loadingDays: ref(new Set([1])), reviewing: ref(true)
  });
  vm.runInContext(`${reset}\n globalThis.qa={resetProfileScopedState};`, context);
  context.qa.resetProfileScopedState();
  assert.equal(resetJobsCalls, 1);
  // Values created inside the vm context have a different Array prototype;
  // normalize them before comparing so this assertion tests the reset rather
  // than Node's cross-realm object identity rules.
  assert.deepEqual(Array.from(context.groups.value), []);
  assert.deepEqual(Array.from(context.jobs.value), []);
  assert.equal(context.moreCards.value, false);
  assert.equal(context.jobCount.value, 0);
  assert.equal(context.jobMore.value, false);
  assert.equal(context.newTitle.value, '');
  assert.equal(context.collection.value, null);
  assert.equal(context.analysis.value, null);
  assert.equal(context.sceneStatus.value, null);
  assert.equal(context.cancelingJobs.value.size, 0);
  assert.equal(context.shareSource.value, null);
  assert.equal(context.selectSharing.value, false);
  assert.equal(context.shareSelection.value.size, 0);
  assert.equal(context.viewPhoto.value, null);
  assert.equal(context.photoChanged.value, false);
  assert.equal(context.editTarget.value, null);
  assert.equal(context.editTitle.value, '');
  assert.equal(context.message.value, '');
  assert.equal(context.error.value, '');
  assert.equal(context.dayPages.size, 0);
  assert.equal(context.loadingDays.value.size, 0);
  assert.equal(context.reviewing.value, false);
});
