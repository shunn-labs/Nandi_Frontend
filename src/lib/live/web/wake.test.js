// "hey Nandi" while Live sleeps (wake.js): 10 ms frames → dithered 80 ms chunks → one model run at a time,
// a wake reported once, a fresh start after each sleep, a cap on the backlog; then the real model in Node
// on the phone's Kokoro clips (test/fixtures/SOURCE.md), checked against the Pi client's Python scores.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deferred } from '../scheduler.js'
import { DITHER_LSB, LiveWakeWord, MAX_BACKLOG, loadLiveWakeWord } from './wake.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..', '..', '..')
const FIX = path.join(here, 'test', 'fixtures')
const MODEL_DIR = path.join(root, 'public', 'wakeword', 'hey_nandi-2026-11-26') + path.sep

/** A detector that scores chunk i with score(i); hold = a deferred the runs wait on (a slow machine). */
class FakeDetector {
  constructor(score = () => 0.01) {
    this.score = score
    this.opts = { threshold: 0.95 }
    this.chunks = []
    this.thresholds = []
    this.resets = 0
    this.hold = null
    this.released = 0
    const session = { release: () => { this.released++ } }
    this.mel = session
    this.emb = session
    this.clf = session
  }

  async process(chunk) {
    this.chunks.push(Int16Array.from(chunk))
    this.thresholds.push(this.opts.threshold)
    if (this.hold) await this.hold.promise
    const s = this.score(this.chunks.length - 1)
    return [{ score: s, wake: s >= this.opts.threshold }]
  }

  reset() { this.resets++ }
}

const flat = (v = 100) => new Int16Array(160).fill(v)
const turn = () => new Promise(r => setImmediate(r))

test('eight 10 ms frames make one 80 ms chunk, dithered by at most 3 steps', async () => {
  assert.equal(DITHER_LSB, 3)
  let r = 0.9999
  const d = new FakeDetector()
  const w = new LiveWakeWord(d, { random: () => r })
  for (let i = 0; i < 8; i++) w.feed(flat(100))
  r = 0
  for (let i = 0; i < 8; i++) w.feed(flat(100))
  r = 0.9999
  w.feed(flat(32767))                                             // a part chunk waits for the rest
  await w.idle()
  assert.equal(d.chunks.length, 2)
  assert.ok(d.chunks[0].every(x => x === 103), 'up by 3')
  assert.ok(d.chunks[1].every(x => x === 97), 'down by 3')
  for (let i = 0; i < 7; i++) w.feed(flat(32767))
  await w.idle()
  assert.ok(d.chunks[2].every(x => x === 32767), 'never past full scale')
  const exact = new LiveWakeWord(new FakeDetector(), { dither: 0 })
  for (let i = 0; i < 8; i++) exact.feed(flat(-5))
  await exact.idle()
  assert.ok(exact.detector.chunks[0].every(x => x === -5))
})

test('a wake is reported once, by the next frame after its chunk has run', async () => {
  const d = new FakeDetector(i => (i === 0 ? 0.97 : 0.01))
  const w = new LiveWakeWord(d, { dither: 0 })
  const got = []
  for (let i = 0; i < 8; i++) got.push(w.feed(flat()))
  assert.deepEqual(got, new Array(8).fill(null))                  // the run has not finished yet
  await w.idle()
  assert.equal(w.feed(flat()), 0.97)
  assert.equal(w.feed(flat()), null)
  assert.equal(w.top, 0.97)
  assert.equal(w.runs, 1)
})

test('reset (back to sleep): runs from before are dropped and the detector starts fresh before the next one', async () => {
  const d = new FakeDetector(() => 0.99)
  const w = new LiveWakeWord(d, { dither: 0 })
  d.hold = deferred()
  for (let i = 0; i < 8; i++) w.feed(flat())
  await turn()                                                    // chunk 0 is running
  for (let i = 0; i < 8; i++) w.feed(flat())                      // chunk 1 waits
  w.reset()
  d.hold.complete()
  d.hold = null
  await w.idle()
  assert.equal(d.chunks.length, 1, 'the waiting chunk never ran')
  assert.equal(w.feed(flat()), null, 'its wake is dropped')
  assert.equal(d.resets, 0)
  for (let i = 0; i < 8; i++) w.feed(flat())
  await w.idle()
  assert.equal(d.resets, 1)
  assert.equal(d.chunks.length, 2)
  assert.equal(d.chunks[1].length, 1280, 'a whole chunk: the part from before the reset was dropped')
  assert.equal(w.feed(flat()), 0.99)
})

test(`a slow machine: at most ${MAX_BACKLOG} chunks wait for the models, the rest are dropped`, async () => {
  const d = new FakeDetector()
  const w = new LiveWakeWord(d, { dither: 0 })
  d.hold = deferred()
  for (let i = 0; i < 8 * 10; i++) w.feed(flat())
  assert.equal(w.dropped, 10 - MAX_BACKLOG)
  d.hold.complete()
  d.hold = null
  await w.idle()
  assert.equal(w.runs, MAX_BACKLOG)
  for (let i = 0; i < 8; i++) w.feed(flat())
  await w.idle()
  assert.equal(w.runs, MAX_BACKLOG + 1, 'room again once they caught up')
})

