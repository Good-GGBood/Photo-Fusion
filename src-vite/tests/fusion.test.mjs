import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, hydrateState, tagClosure, setParents, validateFieldValue, groupEvents, normalizeServerUrl } from '../src/fusion/core.mjs';

test('library state is isolated and unknown versions fail instead of resetting metadata', () => {
  const a = emptyState(), b = emptyState(); a.assetFields['1'] = { source: 'camera' };
  assert.deepEqual(b.assetFields, {});
  assert.throws(() => hydrateState({ version: 99 }));
  assert.equal(hydrateState(null).version, 1);
});
test('multiple-parent tags include ancestors once, handle imported cycles, and reject new cycles', () => {
  const graph = { 2: [1], 3: [1], 4: [2, 3] };
  assert.deepEqual(tagClosure([4], graph), [1, 2, 3, 4]);
  assert.throws(() => setParents(graph, 1, [4]));
  assert.deepEqual(tagClosure([1], { 1: [2], 2: [1] }), [1, 2]);
  assert.deepEqual(setParents(graph, 4, [2, 2])[4], [2]);
});
test('fields preserve zero and reject invalid calendar dates and infinite numbers', () => {
  assert.equal(validateFieldValue({ type: 'number' }, '0'), 0);
  assert.equal(validateFieldValue({ type: 'text' }, ''), null);
  assert.equal(validateFieldValue({ type: 'date' }, '2024-02-29'), '2024-02-29');
  assert.throws(() => validateFieldValue({ type: 'date' }, '2025-02-29'));
  assert.throws(() => validateFieldValue({ type: 'number' }, 'Infinity'));
});
test('event grouping sorts input, skips unknown dates, deduplicates assets, and splits exactly at threshold', () => {
  const first = { id: 1, taken_date: 1700000000, geo_name: '杭州' };
  const second = { id: 2, taken_date: first.taken_date + 3600 };
  const third = { id: 3, taken_date: second.taken_date + 36 * 3600 };
  const fourth = { id: 4, taken_date: third.taken_date + 1 };
  const result = groupEvents([fourth, first, { id: 9, taken_date: null }, second, first, third]);
  assert.deepEqual(result.map(e => e.ids), [[1, 2], [3, 4]]);
  assert.match(result[0].title, /杭州/);
  assert.deepEqual(groupEvents([first]), []);
  assert.throws(() => groupEvents([], { gapHours: 0 }));
});
test('LibrePhotos addresses allow LAN and reverse-proxy prefixes and reject embedded credentials', () => {
  assert.equal(normalizeServerUrl('http://192.168.1.10:8000/api/'), 'http://192.168.1.10:8000');
  assert.equal(normalizeServerUrl('https://photos.example.com/librephotos/'), 'https://photos.example.com/librephotos');
  for (const url of ['file:///tmp', 'https://key@example.com', 'https://example.com?key=secret', 'garbage']) assert.throws(() => normalizeServerUrl(url));
});
