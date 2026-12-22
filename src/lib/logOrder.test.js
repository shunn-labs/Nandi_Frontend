// The console's Logs, newest first (lib/logOrder.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { followsTop, logRows } from './logOrder.js'

test('the newest live line is on top, then older live lines, then the earlier ones', () => {
  const live = [{ id: 'l1' }, { id: 'l2' }, { id: 'l3' }]          // as they arrived
  const earlier = [{ id: 'e1' }, { id: 'e2' }]                       // loaded with "Earlier", oldest first
  assert.deepEqual(logRows(live, earlier).map(r => r.id), ['l3', 'l2', 'l1', 'e2', 'e1'])
})

test('nothing, or only one kind', () => {
  assert.deepEqual(logRows(), [])
  assert.deepEqual(logRows([{ id: 'a' }, { id: 'b' }]).map(r => r.id), ['b', 'a'])
  assert.deepEqual(logRows([], [{ id: 'x' }, { id: 'y' }]).map(r => r.id), ['y', 'x'])
})

test('the inputs are not changed', () => {
  const live = [{ id: 1 }, { id: 2 }]
  logRows(live, [])
  assert.deepEqual(live.map(r => r.id), [1, 2])
})

test('following the newest: near the top', () => {
  assert.equal(followsTop(0), true)
  assert.equal(followsTop(79), true)
  assert.equal(followsTop(80), false)
  assert.equal(followsTop(undefined), true)
})
