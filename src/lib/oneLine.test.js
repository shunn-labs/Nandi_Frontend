// Tests for oneLine.js: his next sentence from this page's mic, found with Live's own speech gate.
// The mic, the speech detector and the voice server are fakes; the gate is the real one. Run with
// `npm test` (node --test, no browser). endpoints.js reads Vite's import.meta.env, which plain Node
// does not have, so it is swapped for a small stand-in here.

import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

const STUB = 'export const AUDIO_BASE = "https://voice.example"; export const API_BASE = "https://brain.example"'
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === './endpoints.js') return { url: 'stub:endpoints', shortCircuit: true }
    return next(specifier, context)
  }
  export async function load(url, context, next) {
    if (url === 'stub:endpoints') return { format: 'module', source: ${JSON.stringify(STUB)}, shortCircuit: true }
    return next(url, context)
  }
`)}`)
const { createEars } = await import('./oneLine.js')

const realWarn = console.warn
console.warn = () => {}
test.after(() => { console.warn = realWarn })

const LOUD = 3000                       // about -21 dBFS
const settle = async () => { for (let i = 0; i < 400; i++) await null; await new Promise(r => setImmediate(r)); for (let i = 0; i < 50; i++) await null }

/** Silero's stand-in: one probability per 32 ms window, high when the window is loud. */
class FakeVad {
  constructor() { this.n = 0; this.peak = 0; this.resets = 0 }
  reset() { this.resets++ }
  async process(frame) {
    const out = []
    for (const x of frame) {
      this.peak = Math.max(this.peak, Math.abs(x))
      if (++this.n === 512) { out.push(this.peak > 1000 ? 0.95 : 0.02); this.n = 0; this.peak = 0 }
    }
    return out
  }
}

function rig({ mic: micFails = null, vad: vadFails = null, hear = async () => ({ text: 'haan bhej do', lang: 'hi', voice: { verdict: 'owner', score: 0.7 } }) } = {}) {
  const env = { clock: 10000, deaf: false, timers: new Map(), nextTimer: 1, hear }
  const mic = { opens: 0, stops: 0, onFrames: null, onEnded: null }
  const clips = []
  const log = []
  const ears = createEars({
    openMic: async ({ onFrames, onEnded }) => {
      mic.opens++
      if (micFails) throw Object.assign(new Error('no'), { name: micFails })
      Object.assign(mic, { onFrames, onEnded })
      return { label: 'Logitech C270', stop: () => { mic.stops++ } }
    },
    loadVad: async () => { if (vadFails) throw new Error(vadFails); return new FakeVad() },
    hearLine: async (blob, opts) => { clips.push({ ms: Math.round((blob.size - 44) / 32), ...opts }); return env.hear(clips.length) },
    deaf: () => env.deaf,
    timers: {
      setTimeout: (fn, ms) => { const id = env.nextTimer++; env.timers.set(id, { fn, at: env.clock + ms }); return id },
      clearTimeout: (id) => { env.timers.delete(id) },
    },
    now: () => env.clock,
  })
  const on = {
    onHearing: (x) => log.push(x ? 'hearing' : 'quiet'),
    onWords: (text) => log.push(text),
    onOther: () => log.push('other'),
    onEnded: (why) => log.push(`ended:${why}`),
  }
  /** `ms` of sound (loud) or silence, in 100 ms batches as the mic gives them. */
  const feed = async (ms, loud = false) => {
    for (let i = 0; i < ms / 100; i++) {
      env.clock += 100
      mic.onFrames(Array.from({ length: 10 }, () => new Int16Array(160).fill(loud ? LOUD : 3)))
      await settle()
    }
  }
  return { ears, env, mic, clips, log, on, feed, settle }
}

test('a sentence: found, sent once with half a second before it, and its words come back', async () => {
  const r = rig()
  r.ears.open()
  await settle()
  await r.feed(1000)
  r.ears.listen(20, { ...r.on, quietMs: 200 })
  await settle()
  await r.feed(600)
  await r.feed(700, true)
  await r.feed(1200)
  assert.deepEqual(r.log, ['hearing', 'quiet', 'haan bhej do'])
  assert.equal(r.clips.length, 1)
  assert.equal(r.clips[0].micLabel, 'Logitech C270')
  assert.ok(r.clips[0].ms >= 700 + 500 + 700 && r.clips[0].ms <= 700 + 600 + 900, `the whole of it (${r.clips[0].ms} ms)`)
  assert.equal(r.mic.stops, 0, 'the mic stays open: he may say more')
  r.ears.close()
  assert.equal(r.mic.stops, 1)
})

test('silence costs nothing: time up, and nothing was sent', async () => {
  const r = rig()
  r.ears.listen(5, r.on)
  await settle()
  await r.feed(5200)
  assert.deepEqual(r.log, ['ended:time'])
  assert.equal(r.clips.length, 0)
  assert.equal(r.env.timers.size, 0)
})

test('the question itself is not his answer', async () => {
  const r = rig()
  r.ears.open()
  await settle()
  await r.feed(1500, true)                            // her voice in the room, over before the listening starts
  await r.feed(200)
  r.ears.listen(5, { ...r.on, quietMs: 200 })
  await settle()
  await r.feed(1500)
  assert.equal(r.clips.length, 0)
  assert.deepEqual(r.log, ['hearing', 'quiet'])
})

