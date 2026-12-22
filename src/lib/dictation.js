// ═══════════════════════════════════════════════════════════
//  dictation.js  –  live dictation for the typing box (the mic button, hold Space)
//
//  Your words appear in the box while you speak:
//    1. the page asks the voice server for a one-use ticket
//       (POST {AUDIO_BASE}/v1/stt/realtime-token): the ElevenLabs key stays on the server;
//    2. the mic (live/web/mic.js, 16 kHz) streams straight to ElevenLabs' realtime Scribe with
//       it, over the same socket Live uses (live/web/scribe.js ScribeSession);
//    3. the words heard so far show as they come; a pause fixes them in place, and stopping
//       fixes the rest.
//  Without a ticket (an older voice server, no key, the day's minutes used up), or when the
//  socket drops, the audio is kept and goes to /v1/stt as one clip when you stop, the old way
//  (with the voice check).
//
//  Live dictation has no voice check: you see the words before you press Enter.
// ═══════════════════════════════════════════════════════════

import { AUDIO_BASE } from './endpoints.js'
import { authHeaders } from './audioApi.js'
import { transcribe as transcribeClip } from './audioRecorder.js'
import { LiveGate } from './live/gate.js'
import { ScribeProtocol, pcmBytes } from './live/ears.js'
import { ScribeSession } from './live/web/scribe.js'

export const MIC_RATE = 16000
export const KEYTERMS = ['Nandi']
/** The model when the voice server does not name one (the Live pack's). */
export const DEFAULT_MODEL = 'scribe_v3_live'
/** After stopping, how long the last words may take to come back. */
export const FINAL_WAIT_MS = 2500
/** The longest stretch of audio kept for the one-clip fallback. */
export const MAX_KEPT_S = 300
const CHUNK_FRAMES = ScribeProtocol.CHUNK_FRAMES      // 100 ms per message
const START_FLOOR_DB = -55

/** The non-empty pieces, trimmed, joined by one space. */
export function joinWords(...parts) {
  return parts.map(p => String(p || '').trim()).filter(Boolean).join(' ')
}

/** A one-use ElevenLabs ticket from the voice server: { token, model }. Throws with `status`. */
export async function fetchTicket({ fetch = globalThis.fetch, base = AUDIO_BASE, signal } = {}) {
  let r
  try {
    r = await fetch(`${base}/v1/stt/realtime-token`, { method: 'POST', headers: authHeaders(), signal })
  } catch (e) {
    throw Object.assign(new Error(`dictation ticket: ${e?.message || e}`), { status: 0 })
  }
  if (!r.ok) throw Object.assign(new Error(`dictation ticket: HTTP ${r.status}`), { status: r.status })
  let body = null
  try { body = await r.json() } catch { /* not JSON */ }
  const token = body && typeof body.token === 'string' ? body.token : ''
  if (!token) throw Object.assign(new Error('dictation ticket: no token in the answer'), { status: r.status })
  return { token, model: (typeof body.model === 'string' && body.model) || DEFAULT_MODEL }
}

/**
 * When to fix the words so far: after some speech, a pause (700 ms under the room's level + 10 dB),
 * or 20 s without one. feed(frame) → true when it is time.
 */
export class PauseCommitter {
  constructor({ quietMs = 700, minSpeechMs = 250, maxMs = 20000, frameMs = 10, marginDb = 10, minDb = -50 } = {}) {
    Object.assign(this, { quietMs, minSpeechMs, maxMs, frameMs, marginDb, minDb })
    this.floor = null
    this.reset()
  }

  reset() {
    this.speech = 0
    this.quiet = 0
    this.since = 0
  }

