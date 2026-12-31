// ═══════════════════════════════════════════════════════════
//  fakes.js  –  the browser, faked, for the web adapters' tests (Node only)
//
//    FakeLocks     navigator.locks: request(name, {ifAvailable, signal}, cb)
//    FakeNet       fetch + WebSocket: ElevenLabs tokens and voice, Scribe
//                  sessions, Nandi's brain (/ws/chat, and over GET its quick
//                  actions and his word list). Records every request.
//    FakeClaude    an Anthropic client: messages.create(params, options)
//    fakeMic, fakeVad, fakeWake, FakeSpeaker, FakeTimers
//
//  No network, no keys, no browser: `npm test`.
// ═══════════════════════════════════════════════════════════

import { setImmediate as nextTurn } from 'node:timers/promises'
import { MemoryClipStore, textHashHex } from '../../voice.js'

export { MemoryStorage, pack } from '../../test/testRig.js'

/** Lets every queued promise job and immediate run (the fakes answer on microtasks). */
export async function settle(turns = 4) {
  for (let i = 0; i < turns; i++) await nextTurn()
}

// ── Web Locks ───────────────────────────────────────────────────────────
export class FakeLocks {
  constructor() {
    this.held = new Set()
    this.queue = []
  }

  request(name, opts, cb) {
    if (typeof opts === 'function') {
      cb = opts
      opts = {}
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        this.held.add(name)
        let r
        try {
          r = cb({ name })
        } catch (e) {
          this.release(name)
          reject(e)
          return
        }
        Promise.resolve(r).then((v) => { this.release(name); resolve(v) }, (e) => { this.release(name); reject(e) })
      }
      if (!this.held.has(name)) {
        grant()
        return
      }
      if (opts.ifAvailable) {
        Promise.resolve().then(() => cb(null)).then(resolve, reject)
        return
      }
      const w = { name, grant }
      if (opts.signal) {
        if (opts.signal.aborted) {
          reject(opts.signal.reason)
          return
        }
        opts.signal.addEventListener('abort', () => {
          const i = this.queue.indexOf(w)
          if (i >= 0) {
            this.queue.splice(i, 1)
            reject(opts.signal.reason)
          }
        }, { once: true })
      }
      this.queue.push(w)
    })
  }

  release(name) {
    this.held.delete(name)
    const i = this.queue.findIndex(w => w.name === name)
    if (i >= 0) this.queue.splice(i, 1)[0].grant()
  }
}

// ── timers the test fires by hand ───────────────────────────────────────
export class FakeTimers {
  constructor() {
    this.ids = 0
    this.pending = new Map()
    this.repeats = new Map()
    this.setTimer = (fn, ms) => { const id = ++this.ids; this.pending.set(id, { fn, ms }); return id }
    this.clearTimer = (id) => { this.pending.delete(id) }
    this.setRepeat = (fn, ms) => { const id = ++this.ids; this.repeats.set(id, { fn, ms }); return id }
    this.clearRepeat = (id) => { this.repeats.delete(id) }
  }

  /** Fires every pending one-shot timer. */
  fire() {
    const due = [...this.pending.values()]
    this.pending.clear()
    for (const t of due) t.fn()
  }

  /** Runs every repeating timer once. */
  tick() {
    for (const t of [...this.repeats.values()]) t.fn()
  }
}

// ── audio ───────────────────────────────────────────────────────────────
/** 10 ms of speech-loud tone, or of a quiet room. A fresh array each time. */
export function frame(loud) {
  const f = new Int16Array(160)
  for (let i = 0; i < 160; i++) f[i] = loud ? Math.round(8000 * Math.sin(2 * Math.PI * 220 * i / 16000)) : ((i * 7) % 11) - 5
  return f
}

/** The microphone: the test pushes frames through mic.onFrames. */
export function fakeMic() {
  const mic = { onFrames: null, onEnded: null, opened: 0, stopped: 0, deny: null }
  mic.open = async ({ onFrames, onEnded }) => {
    if (mic.deny) throw mic.deny
    mic.opened++
    mic.onFrames = onFrames
    mic.onEnded = onEnded
    return {
      stop() {
        mic.stopped++
        mic.onFrames = null
      },
      sampleRate: 16000,
    }
  }
  return mic
}

/**
 * A speech detector: every 512 samples, 0.95 if the frame that completed the window was loud, else 0.02.
 * `frames` counts the frames it was given; a test may set `hold` to a promise each call waits for.
 */
export function fakeVad() {
  return {
    acc: 0,
    frames: 0,
    hold: null,
    closed: false,
    async process(f) {
      this.frames++
      if (this.hold) await this.hold
      let peak = 0
      for (let i = 0; i < f.length; i++) peak = Math.max(peak, Math.abs(f[i]))
      this.acc += f.length
      const out = []
      while (this.acc >= 512) {
        this.acc -= 512
        out.push(peak > 1000 ? 0.95 : 0.02)
      }
      return out
    },
    reset() {},
    close() { this.closed = true },
  }
}

