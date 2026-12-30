// ═══════════════════════════════════════════════════════════
//  remoteEngine.js  –  Live on Nandi's voice server, driven from this page
//
//  Where the voice server offers Live (GET /v1/live/info), the engine runs
//  there with the server's own ElevenLabs key and voice, and Haiku through
//  the brain: this page holds no key. The page keeps three jobs:
//
//    mic        asleep: only "hey Nandi", here (nothing is sent); at the wake
//               the 2 s before the word, then every 10 ms frame while awake
//    speaker    Nandi's voice comes back as 24 kHz PCM, played here; the
//               server is told when each line has played
//    panel      the server's Live messages, unchanged (lib/live.js reduces
//               them exactly as the in-page engine's)
//
//  The same face as engine.js for lib/live.js: start, stop, wake, sleep,
//  cancelAll, pcModeOff, needsYou, offer, callState, echoCheck, snapshot, dispose. One page drives Live
//  (the same Web Lock). The protocol is the voice server's live/session.mjs.
//
//  deps: { locks, openMic, loadWake, createSpeaker, WebSocket, setTimer,
//          clearTimer, setRepeat, clearRepeat }   (browserDeps.js, or fakes)
// ═══════════════════════════════════════════════════════════

import { micSlug } from '../../voiceId.js'
import { LiveKeys } from './keys.js'

export const LOCK_NAME = 'nandi-live'
/** Kept while asleep, and sent at the wake: the audio from before "hey Nandi". */
export const RING_S = 2
/** The voice server must answer the start within this. */
export const START_S = 20
/** A fresh login token is offered this often (the brain link signs in with it). */
export const TOKEN_EVERY_MS = 60000
/** A stalled connection: mic audio beyond this much waiting is dropped. */
export const MAX_BUFFERED = 2 * 1024 * 1024
const VOICE_RATE = 24000
const FRAME_MS = 10
const OPEN = 1
const KEEP_RECENT = 20

/** The page lock, if this page can have it now: { release() } or null (another page drives Live). */
export function acquireLock(locks, name = LOCK_NAME) {
  if (!locks || typeof locks.request !== 'function') return Promise.resolve({ release() {} })
  return new Promise((resolve, reject) => {
    let release = null
    locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve(null)
        return undefined
      }
      return new Promise((done) => {
        release = done
        resolve({ release: () => done() })
      })
    }).catch((e) => { if (release == null) reject(e) })
  })
}

function errText(e) {
  return (e && e.message) || String(e)
}

function micWhy(e) {
  const name = e && e.name
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'Nandi needs the microphone permission.'
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return "Live couldn't start: no microphone was found."
  if (name === 'NotReadableError' || name === 'TrackStartError') return "Live couldn't start: the microphone is in use by another app."
  return null
}

/** Why the voice server closed the socket, in the panel's words. */
export function closeWhy(code, reason = '') {
  if (code === 4401) return 'the voice server did not accept your login: sign in again'
  if (code === 4404) return 'the voice server does not offer Live'
  if (code === 4403) return reason || 'this device may not use Live'
  if (code === 1011) return reason || "Live isn't running on the voice server"
  if (code === 1006) return 'the connection dropped'
  return reason || `closed (${code})`
}

/** PCM chunks as the speaker plays them: pushed as they arrive, ended by the server, cut by stop(). */
export function pcmQueue() {
  const items = []
  let waiting = null
  let ended = false
  const settle = (v) => {
    const w = waiting
    waiting = null
    if (w) w(v)
  }
  const iterator = {
    next() {
      if (items.length) return Promise.resolve({ value: items.shift(), done: false })
      if (ended) return Promise.resolve({ value: undefined, done: true })
      return new Promise((r) => { waiting = r })
    },
    return() {
      ended = true
      items.length = 0
      settle({ value: undefined, done: true })
      return Promise.resolve({ value: undefined, done: true })
    },
    [Symbol.asyncIterator]() { return this },
  }
  return {
    push(pcm) {
      if (ended) return
      if (waiting) settle({ value: pcm, done: false })
      else items.push(pcm)
    },
    end() {
      ended = true
      settle({ value: undefined, done: true })
    },
    [Symbol.asyncIterator]() { return iterator },
  }
}

export class RemoteEngine {
  /**
   * url       the voice server's Live socket, e.g. wss://dev-sanjay.shunnlabs.in/v1/live/ws
   * brain     { getToken, clientId, deviceName, recentChat? } (the page's, as for the in-page engine)
   * storage   this site's storage: the name Nandi calls you (Settings › Live)
   */
  constructor({ deps, url, brain = null, storage = null, onMessage = () => {}, onError = e => console.error('[live]', e) }) {
    this.deps = deps
    this.url = url
    this.brain = brain
    this.storage = storage
    this.onMessage = onMessage
    this.onError = onError
    this.s = null
    this.isAsleep = false
    this.hello = null
    this.recentMsgs = []
  }

