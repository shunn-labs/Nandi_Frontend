// When the Nandi box is up (lib/talkBox.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { TALK_LINGER_MS, talkActivity, talkFoldsAt, talkIsUp } from './talkBox.js'

const T = 1_700_000_000_000

test('the default quiet time: 12 seconds', () => {
  assert.equal(TALK_LINGER_MS, 12000)
})

test('nothing yet: down; a line he said: up for 12 s, then down', () => {
  const none = talkActivity({})
  assert.deepEqual(none, { at: 0, ongoing: false, busy: false, busyAt: 0 })
  assert.equal(talkIsUp(none, T), false)
  const a = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(a.at, T)
  assert.equal(talkIsUp(a, T + 11_999), true)
  assert.equal(talkIsUp(a, T + 12_000), false)
  assert.equal(talkFoldsAt(a), T + TALK_LINGER_MS)
})

test('the owner’s quiet time from Settings is used instead of 12 s', () => {
  const a = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T }] })
  assert.equal(talkIsUp(a, T + 4_999, 0, 5000), true)
  assert.equal(talkIsUp(a, T + 5_000, 0, 5000), false)
  assert.equal(talkIsUp(a, T + 59_000, 0, 60_000), true)
  assert.equal(talkFoldsAt(a, 30_000), T + 30_000)
})

test('a pending reply, a running task or an open card keeps it up', () => {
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
})

test('talking never opens the box: it opens when a command is sent', () => {
  // He presses Talk (or Live hears him) while the box is down: nothing moved, so it stays down.
  const talking = talkActivity({ busy: true, busyAt: T })
  assert.equal(talkIsUp(talking, T + 100, 0, TALK_LINGER_MS, false), false)
  // He stopped without sending anything: still down (the end of talking is not a move).
  const stopped = talkActivity({ busy: false, busyAt: T + 3000 })
  assert.equal(talkIsUp(stopped, T + 3100, 0, TALK_LINGER_MS, false), false)
  // The command is sent: up.
  const sent = talkActivity({ messages: [{ role: 'user', text: 'lights off', ts: T + 3200 }], busy: false, busyAt: T + 3000 })
  assert.equal(talkIsUp(sent, T + 3300, 0, TALK_LINGER_MS, false), true)
})

test('someone talking keeps an open box up; the quiet time counts from when the talking ended', () => {
  // The last move was long ago, but Nandi is still reading out a long answer: the box stays.
  const speaking = talkActivity({ messages: [{ role: 'user', ts: T }], busy: true, busyAt: T + 1000 })
  assert.equal(talkIsUp(speaking, T + 40_000, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkFoldsAt(speaking), 0)
  // She stopped at T + 40 s: the box stays 12 s from then, not from the last move.
  const done = talkActivity({ messages: [{ role: 'user', ts: T }], busy: false, busyAt: T + 40_000 })
  assert.equal(talkIsUp(done, T + 51_999, 0, TALK_LINGER_MS, true), true)
  assert.equal(talkIsUp(done, T + 52_000, 0, TALK_LINGER_MS, true), false)
  assert.equal(talkFoldsAt(done), T + 52_000)
  // He starts a second command while the box is up: it stays while he talks.
  const second = talkActivity({ messages: [{ role: 'user', ts: T }], busy: true, busyAt: T + 50_000 })
  assert.equal(talkIsUp(second, T + 70_000, 0, TALK_LINGER_MS, true), true)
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
