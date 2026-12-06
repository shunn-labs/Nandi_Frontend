// Tests for wakeLevel.js: the wake word's level over the room's noise (`snr_db`
// in a wake claim). Run with `npm test`.

import test from 'node:test'
import assert from 'node:assert/strict'
import { LevelHistory, levelDb, wakeSnr } from './wakeLevel.js'

test('chunk level in dB below full scale', () => {
  assert.equal(levelDb(new Float32Array(1280)), -100)
  assert.equal(levelDb([]), -100)
  assert.equal(Math.round(levelDb(new Float32Array(1280).fill(1))), 0)
  assert.equal(Math.round(levelDb(new Float32Array(1280).fill(0.1))), -20)
})

/** 80 ms chunks: `quiet` dB for the run-up, then `loud` dB for the last second. */
function history(quiet, loud, { seconds = 10, now = 100000 } = {}) {
  const h = new LevelHistory()
  for (let t = now - seconds * 1000; t <= now; t += 80) h.push(t, now - t <= 1000 ? loud : quiet)
  return h
}

test('the wake word over a steady room', () => {
  assert.equal(history(-60, -25).snr(100000), 35)
  assert.equal(history(-40, -30).snr(100000), 10)
})

test('a near device scores higher than a far one', () => {
  const near = history(-55, -20).snr(100000)
  const far = history(-55, -42).snr(100000)
  assert.ok(near > far)
})

test('the floor is the quiet end, so a few loud moments in the room do not hide it', () => {
  const h = new LevelHistory()
  const now = 100000
  for (let t = now - 10000; t <= now; t += 80) {
    const age = now - t
    const db = age <= 1000 ? -20 : (Math.floor(t / 80) % 10 === 0 ? -25 : -60)   // a clap every 0.8 s
    h.push(t, db)
  }
  assert.equal(h.snr(now), 40)
})

test('not enough history yet: no answer', () => {
  assert.equal(history(-60, -25, { seconds: 1.5 }).snr(100000), null)
  assert.equal(wakeSnr([], 1), null)
  assert.equal(wakeSnr(null, 1), null)
})

test('old chunks beyond 30 s are not part of the floor', () => {
  const h = new LevelHistory()
  const now = 100000
  for (let t = now - 60000; t < now - 31000; t += 80) h.push(t, -90)   // long ago, very quiet
  for (let t = now - 10000; t <= now; t += 80) h.push(t, now - t <= 1000 ? -20 : -50)
  assert.equal(h.snr(now), 30)
})

test('the memory is bounded', () => {
  const h = new LevelHistory()
  for (let i = 0; i < 2000; i++) h.push(i * 80, -50)
  assert.ok(h.levels.length <= 400)
  h.clear()
  assert.equal(h.levels.length, 0)
})
