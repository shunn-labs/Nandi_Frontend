// Audio helpers, the lab's recording source, the speaker and the saved clips (no browser: fakes).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SavedClips } from './clipStore.js'
import { FRAME, cutFrames, floatToInt16, joinPcm, readWav, toInt16, writeWav } from './pcm.js'
import { SilentSpeaker, WebSpeaker } from './speaker.js'
import { openWavSource } from './wavSource.js'
import { FakeTimers, settle } from './test/fakes.js'

// ── pcm ─────────────────────────────────────────────────────────────────
test('float to PCM16, clipped', () => {
  assert.deepEqual([...floatToInt16(Float32Array.of(0, 0.5, -0.5, 1, -1, 2, -2))], [0, 16384, -16384, 32767, -32768, 32767, -32768])
  assert.equal(toInt16(1 / 32768), 1)
})

test('100 ms batches become fresh 10 ms frames; a part-frame waits for the next batch', () => {
  const a = Int16Array.from({ length: 250 }, (_, i) => i)
  const [f1, rest1] = cutFrames(a)
  assert.equal(f1.length, 1)
  assert.equal(f1[0].length, FRAME)
  assert.equal(rest1.length, 90)
  const [f2, rest2] = cutFrames(Int16Array.from({ length: 70 }, (_, i) => 250 + i), rest1)
  assert.equal(f2.length, 1)
  assert.equal(f2[0][0], 160)
  assert.equal(f2[0][159], 319)
  assert.equal(rest2.length, 0)
  assert.notEqual(f1[0].buffer, a.buffer, 'a fresh array: the gate keeps frames for its pre-roll')
  assert.deepEqual([...joinPcm([Int16Array.of(1, 2), Int16Array.of(3)])], [1, 2, 3])
})

test('WAV: written and read back; stereo is averaged; odd chunks are skipped; other formats refused', () => {
  const pcm = Int16Array.of(0, 1000, -1000, 32767, -32768)
  const back = readWav(writeWav(pcm, 16000))
  assert.equal(back.rate, 16000)
  assert.deepEqual([...back.pcm], [...pcm])

  // a stereo file with a LIST chunk of odd size before the data
  const frames = [[100, 301], [-7, 0], [-32768, -32767]]
  const list = new Uint8Array(8 + 3)
  list.set([...'LIST'].map(c => c.charCodeAt(0)), 0)
  new DataView(list.buffer).setInt32(4, 3, true)
  const data = new Uint8Array(8 + frames.length * 4)
  const dv = new DataView(data.buffer)
  data.set([...'data'].map(c => c.charCodeAt(0)), 0)
  dv.setInt32(4, frames.length * 4, true)
  frames.forEach(([l, r], i) => { dv.setInt16(8 + i * 4, l, true); dv.setInt16(10 + i * 4, r, true) })
  const head = writeWav(new Int16Array(0), 48000).slice(0, 36)
  const hv = new DataView(head.buffer)
  hv.setInt16(22, 2, true)                                        // two channels
  const file = joinBytes(head, list, new Uint8Array(1), data)    // the pad byte after the odd chunk
  const st = readWav(file)
  assert.equal(st.rate, 48000)
  assert.deepEqual([...st.pcm], [200, -3, -32767], 'Kotlin: (l + r) / 2, rounded toward zero')

  const eight = writeWav(new Int16Array(4))
  new DataView(eight.buffer).setInt16(34, 8, true)
  assert.throws(() => readWav(eight), /only 16-bit PCM WAV/)
  assert.throws(() => readWav(writeWav(new Int16Array(4)).slice(0, 36)), /no data chunk/)
})

function joinBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

// ── the lab's recording source ──────────────────────────────────────────
test('recordings in real time: 100 ms of frames per tick, silence between, a second of quiet after each', async () => {
  const timers = new FakeTimers()
  let ms = 1000
  const batches = []
  const src = openWavSource({ onFrames: f => batches.push(f), now: () => ms, setRepeat: timers.setRepeat, clearRepeat: timers.clearRepeat })
  assert.equal([...timers.repeats.values()][0].ms, 100)
  ms += 100
  timers.tick()
  assert.equal(batches.length, 1)
  assert.equal(batches[0].length, 10)
  assert.ok(batches[0].every(f => f.length === 160 && f.every(v => v === 0)), 'quiet room while nothing plays')

  const rec = Int16Array.from({ length: 400 }, () => 5000)       // 25 ms
  let done = false
  src.play(rec).then(() => { done = true })
  ms += 250                                                      // a late timer catches up
  timers.tick()
  const frames = batches[1]
  assert.equal(frames.length, 25)
  assert.ok(frames[0].every(v => v === 5000))
  assert.ok(frames[1].every(v => v === 5000))
  assert.deepEqual([...frames[2].slice(78, 82)], [5000, 5000, 0, 0], 'the recording ends inside frame 3')
  ms += 1000
  timers.tick()
  await settle(1)
  assert.equal(done, true, 'done once the recording and its second of silence are sent')
  const sent = batches.reduce((n, b) => n + b.length, 0)
  assert.equal(sent, 135)
  src.stop()
  assert.equal(timers.repeats.size, 0)
  await src.play(rec)                                            // after stop: resolves at once
})