  get on() {
    return !!(this.s && this.s.ready)
  }

  get asleep() {
    return this.on && this.isAsleep
  }

  send(msg) {
    try {
      this.onMessage(msg)
    } catch (e) {
      this.onError(e)
    }
  }

  notice(text) {
    this.send({ kind: 'notice', text })
  }

  token() {
    try {
      return (this.brain && this.brain.getToken && this.brain.getToken()) || ''
    } catch {
      return ''
    }
  }

  async recent() {
    const get = this.brain && this.brain.recentChat
    if (typeof get !== 'function') return []
    try {
      const lines = await get(KEEP_RECENT)
      return Array.isArray(lines) ? lines.filter(l => l && (l.who === 'owner' || l.who === 'nandi')).slice(-KEEP_RECENT) : []
    } catch {
      return []
    }
  }

  ownerName() {
    try {
      return new LiveKeys({ storage: this.storage }).value.name || ''
    } catch {
      return ''
    }
  }

  // ── start / stop ────────────────────────────────────────────────────
  /** Live on: { ok } | { busy } (another page drives it) | { error } | { stopped } (Off meanwhile). */
  async start() {
    if (this.s) return { ok: true }
    const s = { closed: false, ready: false, streaming: false, ring: [], play: null, calls: new Map(), n: 0, recent: [] }
    this.s = s
    try {
      s.lock = await acquireLock(this.deps.locks)
      if (!s.lock) {
        this.s = null
        return { busy: true }
      }
      this.check(s)
      s.wake = await this.loadWake(s)
      this.check(s)
      s.speaker = this.deps.createSpeaker({ rate: VOICE_RATE })
      await s.speaker.ready()
      this.check(s)
      s.mic = await this.deps.openMic({ onFrames: f => this.onFrames(s, f), onEnded: () => this.lost(s, 'The microphone stopped (unplugged or taken away), so Live is off.') })
      this.check(s)
      s.micName = micSlug(s.mic.label || '')
      s.recent = await this.recent()
      await this.connect(s)
      this.check(s)
      s.tokenTimer = this.deps.setRepeat(() => this.refreshToken(s), TOKEN_EVERY_MS)
      if (!s.wake) this.notice(`The wake word model couldn't load (${s.wakeWhy || 'unknown'}): tap the globe to wake Nandi.`)
      return { ok: true }
    } catch (e) {
      const stopped = s.closed
      this.teardown(s)
      if (stopped) return { stopped: true }
      return { error: micWhy(e) || `Live couldn't start: ${errText(e)}` }
    }
  }

  check(s) {
    if (s.closed) throw new Error('Live was turned off')
  }

  async loadWake(s) {
    if (typeof this.deps.loadWake !== 'function') {
      s.wakeWhy = 'none in this build'
      return null
    }
    try {
      return await this.deps.loadWake({
        onError: (e) => {
          if (s.wakeFailed) return
          s.wakeFailed = true
          this.notice(`Wake word problem: ${errText(e)}`)
        },
      })
    } catch (e) {
      s.wakeWhy = errText(e)
      return null
    }
  }

  /** Opens the socket, says hello and waits for the server's ready (or why not). */
  connect(s) {
    return new Promise((resolve, reject) => {
      const token = this.token()
      if (!token) {
        reject(new Error('sign in first'))
        return
      }
      let done = false
      const finish = (e) => {
        if (done) return
        done = true
        this.deps.clearTimer(timer)
        if (e) reject(e)
        else resolve()
      }
      const timer = this.deps.setTimer(() => finish(new Error('the voice server did not answer')), START_S * 1000)
      const ws = new this.deps.WebSocket(`${this.url}?token=${encodeURIComponent(token)}`)
      ws.binaryType = 'arraybuffer'
      s.ws = ws
      s.token = token
      s.started = finish
      ws.onopen = () => {
        this.sendJson(s, { t: 'hello', client_id: (this.brain && this.brain.clientId) || '', device_name: (this.brain && this.brain.deviceName) || '',
          name: this.ownerName(), mic: s.micName, recent: s.recent })
      }
      ws.onmessage = ev => this.fromServer(s, ev.data)
      ws.onerror = () => {}                                        // onclose follows
      ws.onclose = (ev) => {
        const why = closeWhy(ev && ev.code, ev && ev.reason)
        if (!s.ready) finish(new Error(why))
        else this.lost(s, `Lost Live on the voice server (${why}), so Live is off.`)
      }
    })
  }

  /** Live off: the mic, the voice and the connection stop here; the server's tasks already given still finish. */
  stop() {
    const s = this.s
    if (!s) return
    if (!s.ready) {                                    // still starting: it ends as { stopped }
      s.closed = true
      if (s.started) s.started(new Error('Live was turned off'))
      return
    }
    this.sendJson(s, { t: 'call', id: ++s.n, method: 'stop', args: [] })
    this.teardown(s)
    this.offMessages('Live is off')
  }