test('an answer that begins over her last word counts, and is sent whole', async () => {
  const r = rig()
  r.ears.open()
  await settle()
  await r.feed(500)
  await r.feed(400, true)                             // he starts while she is still speaking
  r.ears.listen(5, { ...r.on, quietMs: 0 })
  await settle()
  await r.feed(500, true)
  await r.feed(1000)
  assert.deepEqual(r.log, ['hearing', 'quiet', 'haan bhej do'])
  assert.ok(r.clips[0].ms >= 1300, `from its first word (${r.clips[0].ms} ms)`)
})

test('a quick yes right after her last word is not lost', async () => {
  const r = rig()
  r.ears.open()
  await settle()
  await r.feed(500)
  await r.feed(100)                                   // her last word is over; the line's own silence follows
  await r.feed(300, true)                             // "haan", before the player says that the line is over
  r.ears.listen(5, { ...r.on, quietMs: 400 })
  await settle()
  await r.feed(1000)
  assert.deepEqual(r.log, ['hearing', 'quiet', 'haan bhej do'])
})

test('two sentences: both, in order', async () => {
  const r = rig({ hear: async (n) => ({ text: `line ${n}` }) })
  r.ears.listen(20, r.on)
  await settle()
  for (let i = 0; i < 2; i++) { await r.feed(500, true); await r.feed(1000) }
  assert.deepEqual(r.log, ['hearing', 'quiet', 'line 1', 'hearing', 'quiet', 'line 2'])
})

test('a short pause is not the end of the sentence', async () => {
  const r = rig()
  r.ears.listen(20, r.on)
  await settle()
  await r.feed(400, true)
  await r.feed(500)
  await r.feed(400, true)
  await r.feed(1000)
  assert.equal(r.clips.length, 1)
})

test('time up while he is speaking: he may finish', async () => {
  const r = rig()
  r.ears.listen(2, r.on)
  await settle()
  await r.feed(1500)
  await r.feed(1500, true)
  assert.deepEqual(r.log, ['hearing'])
  await r.feed(1000)
  assert.deepEqual(r.log, ['hearing', 'quiet', 'haan bhej do', 'ended:time'])
})

test('…but a room that never falls silent does not keep it open for ever', async () => {
  const r = rig()
  r.ears.listen(2, r.on)
  await settle()
  await r.feed(28000, true)
  assert.equal(r.log.at(-1), 'ended:time')
  assert.equal(r.clips.length, 1)
})

test('somebody else, or no words in it: it goes on listening', async () => {
  const r = rig({
    hear: async (n) => {
      if (n === 1) throw Object.assign(new Error('not you'), { status: 403 })
      return { text: n === 2 ? ' … ' : 'yes' }
    },
  })
  r.ears.listen(20, r.on)
  await settle()
  for (let i = 0; i < 3; i++) { await r.feed(500, true); await r.feed(1000) }
  assert.deepEqual(r.log.filter(x => x !== 'hearing' && x !== 'quiet'), ['other', 'yes'])
})

test('while another line of hers plays, nothing counts', async () => {
  const r = rig()
  r.ears.listen(20, r.on)
  await settle()
  r.env.deaf = true
  await r.feed(800, true)
  r.env.deaf = false
  await r.feed(1000)
  assert.equal(r.clips.length, 0, 'her "Okay, opening it" is not his okay')
  await r.feed(500, true)
  await r.feed(1000)
  assert.equal(r.clips.length, 1)
})

test('the transcriber is down: over, and told so', async () => {
  const r = rig({ hear: async () => { throw Object.assign(new Error('down'), { status: 503 }) } })
  r.ears.listen(20, r.on)
  await settle()
  await r.feed(500, true)
  await r.feed(1000)
  assert.equal(r.log.at(-1), 'ended:failed')
})

test('no microphone, or no detector: told so, and nothing stays open', async () => {
  const r = rig({ mic: 'NotAllowedError' })
  r.ears.open()
  r.ears.listen(20, r.on)
  await settle()
  assert.deepEqual(r.log, ['ended:no_mic'])

  const q = rig({ vad: 'HTTP 404' })
  q.ears.listen(20, q.on)
  await settle()
  assert.deepEqual(q.log, ['ended:failed'])
  assert.equal(q.mic.stops, 1)
})

test('the microphone is unplugged meanwhile', async () => {
  const r = rig()
  r.ears.listen(20, r.on)
  await settle()
  r.mic.onEnded()
  assert.deepEqual(r.log, ['ended:no_mic'])
  r.ears.listen(20, r.on)                             // the next card opens it anew
  await settle()
  assert.equal(r.mic.opens, 2)
})

test('stopped: a transcript that comes late is not told', async () => {
  let answer
  const r = rig({ hear: () => new Promise(resolve => { answer = resolve }) })
  const w = r.ears.listen(20, r.on)
  await settle()
  await r.feed(500, true)
  await r.feed(1000)
  w.stop()
  r.ears.close()
  answer({ text: 'yes' })
  await settle()
  assert.deepEqual(r.log, ['hearing', 'quiet'])
  assert.equal(r.mic.stops, 1)
})

test('closed while the mic was still opening: it does not stay open', async () => {
  const r = rig()
  r.ears.open()
  r.ears.close()
  await settle()
  assert.equal(r.mic.stops, 1)
})

test('a mic that sends nothing: over in the end', async () => {
  const r = rig()
  r.ears.listen(5, r.on)
  await settle()
  const [timer] = [...r.env.timers.values()]
  assert.ok(timer.at - r.env.clock >= 5000)
  timer.fn()
  assert.deepEqual(r.log, ['ended:time'])
})