test('stop() ends a recording that is still playing', async () => {
  const timers = new FakeTimers()
  const src = openWavSource({ onFrames: () => {}, now: () => 0, setRepeat: timers.setRepeat, clearRepeat: timers.clearRepeat })
  const p = src.play(new Int16Array(16000))
  src.stop()
  await p
})

// ── the speaker ─────────────────────────────────────────────────────────
class FakeAudioContext {
  constructor() {
    this.state = 'suspended'
    this.currentTime = 10
    this.destination = {}
    this.started = []
    this.resumeWorks = true
    this.closed = false
    FakeAudioContext.last = this
  }

  async resume() { if (this.resumeWorks) this.state = 'running' }
  async close() { this.closed = true }

  createBuffer(channels, length, rate) {
    const data = new Float32Array(length)
    return { channels, length, rate, getChannelData: () => data }
  }

  createBufferSource() {
    const ctx = this
    return {
      buffer: null,
      onended: null,
      stopped: false,
      connect() {},
      disconnect() {},
      start(at) { ctx.started.push({ src: this, at }) },
      stop() { this.stopped = true },
    }
  }

  /** Ends every started source that hasn't been stopped (the sound has played). */
  endAll() {
    for (const s of this.started) if (!s.src.stopped && s.src.onended) s.src.onended()
  }
}

async function* chunksOf(...lens) {
  for (const n of lens) yield new Int16Array(n).fill(16384)
}

test('the speaker plays chunks back to back at 24 kHz and resolves true when they have played', async () => {
  const sp = new WebSpeaker({ rate: 24000, AudioContext: FakeAudioContext, setTimer: () => 0 })
  await sp.ready()
  const ctx = FakeAudioContext.last
  const p = sp.play(chunksOf(2400, 4800))
  await settle(1)
  assert.deepEqual(ctx.started.map(s => +s.at.toFixed(3)), [10.05, 10.15], 'the second starts where the first ends')
  assert.equal(ctx.started[0].src.buffer.rate, 24000)
  assert.equal(ctx.started[0].src.buffer.getChannelData(0)[0], 0.5)
  let result = null
  p.then(v => { result = v })
  await settle(1)
  assert.equal(result, null, 'still playing')
  ctx.endAll()
  assert.equal(await p, true)
})

test('stop() cuts it off at once: play resolves false and the stream is closed (the TTS request ends)', async () => {
  const sp = new WebSpeaker({ rate: 24000, AudioContext: FakeAudioContext, setTimer: () => 0 })
  let returned = false
  const endless = {
    [Symbol.asyncIterator]() { return this },
    i: 0,
    next() { return this.i++ < 1 ? Promise.resolve({ done: false, value: new Int16Array(240) }) : new Promise(() => {}) },
    return() { returned = true; return Promise.resolve({ done: true }) },
  }
  const p = sp.play(endless)
  await settle(1)
  const ctx = FakeAudioContext.last
  sp.stop()
  assert.equal(await p, false)
  assert.equal(returned, true)
  assert.equal(ctx.started[0].src.stopped, true)

  const ctl = new AbortController()
  const q = sp.play(chunksOf(240), ctl.signal)
  ctl.abort()
  assert.equal(await q, false)
})

test('a failing stream rejects (the voice request failed); an empty one is done at once', async () => {
  const sp = new WebSpeaker({ rate: 24000, AudioContext: FakeAudioContext, setTimer: () => 0 })
  async function* failing() {
    yield new Int16Array(240)
    throw new Error('ElevenLabs voice HTTP 401: bad key')
  }
  await assert.rejects(sp.play(failing()), /HTTP 401/)
  assert.ok(FakeAudioContext.last.started.every(s => s.src.stopped), 'what was scheduled is flushed')
  assert.equal(await sp.play(chunksOf()), true)
})

test('no tap yet: ready() says the page may not play sound', async () => {
  const timers = new FakeTimers()
  class Blocked extends FakeAudioContext {
    constructor() { super(); this.resumeWorks = false }
    resume() { return new Promise(() => {}) }                    // Chrome leaves it pending
  }
  const sp = new WebSpeaker({ rate: 24000, AudioContext: Blocked, setTimer: timers.setTimer })
  const p = sp.ready()
  await settle(1)
  assert.equal([...timers.pending.values()][0].ms, 1500)
  timers.fire()
  await assert.rejects(p, /this page may not play sound yet: tap the page, then press Live again/)
  sp.close()
  assert.equal(FakeAudioContext.last.closed, true)
})

test('the silent speaker drains the stream and says it played', async () => {
  assert.equal(await new SilentSpeaker().play(chunksOf(10, 20)), true)
})

// ── saved clips ─────────────────────────────────────────────────────────
test('saved clips without IndexedDB: kept in memory only, nothing fails', async () => {
  const errors = []
  const clips = new SavedClips({ indexedDB: null, onError: e => errors.push(e) })
  assert.equal(await clips.load(), 0)
  clips.set('v/m/ack_0.pcm', Int16Array.of(1, 2))
  assert.deepEqual([...clips.get('v/m/ack_0.pcm')], [1, 2])
  const broken = new SavedClips({ indexedDB: { open() { throw new Error('blocked') } }, onError: e => errors.push(e.message) })
  assert.equal(await broken.load(), 0)
  assert.deepEqual(errors, ['blocked'])
})
