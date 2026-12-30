// ═══════════════════════════════════════════════════════════
//  dictation.js  –  live dictation for the typing box (the mic button, hold Space)
//
//  Your words appear in the box while you speak:
//    1. the page asks the voice server for a one-use ticket
//       (POST {AUDIO_BASE}/v1/stt/realtime-token): the ElevenLabs key stays on the server;
//    2. the mic (live/web/mic.js, 16 kHz) streams straight to ElevenLabs' realtime Scribe with
//       it, over the same socket Live uses (live/web/scribe.js ScribeSession);
//    3. a word shows once it is steady: given the same twice in a row by the transcriber, and
//       not the last word of its newest guess (it may still be growing). A shown word is never
//       swapped, so the box does not flicker; the words run half a second to a second behind.
//       A pause fixes the phrase (it may gain its capitals and punctuation then), and stopping
//       fixes the rest.
//  The mic opens with the browser's noise suppression on; the volume is ours, the same one Live
//  has (live/level.js, spec L-028): a quiet or distant voice goes out at a normal level. The
//  browser's own automatic volume stays off: it turns the computer's microphone level up and
//  down for every program, and leaves it where it was last. The languages are Live's too.
//  His names and hard words come from the brain, as for Live (live/words.js, spec L-031): asked for
//  beside the ticket, so they never hold up the words. A word known to be misheard ("Brinki") is
//  put right when a phrase is fixed.
//  Without a ticket (an older voice server, no key, the day's minutes used up), or when the
//  socket drops, the audio is kept and goes to /v1/stt as one clip when you stop, the old way
//  (with the voice check).
//
//  Live dictation has no voice check: you see the words before you press Enter.
// ═══════════════════════════════════════════════════════════

import { API_BASE, AUDIO_BASE } from './endpoints.js'
import { authHeaders } from './audioApi.js'
import { transcribe as transcribeClip } from './audioRecorder.js'
import { LiveGate } from './live/gate.js'
import { ScribeProtocol, pcmBytes } from './live/ears.js'
import { LiveLevel } from './live/level.js'
import { WordsFeed } from './live/words.js'
import { ScribeSession } from './live/web/scribe.js'

export const MIC_RATE = 16000
/** The key words without his word list (signed out, an older brain). */
export const KEYTERMS = ['Nandi']
/** What he speaks, the main one first: the Live pack's stt_languages. */
export const LANGUAGES = ['hi', 'en', 'bn']
/** The model when the voice server does not name one (the Live pack's). */
export const DEFAULT_MODEL = 'scribe_v3_live'
/** After stopping, how long the last words may take to come back. */
export const FINAL_WAIT_MS = 2500
/** The longest stretch of audio kept for the one-clip fallback. */
export const MAX_KEPT_S = 300
const CHUNK_FRAMES = ScribeProtocol.CHUNK_FRAMES      // 100 ms per message
/** The dictation mic: the browser takes the noise out (Live's mic.js default leaves it raw), not the volume. */
export const DICTATION_MIC = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false } }
const START_FLOOR_DB = -55

/** The non-empty pieces, trimmed, joined by one space. */
export function joinWords(...parts) {
  return parts.map(p => String(p || '').trim()).filter(Boolean).join(' ')
}

const wordsOf = (text) => String(text || '').trim().split(/\s+/).filter(Boolean)
/** A word as compared: no case, no punctuation ("Plumber," = "plumber"). */
export const normWord = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '')
const sameWords = (a, b) => a.length === b.length && a.every((w, i) => normWord(w) === normWord(b[i]))

/**
 * The words of one phrase that are safe to show. The transcriber's "so far" guess changes as you
 * speak; a word is shown once two guesses in a row agree on it (and on everything before it) and it
 * is not the newest guess's last word. Shown words only ever grow.
 *   partial(text) → true when more words became steady
 *   finish(text)  → the phrase to keep: the transcriber's final words, or, where they would swap a
 *                   word already shown, the shown words with the final ones after them
 */