  feed(frame) {
    const db = LiveGate.levelDb(frame)
    // the room's level: follows a quieter room at once, a louder one slowly (2 dB a second); it starts
    // low, as the mic may open on speech
    if (this.floor == null) this.floor = Math.min(db, START_FLOOR_DB)
    else this.floor = db < this.floor ? db : this.floor + 0.02 * (this.frameMs / 10)
    const voiced = db >= Math.max(this.minDb, this.floor + this.marginDb)
    this.since += this.frameMs
    if (voiced) {
      this.speech += this.frameMs
      this.quiet = 0
    } else {
      this.quiet += this.frameMs
    }
    const due = this.speech >= this.minSpeechMs && (this.quiet >= this.quietMs || this.since >= this.maxMs)
    if (due) this.reset()
    return due
  }
}

/** 16-bit mono PCM samples → a WAV file. */
export function wavBlob(samples, rate = MIC_RATE) {
  const bytes = pcmBytes(samples)
  const head = new DataView(new ArrayBuffer(44))
  const tag = (at, s) => { for (let i = 0; i < 4; i++) head.setUint8(at + i, s.charCodeAt(i)) }
  tag(0, 'RIFF'); head.setUint32(4, 36 + bytes.length, true); tag(8, 'WAVE')
  tag(12, 'fmt '); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true)
  head.setUint32(24, rate, true); head.setUint32(28, rate * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true)
  tag(36, 'data'); head.setUint32(40, bytes.length, true)
  return new Blob([head.buffer, bytes], { type: 'audio/wav' })
}

function joinFrames(frames) {
  let n = 0
  for (const f of frames) n += f.length
  const out = new Int16Array(n)
  let at = 0
  for (const f of frames) { out.set(f, at); at += f.length }
  return out
}

function rms(frames) {
  let s = 0
  let n = 0
  for (const f of frames) for (let i = 0; i < f.length; i++) { s += f[i] * f[i]; n++ }
  return n ? Math.sqrt(s / n) / 32768 : 0
}

const openPageMic = (opts) => import('./live/web/mic.js').then(m => m.openMic(opts))

/**
 * One dictation, from the mic press to stop() or cancel().
 *   onText(text)     the words so far (fixed ones and the live tail), on every change
 *   onLevel(0..1)    the voice's loudness, ten times a second
 *   onNotice(text)   something worth a line under the box (the live words stopped)
 * deps (tests): openMic, fetchTicket, transcribe, WebSocket; finalWaitMs (tests).
 */
export class Dictation {
  constructor({ onText = () => {}, onLevel = () => {}, onNotice = () => {}, deps = {}, finalWaitMs = FINAL_WAIT_MS } = {}) {
    this.finalWaitMs = finalWaitMs
    this.onText = onText
    this.onLevel = onLevel
    this.onNotice = onNotice
    this.deps = { openMic: openPageMic, fetchTicket, transcribe: transcribeClip, WebSocket: globalThis.WebSocket, ...deps }
    this.fixed = ''
    this.tail = ''
    this.session = null
    this.live = false               // the words come back as you speak
    this.buf = []                   // frames for the next message (100 ms)
    this.kept = []                  // frames not sent live: the clip at the end
    this.keptSamples = 0
    this.unsent = false             // audio sent since the last commit
    this.commitsOut = 0
    this.waiters = []
    this.pauses = new PauseCommitter()
    this.levelFrames = []
    this.mic = null
    this.micLabel = ''
    this.stopped = false
    this.connecting = null
    this.why = ''                   // why the live words are off (the console)
  }

  get text() {
    return joinWords(this.fixed, this.tail)
  }

  /** Opens the mic at once; the live words follow as soon as the ticket and socket are there. */
  async start() {
    this.mic = await this.deps.openMic({
      onFrames: (frames) => this.frames(frames),
      onEnded: () => this.onNotice('The microphone stopped.'),
    })
    this.micLabel = this.mic.label || ''
    if (this.stopped) { this.mic.stop(); return }
    this.connecting = this.connect()
  }