  /** The page goes away. */
  dispose() {
    this.stop()
  }

  /** As the in-page engine says it: off first, then why (if it stopped by itself). */
  offMessages(notice, error = '') {
    this.isAsleep = false
    this.send({ type: 'control', control: false, listening: false })
    this.send({ kind: 'listening', on: false })
    if (notice) this.notice(notice)
    if (error) this.send({ type: 'error', error })
  }

  /** The connection or the mic went away by itself: Live stops and says why. */
  lost(s, why) {
    if (this.s !== s || s.closed) return
    this.teardown(s)
    this.offMessages('', why)
  }

  teardown(s) {
    if (this.s === s) this.s = null
    s.closed = true
    s.ready = false
    s.ring.length = 0
    if (s.tokenTimer != null) this.deps.clearRepeat(s.tokenTimer)
    for (const c of s.calls.values()) c.resolve(undefined)
    s.calls.clear()
    try { if (s.mic) s.mic.stop() } catch (e) { this.onError(e) }
    try { if (s.speaker) { s.speaker.stop(); s.speaker.close() } } catch (e) { this.onError(e) }
    try { if (s.wake && s.wake.close) s.wake.close() } catch (e) { this.onError(e) }
    try {
      if (s.ws) {
        s.ws.onclose = null
        s.ws.close(1000)
      }
    } catch { /* closed */ }
    if (s.lock) s.lock.release()
    s.lock = null
  }

