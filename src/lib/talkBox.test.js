// When the Nandi box is up (lib/talkBox.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { TALK_LINGER_MS, talkActivity, talkFoldsAt, talkIsUp } from './talkBox.js'

const T = 1_700_000_000_000

test('the owner’s parameter: 12 seconds', () => {
  assert.equal(TALK_LINGER_MS, 12000)
})

test('nothing yet: down; a line he said: up for 12 s, then down', () => {
  const none = talkActivity({})
  assert.deepEqual(none, { at: 0, ongoing: false })
  assert.equal(talkIsUp(none, T), false)
  const a = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(a.at, T)
  assert.equal(talkIsUp(a, T + 11_999), true)
  assert.equal(talkIsUp(a, T + 12_000), false)
  assert.equal(talkFoldsAt(a), T + TALK_LINGER_MS)
})

test('a pending reply, a running task, an open card or someone talking keeps it up', () => {
  const pending = talkActivity({ messages: [{ role: 'user', ts: T }, { role: 'ai', thinking: true, ts: T }] })
  assert.equal(pending.ongoing, true)
  assert.equal(talkIsUp(pending, T + 60_000), true)
  assert.equal(talkFoldsAt(pending), 0)
  const running = talkActivity({ cards: [{ state: 'running', changedAt: T, doneAt: 0 }] })
  assert.equal(talkIsUp(running, T + 60_000), true)
  const open = talkActivity({ messages: [{ role: 'prompt', status: 'open', ts: T }] })
  assert.equal(talkIsUp(open, T + 60_000), true)
  const closed = talkActivity({ messages: [{ role: 'prompt', status: 'allowed', ts: T }] })
  assert.equal(talkIsUp(closed, T + 60_000), false)
  const talking = talkActivity({ busy: true, busyAt: T })
  assert.equal(talkIsUp(talking, T + 60_000), true)
})

test('a finished task counts from when it ended (this screen’s clock), not from the brain’s start', () => {
  const a = talkActivity({ cards: [{ state: 'done', startedAt: T + 99_000_000, changedAt: T + 3000, doneAt: T + 3000 }] })
  assert.equal(a.at, T + 3000)
  assert.equal(a.ongoing, false)
  assert.equal(talkIsUp(a, T + 3000 + 11_000), true)
  assert.equal(talkIsUp(a, T + 3000 + 12_001), false)
})

test('Live: a line heard for Nandi or said by her counts; room talk does not; an earlier visit does not', () => {
  const a = talkActivity({ liveLines: [
    { who: 'you', to: 'ignored', ts: T + 5000 },
    { who: 'you', to: 'nandi', ts: T + 1000 },
    { who: 'nandi', to: '', ts: T + 2000 },
  ], messages: [{ role: 'user', ts: T + 9000, history: true }] })
  assert.equal(a.at, T + 2000)
})

test('closed by hand: down until something newer happens', () => {
  const a = talkActivity({ cards: [{ state: 'running', changedAt: T }] })
  assert.equal(talkIsUp(a, T + 100, T + 50), false)               // closed after the last move
  const b = talkActivity({ cards: [{ state: 'running', changedAt: T + 200 }] })
  assert.equal(talkIsUp(b, T + 300, T + 50), true)                // a new step arrived
})