/**
 * The wake word ({ feed(frame) → score | null, reset(), close() }): it fires once `armed`, on the first quiet
 * frame after at least 0.3 s of loud ones (the end of "hey Nandi"). Loud speech when not armed never wakes it.
 */
export function fakeWake({ score = 0.995 } = {}) {
  const w = { fed: 0, resets: 0, closed: false, armed: false, loud: 0, score }
  w.feed = (f) => {
    w.fed++
    let peak = 0
    for (let i = 0; i < f.length; i++) peak = Math.max(peak, Math.abs(f[i]))
    if (peak > 1000) {
      w.loud++
      return null
    }
    const fire = w.armed && w.loud >= 30
    w.loud = 0
    if (!fire) return null
    w.armed = false
    return w.score
  }
  w.reset = () => {
    w.resets++
    w.loud = 0
  }
  w.close = () => { w.closed = true }
  return w
}

export class FakeSpeaker {
  /** onPlay() → what to note with each sound played (`notes`), e.g. how many frames the speech detector had by then. */
  constructor({ onPlay = null } = {}) {
    this.played = []
    this.notes = []
    this.onPlay = onPlay
    this.stops = 0
    this.closed = false
  }

  async ready() {}

  async play(chunks) {
    if (this.onPlay) this.notes.push(this.onPlay())
    let n = 0
    for await (const c of chunks) n += c.length
    this.played.push(n)
    return true
  }

  stop() { this.stops++ }
  close() { this.closed = true }
}

/** Every quick line of the pack already made for this voice and model (so no clip costs a voice call). */
export function madeClips(pack, voiceId, model) {
  const store = new MemoryClipStore()
  for (const [k, v] of Object.entries(pack.clips)) v.forEach((text, i) => store.set(`${voiceId}/${model}/${k}_${i}_${textHashHex(text)}.pcm`, new Int16Array(2400)))
  return store
}

// ── fetch + WebSocket ───────────────────────────────────────────────────
const SCRIBE = 'wss://api.elevenlabs.io/v1/speech-to-text/realtime?'
/** The brain's quick actions as its GET /api/live/quick-actions renders them for the judge (spec L-020). */
export const QUICK_ACTIONS_TEXT = 'QUICK ACTIONS (one per line: domain.tool on devices — label; args):\n' +
  '- ubuntu_control.set_volume on pc — set the PC volume; args: percent int 0-100 (required), target one of output|input, mute bool'
const OPEN = 1
const CLOSED = 3

/** A fetch body that hands out the given byte chunks. */
export function bodyOf(chunks) {
  let i = 0
  return {
    getReader() {
      return {
        read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }),
        releaseLock() {},
      }
    },
  }
}

export function response(status, { json = null, text = '', chunks = [] } = {}) {
  return { ok: status >= 200 && status < 300, status, json: async () => json, text: async () => text, body: bodyOf(chunks) }
}

export class FakeNet {
  constructor() {
    this.requests = []                 // fetch: { url, init, body }
    this.sockets = []
    this.tokens = 0
    this.tokenStatus = 200
    this.ttsStatus = new Map()         // model id → HTTP status
    this.transcripts = []              // what Scribe "hears" at each commit, in order
    this.brainAuth = 'ok'              // ok | refuse (closes with 1008)
    this.brainAnswer = 'auto'          // auto | hold
    this.brainSpeech = 'Sir, the lights are off.'
    this.held = []                     // brain queries the test answers by hand
    this.prepared = []                 // the PC agent's half sentences (spec L-024)
    this.controls = []                 // the frames for the voice door, and what it answers (spec L-013, L-025)
    this.door = null
    this.brainPongs = true             // the brain answers a ping (its reader does, even mid-task)
    this.brainFeatures = ['speech']    // what the sign-in answer says the brain can do ("notes": spec L-008)
    this.quickStatus = 200             // GET /api/live/quick-actions: 200, or 404 for a brain without a quick road (spec L-020)
    this.quickActions = { text: QUICK_ACTIONS_TEXT, count: 1, version: 'abc123def456' }
    this.quickCalls = []               // each GET: { url, auth }
    this.words = null                  // GET /api/live/words: the list, or null for a brain without one (404, spec L-031)
    this.wordsCalls = []
    const net = this
    this.fetch = async (url, init = {}) => net.onFetch(String(url), init)
    this.WebSocket = class FakeWebSocket {
      constructor(url) {
        this.url = url
        this.readyState = 0
        this.sent = []
        this.closedWith = null
        net.sockets.push(this)
        queueMicrotask(() => {
          if (this.readyState !== 0) return
          this.readyState = OPEN
          if (this.onopen) this.onopen({})
        })
      }

      get scribe() { return this.url.startsWith(SCRIBE) }

      send(text) {
        if (this.readyState !== OPEN) throw new Error('not open')
        const m = JSON.parse(text)
        this.sent.push(m)
        if (this.scribe) net.onScribe(this, m)
        else net.onBrain(this, m)
      }

      close(code = 1000, reason = '') {
        if (this.readyState === CLOSED) return
        this.readyState = CLOSED
        this.closedWith = code
        queueMicrotask(() => { if (this.onclose) this.onclose({ code, reason }) })
      }

      // test side
      recv(obj) { if (this.onmessage) this.onmessage({ data: JSON.stringify(obj) }) }
      drop(code, reason = '') {
        this.readyState = CLOSED
        if (this.onclose) this.onclose({ code, reason })
      }
    }
  }