test("the threshold is read before every run (Settings apply at once); null is the model's own", async () => {
  const d = new FakeDetector()
  let t = 0.9
  const w = new LiveWakeWord(d, { dither: 0, threshold: () => t })
  for (let i = 0; i < 8; i++) w.feed(flat())
  await w.idle()
  t = null
  for (let i = 0; i < 8; i++) w.feed(flat())
  await w.idle()
  assert.deepEqual(d.thresholds, [0.9, 0.95])
})

test('close: nothing more runs or is reported, and the models are released', async () => {
  const d = new FakeDetector(() => 0.99)
  const w = new LiveWakeWord(d, { dither: 0 })
  d.hold = deferred()
  for (let i = 0; i < 8; i++) w.feed(flat())
  await turn()                                                    // its chunk is running
  w.close()
  d.hold.complete()
  await w.idle()
  assert.equal(w.feed(flat()), null)
  assert.equal(d.released, 3)
  for (let i = 0; i < 16; i++) assert.equal(w.feed(flat()), null)
  await w.idle()
  assert.equal(d.chunks.length, 1)
})

test('loading: a missing model file says so', async () => {
  const fetch = async url => ({ ok: !url.endsWith('hey_nandi.onnx'), status: 404, arrayBuffer: async () => new ArrayBuffer(4) })
  await assert.rejects(loadLiveWakeWord({ loadOrt: async () => ({}), modelDir: '/wakeword/x/', fetch }),
    { message: 'the wake word model did not load (hey_nandi.onnx: HTTP 404)' })
})

// ── the real model, in Node (onnxruntime-web WebAssembly, as vad.test.js) ──
function raw(name) {
  const b = fs.readFileSync(path.join(FIX, name))
  return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
}

const fileFetch = async (p) => {
  const b = fs.readFileSync(p)
  return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }
}

/** The real wake word, its buffers starting from seed_noise.raw (the reference's noise), as the phone's test. */
async function realWakeWord(opts) {
  const ort = await import(pathToFileURL(path.join(root, 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')).href)
  ort.env.wasm.numThreads = 1
  const meta = JSON.parse(fs.readFileSync(path.join(MODEL_DIR, 'hey_nandi.json'), 'utf8'))
  const seed = raw('seed_noise.raw')
  let i = 0
  const real = Math.random
  Math.random = () => (seed[i++ % seed.length] + 1000.5) / 2000     // oww.js: floor(random * 2000) - 1000 → the seed sample
  try {
    return await loadLiveWakeWord({ loadOrt: async () => ort, modelDir: MODEL_DIR, meta, fetch: fileFetch, ...opts })
  } finally {
    Math.random = real
  }
}

/** A padded clip in 10 ms frames, as the mic gives them: [score of every 80 ms chunk], and the wakes reported. */
async function scoresOf(w, pcm) {
  const scores = []
  w.onScore = s => scores.push(s)
  const wakes = []
  w.reset()
  for (let i = 0; i + 160 <= pcm.length; i += 160) {
    const s = w.feed(pcm.subarray(i, i + 160))
    if (s != null) wakes.push(s)
    await w.idle()                                                // real time is slower than the models
  }
  const s = w.feed(new Int16Array(160))
  if (s != null) wakes.push(s)
  return { scores, wakes }
}

test('the real model scores like the Pi client on the Kokoro clips (no dither): "hey Nandi" wakes, other speech and noise do not', async () => {
  const expected = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'))
  const w = await realWakeWord({ dither: 0, threshold: 0.95 })
  let worst = 0
  for (const name of ['hey_nandi_kokoro', 'not_wake_kokoro', 'noise']) {
    const { scores, wakes } = await scoresOf(w, raw(`${name}_padded.raw`))
    const want = expected[`${name}.wav`].exact
    assert.equal(scores.length, want.length, `${name}: chunk count`)
    for (let k = 0; k < want.length; k++) {
      const diff = Math.abs(scores[k] - want[k])
      worst = Math.max(worst, diff)
      assert.ok(diff < 1e-3, `${name} chunk ${k}: ${scores[k]} vs ${want[k]}`)
    }
    if (name === 'hey_nandi_kokoro') {
      assert.ok(Math.max(...scores) >= 0.95)
      assert.equal(wakes.length, 1, 'one wake, reported once')
    } else {
      assert.ok(Math.max(...scores) < 0.5, `${name}: ${Math.max(...scores)}`)
      assert.equal(wakes.length, 0)
    }
  }
  console.log(`wake word: worst difference from the Python scores ${worst.toExponential(2)}`)
  w.close()
})

test('the real model with the dither Live uses: the same answers', async () => {
  const w = await realWakeWord({ threshold: 0.95 })
  const yes = await scoresOf(w, raw('hey_nandi_kokoro_padded.raw'))
  const no = await scoresOf(w, raw('not_wake_kokoro_padded.raw'))
  const noise = await scoresOf(w, raw('noise_padded.raw'))
  console.log(`wake word (dithered): hey_nandi max=${Math.max(...yes.scores).toFixed(4)}, not_wake max=${Math.max(...no.scores).toFixed(4)}, ` +
    `noise max=${Math.max(...noise.scores).toFixed(4)}`)
  assert.equal(yes.wakes.length, 1)
  assert.equal(no.wakes.length, 0)
  assert.equal(noise.wakes.length, 0)
  assert.ok(Math.max(...no.scores) < 0.5 && Math.max(...noise.scores) < 0.5)
  w.close()
})
