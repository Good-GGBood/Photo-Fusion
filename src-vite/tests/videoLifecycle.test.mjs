import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const component = (await readFile(new URL('../src/components/Video.vue', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');

function unmountHarness() {
  const start = component.indexOf('onBeforeUnmount(() => {');
  const marker = '\n});\n\nwatch(() => [props.filePath';
  const end = component.indexOf(marker, start);
  assert.ok(start >= 0 && end > start, 'Video.vue unmount hook exists');
  const snippet = component.slice(start, end + '\n});'.length).replace(/ as HTMLElement/g, '');
  const removed = [], timeouts = [], cancelled = [], disposed = [], cleanups = [];
  let callback;
  const player = { off: () => removed.push('off'), dispose: () => disposed.push(true) };
  const values = {
    onBeforeUnmount: handler => { callback = handler; },
    currentLoadingId: 0,
    resetLoadingUi: () => cleanups.push('loading'),
    resizeObserver: { disconnect: () => cleanups.push('resize') },
    videoContainer: { value: { removeEventListener: name => removed.push(name) } },
    handlePinchPointerDown() {}, handlePinchPointerMove() {}, handlePinchPointerEnd() {},
    handleGlobalPinchWheel() {},
    window: { removeEventListener: name => removed.push(name) },
    players: { value: [player, null] },
    setTimeout: callback => { timeouts.push(callback); callback(); return 1; },
    loadAttemptCleanups: [() => cleanups.push('load-attempt'), null],
    activeBackendRequestIds: [77, null],
    getPlayerId: index => `qa-player-${index}`,
    cancelVideoPrepare: (id, requestId) => { cancelled.push([id, requestId]); return Promise.resolve(); },
  };
  const names = Object.keys(values).filter(name => name !== 'cleanup');
  const currentLoadingId = new Function(...names, `${snippet}; return () => currentLoadingId;`)(...names.map(name => values[name]));
  return { callback, currentLoadingId, removed, timeouts, cancelled, disposed, cleanups, values };
}

test('closing the Video component releases players, observers, listeners and pending preparation', () => {
  const h = unmountHarness();
  h.callback();
  assert.equal(h.currentLoadingId(), 1);
  assert.ok(h.cleanups.includes('loading'));
  assert.ok(h.cleanups.includes('resize'));
  assert.ok(h.cleanups.includes('load-attempt'));
  assert.ok(h.removed.includes('pointerdown'));
  assert.ok(h.removed.includes('wheel'));
  assert.ok(h.removed.includes('off'));
  assert.deepEqual(h.cancelled, [['qa-player-0', 77]]);
  assert.deepEqual(h.disposed, [true]);
  assert.deepEqual(h.values.players.value, [null, null]);
});

test('deactivating a Video pauses and mutes; reactivation restores user settings and starts a fresh hover preview', async () => {
  let callback;
  const calls = [];
  const player = {
    pause: () => calls.push(['pause']),
    muted: value => calls.push(['muted', value]),
    volume: value => calls.push(['volume', value]),
    currentTime: value => calls.push(['currentTime', value]),
    play: () => { calls.push(['play']); return Promise.resolve(); },
  };
  const props = { isActive: true, playOnActivate: true };
  const config = { video: { muted: false, volume: 0.35 } };
  const isPlaying = { value: false };
  const watch = (_source, handler) => { callback = handler; };
  const start = component.indexOf('watch(() => props.isActive,');
  const end = component.indexOf('\n\nconst zoomIn', start);
  assert.ok(start >= 0 && end > start, 'active-state watcher exists');
  const snippet = component.slice(start, end);
  new Function('watch', 'props', 'getActivePlayer', 'config', 'isPlaying', snippet)(watch, props, () => player, config, isPlaying);
  callback(false);
  assert.deepEqual(calls.splice(0), [['pause'], ['muted', true]]);
  callback(true);
  assert.deepEqual(calls, [['volume', 0.35], ['muted', false], ['currentTime', 0], ['play']]);
});