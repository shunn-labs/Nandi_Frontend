// The agent's tests/test_gate.py, via Kotlin LiveGateTest.kt: the speech gate.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LiveGate } from './gate.js'
import { pack } from './test/testRig.js'

/** One probability per 32 ms window from a script (default 0). */
class ScriptVad {
  constructor() {
    this.p = 0
    this.n = 0
  }

  feed(frame) {
    this.n += frame.length
    const out = []
    while (this.n >= 512) {
      this.n -= 512
      out.push(this.p)
    }
    return Float32Array.from(out)
  }

  reset() {}
}

/** 10 ms of a 300 Hz tone at `db` dBFS (Kotlin: toInt() then toShort(), which Int16Array's wrap-around matches). */
function frame(db) {
  const amp = 32768 * 10 ** (db / 20) * Math.sqrt(2)
  return Int16Array.from({ length: 160 }, (_, i) => Math.trunc(amp * Math.sin(2 * Math.PI * 300 * i / 16000)))
}

function gate(vad, clock = { t: 0 }) {
  return new LiveGate({ vad, prerollMs: pack.timing.prerollMs, hangMs: pack.timing.hangMs, echoTailS: pack.timing.echoTailS,
    clock: () => clock.t })
}

function run(g, vad, p, db, n) {
  vad.p = p
  return Array.from({ length: n }, () => g.feed(frame(db)))
}

test('while_nandi_talks_a_louder_volume_does_not_let_its_echo_through', () => {      // spec L-028
  for (const gainDb of [0, 14]) {
    const vad = new ScriptVad()
    const clock = { t: 0 }
    const g = gate(vad, clock)
    run(g, vad, 0.05, -70, 100)
    g.setBotActive(true)
    g.gainDb = gainDb
    // its echo reaches the microphone at -54 dBFS: under the limit, with 14 dB added still under it
    assert.ok(!run(g, vad, 0.95, -54 + gainDb, 40).some(o => o.start), `+${gainDb} dB`)
    assert.ok(run(g, vad, 0.95, -44 + gainDb, 40).some(o => o.start), 'he talks over it, as loud as today')
    g.setBotActive(false)
  }
  const vad = new ScriptVad()
  const g = gate(vad)
  g.gainDb = 14
  run(g, vad, 0.05, -70, 100)
  assert.ok(run(g, vad, 0.95, -40, 40).some(o => o.start), 'when it is quiet, the louder voice counts')
})

test('silence_never_opens', () => {
  const vad = new ScriptVad()
  const g = gate(vad)
  const outs = run(g, vad, 0.05, -70, 300)
  assert.ok(!outs.some(o => o.start))
  assert.equal(outs.reduce((n, o) => n + o.frames.length, 0), 0)  // nothing sent anywhere
})

test('speech_opens_with_preroll_and_closes_after_hang', () => {
  const vad = new ScriptVad()
  const g = gate(vad)
  run(g, vad, 0.05, -70, 100)                                     // learn the noise floor
  let outs = run(g, vad, 0.95, -25, 40)
  const starts = outs.filter(o => o.start)
  assert.equal(starts.length, 1)
  assert.ok(starts[0].frames.length > 1)                          // pre-roll goes first
  assert.ok(starts[0].frames.length <= pack.timing.prerollMs / 10 + 1)
  assert.ok(outs.some(o => o.talking === true))
  outs = run(g, vad, 0.05, -70, 120)                              // 1.2 s quiet
  assert.equal(outs.filter(o => o.end).length, 1)
  assert.ok(outs.some(o => o.talking === false))
})

test('quiet_noise_that_looks_like_speech_is_ignored', () => {
  const vad = new ScriptVad()
  const g = gate(vad)
  run(g, vad, 0.05, -45, 1000)                                    // 10 s of a noisy room at -45 dBFS
  const outs = run(g, vad, 0.95, -44, 60)                         // "speech" barely above the floor
  assert.ok(!outs.some(o => o.start))
})

test('barge_needs_sustained_speech_while_nandi_talks', () => {
  const vad = new ScriptVad()
  const clock = { t: 0 }
  const g = gate(vad, clock)
  run(g, vad, 0.05, -70, 100)
  g.setBotActive(true)
  run(g, vad, 0.05, -50, 50)                                      // Nandi's leftover echo, learned as echo floor
  let outs = run(g, vad, 0.95, -48, 30)                           // quiet "speech" near the echo level → nothing
  assert.ok(!outs.some(o => o.barge))
  outs = run(g, vad, 0.95, -20, 30)                               // you, clearly louder
  assert.equal(outs.filter(o => o.barge).length, 1)
})

test('mute_sends_nothing_and_closes', () => {
  const vad = new ScriptVad()
  const g = gate(vad)
  run(g, vad, 0.05, -70, 100)
  run(g, vad, 0.95, -25, 30)
  assert.ok(g.isOpen)
  g.muted = true
  const out = g.feed(frame(-25))
  assert.ok(out.end && out.frames.length === 0)
  const outs = run(g, vad, 0.95, -25, 50)
  assert.ok(!outs.some(o => o.frames.length > 0))
})

test('dictation_hang_is_longer', () => {
  const vad = new ScriptVad()
  const g = gate(vad)
  run(g, vad, 0.05, -70, 100)
  g.setHang(pack.timing.hangDictationMs)
  run(g, vad, 0.95, -25, 30)
  let outs = run(g, vad, 0.05, -70, 90)                           // 0.9 s pause: still open while dictating
  assert.ok(!outs.some(o => o.end))
  outs = run(g, vad, 0.05, -70, 60)
  assert.ok(outs.some(o => o.end))
})

test('silence_is_minus_90_like_the_python', () => {
  assert.equal(LiveGate.levelDb(new Int16Array(160)), -90)
  assert.ok(Math.abs(LiveGate.levelDb(frame(-3)) - -3) <= 0.2)
})