export class SteadyWords {
  constructor({ agree = 2 } = {}) {
    this.agree = agree
    this.reset()
  }

  reset() {
    this.recent = []
    this.shown = []
  }

  get text() {
    return this.shown.join(' ')
  }

  partial(text) {
    const words = wordsOf(text)
    this.recent.push(words)
    if (this.recent.length > this.agree) this.recent.shift()
    if (this.recent.length < this.agree) return false
    let n = 0
    for (; n < words.length - 1; n++) {
      const k = normWord(words[n])
      if (!this.recent.every(r => n < r.length && normWord(r[n]) === k)) break
    }
    if (n <= this.shown.length) return false
    if (!sameWords(this.shown, words.slice(0, this.shown.length))) return false   // a shown word was revised: wait for the pause
    this.shown.push(...words.slice(this.shown.length, n))
    return true
  }

  finish(text) {
    const words = wordsOf(text)
    const kept = sameWords(this.shown, words.slice(0, this.shown.length)) ? words : [...this.shown, ...words.slice(this.shown.length)]
    this.reset()
    return kept.join(' ')
  }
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

/** His word list on this page, kept from one dictation to the next. */
const pageWords = new WordsFeed({ fetch: (...a) => globalThis.fetch(...a), httpUrl: API_BASE, getToken: () => localStorage.getItem('user_token') })

/**
 * When to fix the words so far: after some speech, a pause (700 ms under the room's level + 10 dB);
 * in a long sentence, after 12 s at the next quieter moment (between words), or at 15 s anyway.
 * feed(frame) → true when it is time; `voiced` = that frame stood out of the room. Measured as the
 * mic gave it, not with the volume added: that would lift the room too.
 */
export class PauseCommitter {
  constructor({ quietMs = 700, minSpeechMs = 250, maxMs = 12000, graceMs = 3000, frameMs = 10, marginDb = 10, minDb = -56 } = {}) {
    Object.assign(this, { quietMs, minSpeechMs, maxMs, graceMs, frameMs, marginDb, minDb })
    this.floor = null
    this.voiced = false
    this.reset()
  }

  reset() {
    this.speech = 0
    this.quiet = 0
    this.since = 0
  }

