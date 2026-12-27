import assert from 'node:assert/strict'
import test from 'node:test'
import { projectPins, validKey, mapFrame } from '../src/common/amap.js'

test('project a copy and expose only anonymous marker data', () => {
  const points = [
    {lat: null, lon: null},
    {lat: 30.25, lon: 120.15, count: 8, file_id: 82, name: 'personal.jpg'},
    {lat: 51.51, lon: -0.1},
    {lat: 99, lon: 120}
  ]
  const pins = projectPins(points)
  assert.equal(pins.length, 2)
  assert.deepEqual(Object.keys(pins[0]).sort(), ['count', 'index', 'x', 'y'])
  assert.equal(pins[0].index, 1)
  assert.equal(pins[0].count, 8)
  assert.equal(points[1].lat, 30.25)
  assert.ok(Math.abs(pins[0].x - 120.1547) < 0.001)
  assert.ok(Math.abs(pins[0].y - 30.2477) < 0.001)
  assert.deepEqual(pins[1], { index: 2, count: 1, x: -0.1, y: 51.51 })
})
test('strict key input and isolated 2D loader', () => {
  assert.equal(validKey('a'.repeat(32)), true)
  for (const s of [undefined, '', 'x'.repeat(31), 'x'.repeat(32)+'&k=y', '<script>']) assert.equal(validKey(s), false)
  assert.doesNotMatch(mapFrame, /__TAURI|file_id|localStorage|thumbnail/)
  assert.match(mapFrame, /webapi\.amap\.com\/maps\?v=2\.0/)
  assert.match(mapFrame, /viewMode: '2D'/)
})
