// What this screen tells the brain, and when (report.ts).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createReporter, doneFrame } from './report.ts'

const line = (id, more) => ({ id, kind: 'file', title: id, n: 1, state: 'open', locked: false, left_s: 90, ...more })
const pause = (ms) => new Promise(r => setTimeout(r, ms))

function reporter(up = true) {
  const s = { sent: [], up, state: { type: 'screen_state', layout: 'large', w: 1920, h: 1080, front: '', cards: [] } }
  s.r = createReporter({ read: () => s.state, send: (f) => { if (s.up) s.sent.push(f); return s.up }, wait: 5 })
  s.cards = (...cards) => { s.state = { ...s.state, cards } }
  return s
}

test('a burst of changes is one report', async () => {
  const s = reporter()
  s.cards(line('a')); s.r.soon()
  s.cards(line('a'), line('b')); s.r.soon(); s.r.soon()
  await pause(20)
  assert.deepEqual(s.sent.map(f => f.cards.length), [2])
})

test('a clock that only ran on is no news; one that started or stopped is', async () => {
  const s = reporter()
  s.cards(line('a')); s.r.now()
  s.cards(line('a', { left_s: 40 })); s.r.soon()
  await pause(20)
  assert.equal(s.sent.length, 1)
  s.cards(line('a', { left_s: null })); s.r.soon()
  await pause(20)
  assert.equal(s.sent.length, 2)
})

test('registered again: the whole picture, also when it is the same', () => {
  const s = reporter()
  s.r.now(); s.r.now()
  assert.equal(s.sent.length, 2)
})

test('what could not be sent is said later', async () => {
  const s = reporter(false)
  s.cards(line('a')); s.r.now()
  s.up = true; s.r.soon()
  await pause(20)
  assert.equal(s.sent.length, 1)
})

test('the answer to a command', () => {
  const done = [{ do: 'close', id: 'a', kind: 'file', title: 'A', n: 1 }]
  assert.deepEqual(doneFrame('cd-1', { done, left: [] }), { type: 'card_done', command_id: 'cd-1', done, left: [] })
})
