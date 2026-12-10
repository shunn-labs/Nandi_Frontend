// Silero VAD in the page (the app's SileroVad.kt): windows, context, state, the quiet reset, and the real model.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { CONTEXT, RESET_AFTER, SileroVad, WINDOW, loadSileroVad, syncVad } from './vad.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

class Tensor {
  constructor(type, data, dims) {
    this.type = type
    this.data = data
    this.dims = dims
  }
}

/** A model that answers probs[i] for the i-th window (the last one after that) and stamps its state. */
function fakeSession(probs = [0.01]) {
  const runs = []
  return {
    runs,
    inputNames: ['input', 'state', 'sr'],
    outputNames: ['output', 'stateN'],
    released: 0,
    async run(feeds) {
      runs.push({ input: Float32Array.from(feeds.input.data), inputDims: feeds.input.dims, state: Float32Array.from(feeds.state.data),
        stateDims: feeds.state.dims, sr: feeds.sr })
      const p = probs[Math.min(runs.length - 1, probs.length - 1)]
      return { output: new Tensor('float32', Float32Array.of(p), [1, 1]), stateN: new Tensor('float32', new Float32Array(256).fill(runs.length), [2, 1, 128]) }
    },
    release() { this.released++; return Promise.resolve() },
  }
}

function ramp(n, from = 0) {
  return Int16Array.from({ length: n }, (_, i) => from + i)
}

test('10 ms frames in, one probability per 512-sample window', async () => {
  const session = fakeSession([0.2, 0.7, 0.9])
  const vad = new SileroVad({ ort: { Tensor }, session })
  const out = []
  for (let i = 0; i < 16; i++) out.push(await vad.process(ramp(160, i * 160)))
  // windows end at samples 512, 1024, 1536, 2048, 2560: inside frames 3, 6, 9, 12, 15
  assert.deepEqual(out.map(p => p.length), [0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])
  assert.deepEqual(out.flat(), [0.2, 0.7, 0.9, 0.9, 0.9].map(Math.fround))
  assert.equal(session.runs.length, 5)
})

test('each window: [1, 576] = 64 samples of context + 512 new ones (÷ 32768), state [2, 1, 128], sr 16000 as int64', async () => {
  const session = fakeSession([0.5])
  const vad = new SileroVad({ ort: { Tensor }, session })
  await vad.process(ramp(1024))
  const [a, b] = session.runs
  assert.deepEqual(a.inputDims, [1, CONTEXT + WINDOW])
  assert.deepEqual(a.stateDims, [2, 1, 128])
  assert.deepEqual([a.sr.type, [...a.sr.data], a.sr.dims], ['int64', [16000n], []])
  assert.deepEqual([...a.input.slice(0, CONTEXT)], new Array(CONTEXT).fill(0), 'no context before the first window')
  assert.equal(a.input[CONTEXT], 0)
  assert.equal(a.input[CONTEXT + 511], Math.fround(511 / 32768))
  assert.deepEqual([...a.state], new Array(256).fill(0))
  assert.deepEqual([...b.input.slice(0, CONTEXT)], [...a.input.slice(-CONTEXT)], 'the last 64 samples carry over')
  assert.equal(b.input[CONTEXT], Math.fround(512 / 32768))
  assert.deepEqual([...b.state], new Array(256).fill(1), 'the state the model returned goes back in')
})

test('after 156 quiet windows (5 s, p < 0.15) the state and context start over; speech resets the count', async () => {
  assert.equal(RESET_AFTER, 156)
  const probs = new Array(200).fill(0.1)
  probs[100] = 0.15                                              // not quiet: the count starts again after it
  const session = fakeSession(probs)
  const vad = new SileroVad({ ort: { Tensor }, session })
  const loud = Int16Array.from({ length: WINDOW }, () => 1000)
  for (let w = 0; w < 260; w++) await vad.process(loud)
  const zeroState = (r) => r.state.every(v => v === 0)
  const zeroContext = (r) => r.input.slice(0, CONTEXT).every(v => v === 0)
  const resets = session.runs.map((r, i) => (i > 0 && zeroState(r) && zeroContext(r) ? i : -1)).filter(i => i >= 0)
  assert.deepEqual(resets, [101 + 156], 'one reset: 156 quiet windows after the window at 100')
})