  feed(frame) {
    const db = LiveGate.levelDb(frame) - (frame.gainDb ?? 0)
    // the room's level: follows a quieter room at once, a louder one slowly (2 dB a second); it starts
    // low, as the mic may open on speech
    if (this.floor == null) this.floor = Math.min(db, START_FLOOR_DB)
    else this.floor = db < this.floor ? db : this.floor + 0.02 * (this.frameMs / 10)
    const voiced = db >= Math.max(this.minDb, this.floor + this.marginDb)
    this.voiced = voiced
    this.since += this.frameMs
    if (voiced) {
      this.speech += this.frameMs
      this.quiet = 0
    } else {
      this.quiet += this.frameMs
    }
    const long = this.since >= this.maxMs && (!voiced || this.since >= this.maxMs + this.graceMs)
    const due = this.speech >= this.minSpeechMs && (this.quiet >= this.quietMs || long)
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

/** 10 ms frames, one after another, as one stretch of samples. */
export function joinFrames(frames) {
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

const openPageMic = (opts) => import('./live/web/mic.js').then(m => m.openMic({ ...opts, constraints: DICTATION_MIC }))

/**
 * One dictation, from the mic press to stop() or cancel().
 *   onText(text)     the words so far (fixed ones and the live tail), on every change
 *   onLevel(0..1)    the voice's loudness, ten times a second
 *   onNotice(text)   something worth a line under the box (the live words stopped)
 * deps (tests): openMic, fetchTicket, words, transcribe, WebSocket; finalWaitMs (tests).
 */
export class Dictation {
  constructor({ onText = () => {}, onLevel = () => {}, onNotice = () => {}, deps = {}, finalWaitMs = FINAL_WAIT_MS } = {}) {
    this.finalWaitMs = finalWaitMs
    this.onText = onText
    this.onLevel = onLevel
    this.onNotice = onNotice
    this.deps = { openMic: openPageMic, fetchTicket, words: pageWords, transcribe: transcribeClip, WebSocket: globalThis.WebSocket, ...deps }
    this.fixed = ''
    this.tail = ''                  // the newest raw guess (kept for a stop with no final answer)
    this.steady = new SteadyWords()
    this.session = null
    this.live = false               // the words come back as you speak
    this.buf = []                   // frames for the next message (100 ms)
    this.kept = []                  // frames not sent live: the clip at the end
    this.keptSamples = 0
    this.unsent = false             // audio sent since the last commit
    this.commitsOut = 0
    this.waiters = []
    this.pauses = new PauseCommitter()
    this.volume = new LiveLevel({ rate: MIC_RATE })
    this.votes = []                 // the newest frames' `voiced`: the volume learns from what stands out of the room
    this.levelFrames = []
    this.mic = null
    this.micLabel = ''
    this.stopped = false
    this.connecting = null
    this.why = ''                   // why the live words are off (the console)
  }

  get text() {
    return joinWords(this.fixed, this.steady.text)
  }

  /** One more phrase is fixed, with the right words where his list knows them misheard. */
  keep(words) {
    this.fixed = joinWords(this.fixed, this.deps.words.correct(words))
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
      const { words } = this.deps
      words.refresh()                       // not waited for: the ticket takes longer, and the last list does too
      const { token, model } = await this.deps.fetchTicket()
      if (this.stopped) return
      const s = new ScribeSession({
        url: ScribeProtocol.buildUrl(model, words.terms(KEYTERMS), true, MIC_RATE, { languages: LANGUAGES }),
        before: words.context,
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

  /** The mic's frame at a normal volume, and whether the words so far are due now (a pause). */
  hear(raw) {
    const frame = this.volume.apply(raw)
    const due = this.pauses.feed(frame)
    this.votes.push(this.pauses.voiced)
    if (this.votes.length === 3) {                          // 30 ms: the step the volume learns in
      this.volume.learn([this.votes.filter(Boolean).length >= 2 ? 1 : 0])
      this.votes = []
    }
    return { frame, due }
  }

  frames(raws) {
    if (this.stopped) return
    const heard = raws.map(f => this.hear(f))
    this.levelFrames.push(...heard.map(h => h.frame))
    if (this.levelFrames.length >= CHUNK_FRAMES) {
      this.onLevel(Math.min(1, rms(this.levelFrames) * 5))
      this.levelFrames = []
    }
    if (this.live && this.session?.isClosed) {
      this.live = false
      this.onNotice('The live words stopped; the rest is written when you stop.')
    }
    if (!this.live) {
      for (const { frame } of heard) {
        if (this.keptSamples >= MAX_KEPT_S * MIC_RATE) break
        this.kept.push(frame)
        this.keptSamples += frame.length
      }
      return
    }
    for (const { frame, due } of heard) {
      this.buf.push(frame)
      if (this.buf.length >= CHUNK_FRAMES) this.send(this.buf.splice(0))
      if (due) this.commit()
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
      if (this.steady.partial(this.tail)) this.onText(this.text)
    } else if (kind === 'committed_transcript_with_timestamps') {
      this.keep(this.steady.finish(m.text))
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
      // no final answer in time: the shown words stand, and the rest of the newest guess follows them
      this.keep(this.steady.finish(this.tail))
      this.tail = ''
    }
    this.session?.close()
    this.live = false
    if (this.keptSamples >= MIC_RATE * 0.3) {
      const words = await this.deps.transcribe(wavBlob(joinFrames(this.kept)), { micLabel: this.micLabel })
      this.kept = []
      this.keptSamples = 0
      this.keep(words)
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
