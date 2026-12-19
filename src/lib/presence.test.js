// Tests for presence.js's liveVoice: Live's state as the presence frame's `voice` (spec L-016: the brain offers
// the owner's Dak to an awake Live, and only to the page that drives it). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { liveVoice } from './presence.js'

const on = { on: true, control: true, listening: true, conn: 'open', asleep: false, speaking: false }

test('the page that drives Live says whether it is awake, asleep or speaking', () => {
  assert.equal(liveVoice(on), 'listening')
  assert.equal(liveVoice({ ...on, speaking: true }), 'speaking')
  assert.equal(liveVoice({ ...on, asleep: true }), 'asleep')
  assert.equal(liveVoice({ ...on, asleep: true, speaking: true }), 'asleep')
})

test('Live off, still connecting, or driven by another page: off', () => {
  assert.equal(liveVoice(null), 'off')
  assert.equal(liveVoice({ ...on, on: false }), 'off')
  assert.equal(liveVoice({ ...on, conn: 'connecting' }), 'off')
  assert.equal(liveVoice({ ...on, listening: false }), 'off')
  assert.equal(liveVoice({ ...on, control: false }), 'off', 'a page that follows another page never takes an offer')
})