test('reset() forgets state and context; close() releases the model', async () => {
  const session = fakeSession([0.9])
  const vad = new SileroVad({ ort: { Tensor }, session })
  await vad.process(ramp(512, 100))
  vad.reset()
  await vad.process(ramp(512))
  assert.ok(session.runs[1].state.every(v => v === 0))
  assert.ok(session.runs[1].input.slice(0, CONTEXT).every(v => v === 0))
  vad.close()
  assert.equal(session.released, 1)
  const broken = new SileroVad({ ort: { Tensor }, session: { ...fakeSession(), release() { throw new Error('gone') } } })
  assert.doesNotThrow(() => broken.close())
})

test('syncVad: the gate gets exactly the probabilities set for its frame, once', () => {
  let resets = 0
  const v = syncVad({ reset: () => resets++ })
  assert.deepEqual(v.feed(new Int16Array(160)), [])
  v.set([0.4, 0.6])
  assert.deepEqual(v.feed(new Int16Array(160)), [0.4, 0.6])
  assert.deepEqual(v.feed(new Int16Array(160)), [])
  v.reset()
  assert.equal(resets, 1)
})

test('loading: the model bytes go to an InferenceSession on WebAssembly; a failed download says so', async () => {
  const created = []
  const ort = { Tensor, InferenceSession: { create: async (bytes, opts) => { created.push([bytes, opts]); return fakeSession() } } }
  const fetch = async (url) => ({ ok: true, status: 200, url, arrayBuffer: async () => Uint8Array.of(1, 2, 3).buffer })
  const vad = await loadSileroVad({ loadOrt: async () => ort, modelUrl: '/live/silero_vad.onnx', fetch })
  assert.ok(vad instanceof SileroVad)
  assert.deepEqual([...created[0][0]], [1, 2, 3])
  assert.deepEqual(created[0][1], { executionProviders: ['wasm'] })
  const missing = async () => ({ ok: false, status: 404 })
  await assert.rejects(loadSileroVad({ loadOrt: async () => ort, modelUrl: '/x', fetch: missing }),
    { message: 'the speech detector model did not load (HTTP 404)' })
})

test('the real model (public/live/silero_vad.onnx) on onnxruntime-web WebAssembly: quiet is quiet, a voice-like sound is speech', async () => {
  // Node can't import 'onnxruntime-web' by name (its package exports have no Node entry), so by path.
  const ort = await import(pathToFileURL(path.join(root, 'node_modules/onnxruntime-web/dist/ort.wasm.min.mjs')).href)
  ort.env.wasm.numThreads = 1
  const bytes = new Uint8Array(fs.readFileSync(path.join(root, 'public/live/silero_vad.onnx')))
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
  assert.deepEqual(session.inputNames, ['input', 'state', 'sr'])
  assert.deepEqual(session.outputNames, ['output', 'stateN'])
  const vad = new SileroVad({ ort, session })

  const quiet = []
  for (let i = 0; i < 100; i++) quiet.push(...await vad.process(new Int16Array(160)))
  assert.equal(quiet.length, 31)
  assert.ok(Math.max(...quiet) < 0.1, `quiet: ${Math.max(...quiet)}`)

  // 2 s of a buzzing "voice": 140 Hz ± 20 Hz vibrato, 10 harmonics, a 3 Hz syllable envelope
  const voiced = new Int16Array(32000)
  let phase = 0
  for (let n = 0; n < voiced.length; n++) {
    const t = n / 16000
    phase += 2 * Math.PI * (140 + 20 * Math.sin(2 * Math.PI * 5 * t)) / 16000
    let s = 0
    for (let h = 1; h <= 10; h++) s += Math.sin(h * phase) / h
    voiced[n] = Math.round(6000 * s * (0.5 + 0.5 * Math.sin(2 * Math.PI * 3 * t)))
  }
  const heard = []
  for (let i = 0; i < voiced.length; i += 160) heard.push(...await vad.process(voiced.subarray(i, i + 160)))
  assert.ok(Math.max(...heard) > 0.5, `voice-like: ${Math.max(...heard)}`)
  vad.close()
})