  get scribeSockets() { return this.sockets.filter(s => s.scribe) }
  get brainSockets() { return this.sockets.filter(s => !s.scribe) }
  get ttsRequests() { return this.requests.filter(r => r.url.includes('/v1/text-to-')) }
  get tokenRequests() { return this.requests.filter(r => r.url.includes('/single-use-token/')) }

  async onFetch(url, init) {
    const body = init.body ? JSON.parse(init.body) : null
    this.requests.push({ url, init, body })
    if (url.startsWith('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe')) {
      if (this.tokenStatus !== 200) return response(this.tokenStatus, { text: '{"detail":"invalid api key"}' })
      return response(200, { json: { token: `tok-${++this.tokens}` } })
    }
    if (url.startsWith('https://api.elevenlabs.io/v1/text-to-')) {
      const status = this.ttsStatus.get(body.model_id) ?? 200
      if (status !== 200) return response(status, { text: `{"detail":"${body.model_id} not allowed"}` })
      return response(200, { chunks: [new Uint8Array(4801), new Uint8Array(4799)] })   // 0.2 s at 24 kHz, odd split
    }
    if (url.endsWith('/api/live/quick-actions')) {                 // the brain's quick actions for the judge (spec L-020)
      const h = init.headers || {}
      this.quickCalls.push({ url, auth: h.authorization || h.Authorization || '' })
      if (this.quickStatus !== 200) return response(this.quickStatus, { text: '{"detail":"Not Found"}' })
      return response(200, { json: this.quickActions })
    }
    if (url.endsWith('/api/live/words')) {
      this.wordsCalls.push({ url, auth: (init.headers || {}).authorization || '' })
      return this.words ? response(200, { json: this.words }) : response(404, { text: '{"detail":"Not Found"}' })
    }
    return response(404)
  }

  onScribe(ws, m) {
    if (m.message_type !== 'input_audio_chunk') return
    if (!m.commit) {
      if (ws.sent.filter(x => !x.commit).length === 1) queueMicrotask(() => ws.recv({ message_type: 'partial_transcript', text: 'Nandi' }))
      return
    }
    const text = this.transcripts.shift() ?? ''
    queueMicrotask(() => ws.recv({ message_type: 'committed_transcript_with_timestamps', text, language_code: 'en' }))
  }

  onBrain(ws, m) {
    if (m.type === 'auth') {
      queueMicrotask(() => {
        if (this.brainAuth === 'refuse') ws.drop(1008, 'Invalid or expired token')
        else ws.recv({ status: 'authenticated', features: this.brainFeatures })
      })
      return
    }
    if (m.type === 'cancel') {
      queueMicrotask(() => ws.recv({ type: 'response', request_id: m.request_id, response: '', status: 'cancelled' }))
      return
    }
    if (m.type === 'note') {
      queueMicrotask(() => ws.recv({ type: 'noted', request_id: m.request_id }))
      return
    }
    if (m.type === 'ping') {
      if (this.brainPongs) queueMicrotask(() => ws.recv({ type: 'pong' }))
      return
    }
    if (m.type === 'pc_prepare') {
      this.prepared.push(m.words)
      return
    }
    if (m.type === 'control') {                                    // the voice door: this.door(frame) → its answer, null = "none"
      this.controls.push(m)
      const a = (this.door && this.door(m)) || { status: 'none' }
      queueMicrotask(() => ws.recv({ type: 'control_result', request_id: m.request_id, ...a }))
      return
    }
    if (m.query && m.pc) {                                         // spec L-024: the PC agent did it
      queueMicrotask(() => ws.recv({ type: 'response', request_id: m.request_id, response: 'Done.', speech: '', status: 'ok', pc: 'done' }))
      return
    }
    if (m.query) {
      const answer = (status = 'ok') => ws.recv({ type: 'response', request_id: m.request_id, response: 'Lights off.',
        speech: this.brainSpeech, status })
      if (this.brainAnswer === 'auto') queueMicrotask(() => answer())
      else this.held.push({ query: m, answer })
    }
  }
}

// ── Claude ──────────────────────────────────────────────────────────────
/** A Messages answer whose first text block is `text`. */
export function message(text, { stop = 'end_turn', usage = {} } = {}) {
  return {
    content: [{ type: 'text', text }],
    stop_reason: stop,
    usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 800, cache_creation_input_tokens: 0, ...usage },
  }
}

export class FakeClaude {
  /** answer(params) → a Messages answer (or throws). */
  constructor(answer = () => message('{}')) {
    this.answer = answer
    this.calls = []
    this.messages = {
      create: async (params, options) => {
        this.calls.push({ params, options })
        return this.answer(params, options)
      },
    }
  }
}
