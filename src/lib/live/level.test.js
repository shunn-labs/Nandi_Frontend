// level.test.js — automatic volume (spec L-028): a distant voice reaches the gate, the transcriber and the voice
// check at a normal level; the room and Nandi's own voice are never learned.
//
//     node --test src/lib/live/level.test.js

import assert from 'node:assert/strict'
import test from 'node:test'
import { LiveGate } from './gate.js'
import { HighPass, LiveLevel } from './level.js'

const RATE = 16000
const FRAME = 160

/** A steady tone with this level (dBFS rms) and offset, `ms` long, as 10 ms frames; `from` keeps its phase going. */
function tone(db, ms, { hz = 300, offset = 0, from = 0 } = {}) {
  const peak = 32768 * 10 ** (db / 20) * Math.SQRT2
  const out = []
  for (let k = 0; k < ms / 10; k++) {
    const f = new Int16Array(FRAME)
    for (let i = 0; i < FRAME; i++) f[i] = Math.round(offset + peak * Math.sin(2 * Math.PI * hz * (from + k * FRAME + i) / RATE))
    out.push(f)
  }
  return out
}

/** Frames through the level as the engine does it: apply, then the detector's word for every 3rd frame (~32 ms). */
function run(level, frames, prob, hold = false) {
  return frames.map((f, k) => {
    const x = level.apply(f)
    level.learn(k % 3 === 2 ? [prob] : [], hold)
    return x
  })
}

const db = frames => LiveGate.levelDb(Int16Array.from(frames.flatMap(f => [...f])))

test('a distant voice is brought to the target within half a second, a near one is left alone', () => {
  const far = new LiveLevel()
  const out = run(far, tone(-52, 2000), 0.95)
  assert.ok(Math.abs(db(out.slice(50)) - -26) < 1.5, `far voice at ${db(out.slice(50))}`)
  const near = new LiveLevel()
  const loud = run(near, tone(-20, 2000), 0.95)
  assert.ok(Math.abs(db(loud.slice(50)) - -20) < 1, 'nothing is made quieter')
  assert.ok(near.gainDb < 0.5)
})

test('never more than the pack allows, and never over the ceiling', () => {
  const l = new LiveLevel({ maxGainDb: 30 })
  run(l, tone(-75, 3000), 0.95)
  assert.ok(l.gainDb <= 30 + 1e-9)
  const close = run(l, tone(-6, 100), 0.95)             // he comes close while the gain is at its highest
  for (const f of close) for (const v of f) assert.ok(Math.abs(v) <= 32768 * 10 ** (-1 / 20) + 1, `clipped at ${v}`)
  assert.ok(l.gainDb < 6)
})

test('the room is not learned: hours of noise leave the gain as it was', () => {
  const l = new LiveLevel()
  run(l, tone(-40, 1000), 0.95)
  const before = l.speechDb
  run(l, tone(-62, 20000), 0.05)
  assert.equal(l.speechDb, before)
})

test("Nandi's own voice in the microphone is not learned", () => {
  const l = new LiveLevel()
  run(l, tone(-36, 1000), 0.95)
  const before = l.speechDb
  run(l, tone(-60, 2000), 0.95, true)
  assert.equal(l.speechDb, before)
})

test('a new stretch from another place is learned at once, words inside a stretch slowly', () => {
  const l = new LiveLevel()
  run(l, tone(-30, 2000), 0.95)
  run(l, tone(-65, 2000), 0.02)                          // he walks away, quiet for 2 s
  run(l, tone(-50, 300), 0.95)
  assert.ok(l.speechDb < -44, `after 0.3 s from across the room: ${l.speechDb}`)
  const in1 = l.speechDb
  run(l, tone(-35, 60), 0.95)                            // one loud syllable does not swing it
  assert.ok(l.speechDb - in1 < 6)
})

test('the constant offset of a webcam is no sound', () => {
  const l = new LiveLevel()
  const out = run(l, tone(-60, 500, { offset: 400 }), 0.02)
  assert.ok(LiveGate.levelDb(tone(-60, 10, { offset: 400 })[0]) > -40)     // raw, it reads as a loud room
  assert.ok(db(out.slice(10)) - l.gainDb < -57, `cleaned: ${db(out.slice(10)) - l.gainDb}`)
  assert.equal(Math.round(new HighPass(80, RATE).run(new Int16Array(160).fill(300))[0]), 0)
})

test('the frame as the device sent it stays with the levelled one', () => {
  const l = new LiveLevel()
  const [f] = tone(-45, 10)
  const x = l.apply(f)
  assert.equal(x.raw, f)
  assert.notEqual(x, f)
  assert.equal(x.length, f.length)
  assert.equal(typeof x.gainDb, 'number')
})

test('"hey Nandi" in the kept audio sets the level before the first sentence', () => {
  const l = new LiveLevel()
  const kept = [...tone(-66, 1200), ...tone(-50, 800, { hz: 220 })]
  assert.equal(l.prime(kept), true)
  assert.ok(Math.abs(l.speechDb - -50) < 2, `primed at ${l.speechDb}`)
  const first = run(l, tone(-50, 200), 0.95)
  assert.ok(Math.abs(db(first) - -26) < 3, `the first word at ${db(first)}`)
  assert.equal(new LiveLevel().prime(tone(-60, 2000)), false, 'a button in a quiet room: nothing stands out')
  assert.equal(new LiveLevel().prime([]), false)
})