  // ── the server's messages ───────────────────────────────────────────
  fromServer(s, data) {
    if (s.closed) return
    if (typeof data !== 'string') {
      this.audio(s, data)
      return
    }
    let msg
    try {
      msg = JSON.parse(data)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    switch (msg.t) {
      case 'ready':
        s.ready = true
        s.voiceId = !!msg.voice_id
        if (s.started) s.started()
        break
      case 'failed':
        if (!s.ready) {
          if (s.started) s.started(new Error(String(msg.error || 'Live could not start').replace(/^Live couldn't start: /, '')))
        } else {
          this.lost(s, String(msg.error || 'Live stopped on the voice server.'))
        }
        break
      case 'm':
        this.engineMessage(msg.m)
        break
      case 'mic':
        this.stream(s, !!msg.on)
        break
      case 'audio_start':
        this.playStart(s, Number(msg.id))
        break
      case 'audio_end':
        if (s.play && s.play.id === Number(msg.id)) s.play.queue.end()
        break
      case 'audio_stop':
        if (s.play && s.play.id === Number(msg.id)) s.speaker.stop()
        break
      case 'result': {
        const c = s.calls.get(msg.id)
        if (c) {
          s.calls.delete(msg.id)
          if (msg.error) c.reject(new Error(msg.error))
          else c.resolve(msg.value)
        }
        break
      }
      default:
        break
    }
  }

  /** One of the engine's messages: to the panel, and kept for a page that follows. */
  engineMessage(m) {
    if (!m || typeof m !== 'object') return
    if (m.type === 'hello_ok') {
      this.hello = m
      this.isAsleep = !!m.asleep
    }
    if (m.kind === 'sleep') this.isAsleep = !!m.asleep
    if (m.kind === 'door' && this.hello) this.hello = { ...this.hello, door: !!m.on }   // for a page that follows
    if (m.kind === 'pc_mode' && this.hello) this.hello = { ...this.hello, pc_mode: !!m.on }
    if (m.kind === 'call' && this.hello) this.hello = { ...this.hello, call: m.state }
    if (m.kind === 'line' || m.kind === 'said' || m.kind === 'notice') {
      this.recentMsgs.push(m)
      if (this.recentMsgs.length > KEEP_RECENT) this.recentMsgs.shift()
    }
    this.send(m)
  }

  /** Awake: every frame goes to the server. Asleep: frames stay here, for the wake word. */
  stream(s, on) {
    if (on === s.streaming) return
    s.streaming = on
    if (!on) {
      s.ring.length = 0
      try { if (s.wake && s.wake.reset) s.wake.reset() } catch (e) { this.onError(e) }
      this.recent().then((r) => { s.recent = r }).catch(() => {})       // fresh for the next wake
    }
  }

  onFrames(s, frames) {
    if (s.closed || !s.ready || !frames || !frames.length) return
    if (s.streaming) {
      this.sendFrames(s, frames)
      return
    }
    const keep = Math.round(RING_S * 1000 / FRAME_MS)
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i]
      s.ring.push(f)
      if (s.ring.length > keep) s.ring.shift()
      let score = null
      try {
        score = s.wake ? s.wake.feed(f) : null
      } catch (e) {
        this.onError(e)
      }
      if (score == null) continue
      // "hey Nandi": the 2 s before it, then everything from here on
      this.sendFrames(s, s.ring.splice(0))
      this.sendJson(s, { t: 'wake_word', score, recent: s.recent })
      s.streaming = true
      const rest = frames.slice(i + 1)
      if (rest.length) this.sendFrames(s, rest)
      return
    }
  }

  sendFrames(s, frames) {
    const ws = s.ws
    if (!ws || ws.readyState !== OPEN || !frames.length) return
    if (ws.bufferedAmount > MAX_BUFFERED) return               // the link stalls: old audio is not worth sending late
    let n = 0
    for (const f of frames) n += f.length
    const out = new Int16Array(n)
    let o = 0
    for (const f of frames) {
      out.set(f, o)
      o += f.length
    }
    ws.send(out.buffer)
  }

  sendJson(s, obj) {
    const ws = s.ws
    if (!ws || ws.readyState !== OPEN) return
    ws.send(JSON.stringify(obj))
  }

  refreshToken(s) {
    const t = this.token()
    if (!t || t === s.token) return
    s.token = t
    this.sendJson(s, { t: 'token', token: t })
  }

  // ── Nandi's voice ───────────────────────────────────────────────────
  playStart(s, id) {
    if (s.play) s.speaker.stop()
    const play = { id, queue: pcmQueue() }
    s.play = play
    const ended = (ok) => {
      if (s.play === play) s.play = null
      this.sendJson(s, { t: 'played', id, ok })
    }
    Promise.resolve()
      .then(() => s.speaker.play(play.queue))
      .then(ok => ended(!!ok), () => ended(false))
  }

  /** A binary message: the play's id (uint32, little-endian), then PCM16 at 24 kHz. */
  audio(s, buf) {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < 6) return
    const id = new DataView(buf).getUint32(0, true)
    if (!s.play || s.play.id !== id) return                    // a play that was stopped: dropped
    s.play.queue.push(new Int16Array(buf.slice(4)))
  }

  // ── the panel's buttons ─────────────────────────────────────────────
  call(method, args = []) {
    const s = this.s
    if (!s || !s.ready) return Promise.resolve(undefined)
    const id = ++s.n
    return new Promise((resolve, reject) => {
      s.calls.set(id, { resolve, reject })
      this.sendJson(s, { t: 'call', id, method, args })
    })
  }

  /** Wakes Live without the wake word (the Wake button, the desktop app's key). → true if it woke now. */
  async wake(reason = 'tap') {
    const s = this.s
    if (!s || !s.ready) return false
    s.recent = await this.recent()
    return !!(await this.call('wake', [reason, s.recent]))
  }

  /** Puts Live to sleep without the words (the Sleep button). */
  async sleep(reason = 'tap') {
    return !!(await this.call('sleep', [reason]))
  }

  /** The PC agent mode ends (spec L-024); an older voice server has no such mode, so no badge asks for it. */
  pcModeOff() {
    this.call('pcModeOff').catch(e => this.onError(e))
  }

  cancelAll() {
    this.call('cancelAll').catch(e => this.onError(e))
  }

  /** card (spec L-017): { id, say?, listen_s?, outcome? }; an older voice server ignores it. */
  needsYou(title, open = true, card = null) {
    const args = [String(title || '').slice(0, 200), !!open]
    if (card) args.push(card)
    this.call('needsYou', args).catch(e => this.onError(e))
  }

  /**
   * The brain's Dak offer (spec L-016), to Live on the voice server → true when it takes it. A voice server
   * without offers refuses the call: false, and the page answers "no_answer".
   */
  async offer(o) {
    if (!this.on) return false
    try {
      return !!(await this.call('offer', [o]))
    } catch {
      return false
    }
  }

  /**
   * A call on this device (spec L-034): 'ringing' | 'on' | '' (over). Live sleeps through it, and is awake again after
   * it if it was. A voice server that does not know this yet refuses it: nothing changes there.
   */
  async callState(state) {
    if (!this.on) return false
    try {
      return !!(await this.call('callState', [state]))
    } catch {
      return false
    }
  }

  async echoCheck() {
    if (!this.on) return { error: 'Live is off: turn Live on first.' }
    try {
      const r = await this.call('echoCheck')
      return r && typeof r === 'object' ? r : { error: 'Live stopped during the check.' }
    } catch (e) {
      return { error: errText(e) }
    }
  }

  /** For a page that follows: the opening message and the last lines, said and notices. */
  snapshot() {
    const hello = { type: 'hello_ok', listening: this.on, asleep: this.asleep, link: 'none', tasks: [], ...(this.hello || {}), control: false }
    hello.listening = this.on
    hello.asleep = this.asleep
    return [hello, ...this.recentMsgs]
  }
}