  async connect() {
    try {
      const { token, model } = await this.deps.fetchTicket()
      if (this.stopped) return
      const s = new ScribeSession({
        url: ScribeProtocol.buildUrl(model, KEYTERMS, false, MIC_RATE),
        tokens: { take: async () => token },
        onMessage: (m) => this.message(m),
        micRate: MIC_RATE,
        WebSocket: this.deps.WebSocket,
      })
      await s.open()
      if (this.stopped) { s.close(); return }
      this.session = s
      this.live = true
      // what was said while connecting goes first
      const backlog = this.kept
      this.kept = []
      this.keptSamples = 0
      for (let i = 0; i < backlog.length; i += CHUNK_FRAMES) this.send(backlog.slice(i, i + CHUNK_FRAMES))
    } catch (e) {
      this.why = e?.message || String(e)
      console.warn('[dictation] live words off, the clip goes when you stop:', this.why)
    }
  }

  frames(frames) {
    if (this.stopped) return
    this.levelFrames.push(...frames)
    if (this.levelFrames.length >= CHUNK_FRAMES) {
      this.onLevel(Math.min(1, rms(this.levelFrames) * 5))
      this.levelFrames = []
    }
    if (this.live && this.session?.isClosed) {
      this.live = false
      this.onNotice('The live words stopped; the rest is written when you stop.')
    }
    if (!this.live) {
      for (const f of frames) {
        if (this.keptSamples >= MAX_KEPT_S * MIC_RATE) break
        this.kept.push(f)
        this.keptSamples += f.length
      }
      return
    }
    for (const f of frames) {
      this.buf.push(f)
      if (this.buf.length >= CHUNK_FRAMES) this.send(this.buf.splice(0))
      if (this.pauses.feed(f)) this.commit()
    }
  }

  send(frames) {
    if (!frames.length || !this.session) return
    this.unsent = true
    this.session.send(pcmBytes(joinFrames(frames))).catch(() => {})
  }

  commit() {
    if (this.buf.length) this.send(this.buf.splice(0))
    if (!this.unsent || !this.session) return
    this.unsent = false
    this.commitsOut++
    this.session.commit().catch(() => {})
  }

  message(m) {
    const kind = m && m.message_type
    if (kind === 'partial_transcript') {
      this.tail = String(m.text || '').trim()
      this.onText(this.text)
    } else if (kind === 'committed_transcript_with_timestamps') {
      this.fixed = joinWords(this.fixed, m.text)
      this.tail = ''
      this.commitsOut = Math.max(0, this.commitsOut - 1)
      this.onText(this.text)
      if (!this.commitsOut) this.wake()
    } else if (ScribeProtocol.ERRORS.has(kind)) {
      console.warn('[dictation] transcriber:', kind, m.error || m.message || '')
      this.commitsOut = 0
      this.wake()
    }
  }

  wake() {
    const w = this.waiters
    this.waiters = []
    for (const fn of w) fn()
  }

  /** Stops listening; resolves with all the words (throws when the one-clip fallback fails). */
  async stop() {
    if (this.stopped) return this.text
    this.stopped = true
    try { this.mic?.stop() } catch { /* already */ }
    if (this.live && this.session && !this.session.isClosed) {
      this.commit()
      if (this.commitsOut) {
        await new Promise((resolve) => {
          const t = setTimeout(resolve, this.finalWaitMs)
          this.waiters.push(() => { clearTimeout(t); resolve() })
        })
      }
      // words still only partial when the time is up stay as they were shown
      this.fixed = this.text
      this.tail = ''
    }
    this.session?.close()
    this.live = false
    if (this.keptSamples >= MIC_RATE * 0.3) {
      const words = await this.deps.transcribe(wavBlob(joinFrames(this.kept)), { micLabel: this.micLabel })
      this.kept = []
      this.keptSamples = 0
      this.fixed = joinWords(this.fixed, words)
    }
    this.onText(this.text)
    return this.text
  }

  /** Throws it all away. */
  cancel() {
    this.stopped = true
    try { this.mic?.stop() } catch { /* already */ }
    this.session?.close()
    this.live = false
    this.kept = []
    this.keptSamples = 0
    this.wake()
  }
}
