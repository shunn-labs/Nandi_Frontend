// ═══════════════════════════════════════════════════════════
//  ears.js  –  gate output → transcribed lines, paying only for speech
//
//  Port of the agent's ears/scribe.py (via Kotlin LiveEars.kt).
//
//  ElevenLabs Scribe realtime, the wire format (ScribeProtocol below):
//    wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=…&audio_format=pcm_16000
//        &commit_strategy=manual&include_language_detection=true&keyterms=Nandi[&multilang_mode=true]
//        [&language_code=hi&secondary_languages=en&secondary_languages=bn&include_timestamps=true]   (spec L-028)
//    send    {"message_type":"input_audio_chunk","audio_base_64":…,"commit":false,"sample_rate":16000}
//    commit  the same with "audio_base_64":"" and "commit":true
//    receive session_started | partial_transcript{text} |
//            committed_transcript_with_timestamps{text, language_code[, words: [{ text, type, logprob }]]} |
//            errors (auth_error, …)
//
//  ElevenLabs bills every second sent, silence included, and drops a socket
//  that gets no audio for a while. So instead of streaming the mic all day, a
//  session opens when the gate says someone started talking, gets the pre-roll
//  and the live audio in 100 ms chunks, commits when the stretch ends, waits
//  for the text and closes after a short linger; the next stretch reuses it if
//  it comes within the linger. A refused handshake with "400" in the error is
//  retried once without multilingual mode and the list of languages.
//
//  The session factory is injected (the browser's WebSocket adapter; tests use
//  a fake): sessionFactory(multilang, onMessage) → { connectMs, isClosed,
//  open(), send(bytes), commit(), close() } (see README.md).
//
//  keepAudio (spec L-011, voice ID): each stretch's frames, pre-roll included,
//  are kept (at most MAX_LINE_AUDIO_S) and handed over with its line as
//  line.audio, so the voice can be checked. Off unless a voice check is wired.
//  With the automatic volume on (level.js) that is the levelled sound; keepRaw also
//  keeps line.raw, the sound as the device sent it. A line says how it was heard:
//  how loud, what was added, how sure the transcriber was of its words (spec L-028).
// ═══════════════════════════════════════════════════════════

import { LiveGate } from './gate.js'
import { pyStrip } from './pyfmt.js'
import { errMessage, guard, isCancel, launch } from './scheduler.js'
import { Queue } from './queue.js'
import { HeardLine, str } from './types.js'

// Java's URLEncoder (application/x-www-form-urlencoded): only a-z A-Z 0-9 . - * _ stay as they are.
function formEncode(s) {
  return encodeURIComponent(s).replace(/[!'()~]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`).replace(/%20/g, '+')
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard base64 of bytes (no browser API needed). */
export function base64(bytes) {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8)
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63]
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '='
    out += '='
  }
  return out
}

/** PCM16 samples → little-endian bytes (Kotlin Pcm.toBytes). */
export function pcmBytes(samples) {
  const out = new Uint8Array(samples.length * 2)
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    out[2 * i] = v & 0xff
    out[2 * i + 1] = (v >> 8) & 0xff
  }
  return out
}

/** Little-endian bytes → PCM16 samples (Kotlin Pcm.fromBytes; an odd last byte is dropped). */
export function pcmFromBytes(bytes) {
  const out = new Int16Array(bytes.length >> 1)
  for (let i = 0; i < out.length; i++) out[i] = (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16
  return out
}

/** Int16Array frames → one Int16Array of n samples. */
function joinSamples(frames, n) {
  const out = new Int16Array(n)
  let at = 0
  for (const f of frames) {
    out.set(f, at)
    at += f.length
  }
  return out
}

function joinFrames(frames) {
  let n = 0
  for (const f of frames) n += f.length
  const all = new Int16Array(n)
  let o = 0
  for (const f of frames) {
    all.set(f, o)
    o += f.length
  }
  return pcmBytes(all)
}

export const ScribeProtocol = {
  URL: 'wss://api.elevenlabs.io/v1/speech-to-text/realtime',
  /** Send 100 ms per message. */
  CHUNK_FRAMES: 10,
  ERRORS: new Set(['error', 'auth_error', 'quota_exceeded', 'transcriber_error', 'input_error', 'invalid_request',
    'commit_throttled', 'unaccepted_terms', 'rate_limited', 'queue_overflow', 'resource_exhausted',
    'session_time_limit_exceeded', 'chunk_size_exceeded', 'insufficient_audio_activity']),

  /** languages (spec L-028): the ones he speaks, the main one first ([] = any); times: each word with its probability. */
  buildUrl(model, keyterms, multilang = true, micRate = 16000, { languages = [], times = false } = {}) {
    const params = [['model_id', model], ['audio_format', `pcm_${micRate}`], ['commit_strategy', 'manual'],
      ['include_language_detection', 'true']]
    for (const k of keyterms) params.push(['keyterms', k])
    if (multilang) params.push(['multilang_mode', 'true'])
    if (languages.length) params.push(['language_code', languages[0]])
    for (const l of languages.slice(1)) params.push(['secondary_languages', l])
    if (times) params.push(['include_timestamps', 'true'])
    return `${ScribeProtocol.URL}?${params.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join('&')}`
  },

  /**
   * One audio message (bytes: Uint8Array of PCM16); commit = the empty "now transcribe" message.
   * before (spec L-031): what was said before, to tune the transcriber to his words; only a connection's first message may have it.
   */
  chunkMessage(bytes, commit = false, micRate = 16000, before = '') {
    return JSON.stringify({
      message_type: 'input_audio_chunk',
      audio_base_64: bytes.length ? base64(bytes) : '',
      commit,
      sample_rate: micRate,
      ...(before ? { previous_text: before } : {}),
    })
  },
}

/** The longest stretch kept for voice ID (the voice server takes at most 15 s). */
export const MAX_LINE_AUDIO_S = 15
/** A word the transcriber was less sure of than this (ln(probability)) counts as doubtful: about 1 in 3. */
const DOUBTFUL = -1.0

/** How sure the transcriber was of a line (spec L-028): the mean over its words, and the doubtful ones; nulls without word times. */
export function readable(words) {
  const said = (Array.isArray(words) ? words : [])
    .filter(w => w != null && w.type === 'word' && typeof w.logprob === 'number' && Number.isFinite(w.logprob))
  if (!said.length) return { sure: null, unclear: null }
  return { sure: said.reduce((n, w) => n + w.logprob, 0) / said.length,
    unclear: said.filter(w => w.logprob < DOUBTFUL).map(w => pyStrip(String(w.text ?? ''))).filter(t => t !== '') }
}

/** Loudness of a stretch's loud part as the mic gave it (dBFS), and what was added to it; nulls when nothing was kept. */
function loudness(frames) {
  if (!frames.length) return { db: null, gainDb: null }
  const all = frames.map(f => [LiveGate.levelDb(f), f.gainDb ?? null]).sort((a, b) => a[0] - b[0])
  const [db, gainDb] = all[Math.min(all.length - 1, Math.floor(0.8 * all.length))]
  return { db: db - (gainDb ?? 0), gainDb }
}

export class LiveEars {
  constructor({ meter, timing, onPartial, onLine, onNotice, clock, sessionFactory, scheduler, signal, onError,
    keepAudio = false, keepRaw = false, micRate = 16000 }) {
    if (!scheduler) throw new Error('LiveEars needs the scheduler that the page pumps')
    this.meter = meter
    this.timing = timing
    this.onPartial = onPartial
    this.onLine = onLine
    this.onNotice = onNotice
    this.clock = clock
    this.sessionFactory = sessionFactory
    this.scheduler = scheduler
    this.signal = signal
    this.onError = onError
    this.multilang = true
    /** His word list goes along (spec L-031), until the transcriber refuses a request. */
    this.withWords = true
    this.queue = new Queue()
    this.session = null
    this.buf = []
    this.stretchStarted = 0
    this.pending = []
    this.linger = null
    this.task = null
    this.failures = 0
    this.keepAudio = keepAudio
    this.keepRaw = keepRaw
    this.maxAudioSamples = MAX_LINE_AUDIO_S * micRate
    /** The open stretch's frames (keepAudio), and how many samples they hold. */
    this.kept = []
    this.keptSamples = 0
  }

  /** keepAudio: the open stretch's frames, up to MAX_LINE_AUDIO_S. */
  keep(frames, fresh = false) {
    if (!this.keepAudio) return
    if (fresh) {
      this.kept = []
      this.keptSamples = 0
    }
    for (const f of frames) {
      if (this.keptSamples + f.length > this.maxAudioSamples) break
      this.kept.push(f)
      this.keptSamples += f.length
    }
  }

  /** Called for every gate result. */
  feed(out) {
    if (out.start) this.queue.send({ kind: 'start', t: this.clock(), frames: [...out.frames] })
    else if (out.frames.length) this.queue.send({ kind: 'audio', t: 0, frames: [...out.frames] })
    if (out.end) this.queue.send({ kind: 'end', t: this.clock(), frames: [] })
  }

  /** Listening: stretches from the gate go to the transcriber (false while asleep). */
  get listening() {
    return this.task?.isActive === true
  }

  start() {
    if (this.listening) return                                  // already listening (a wake after a wake)
    this.task = launch(sig => this.run(sig), { signal: this.signal, onError: this.onError })
  }

  /** Stops listening. A later start() begins clean: an open stretch is cut, never sent. */
  async stop() {
    if (this.task) this.task.cancel()
    this.task = null
    if (this.linger) this.linger.cancel()
    this.linger = null
    this.queue.clear()                                          // dropped
    this.pending.length = 0
    this.kept = []
    this.keptSamples = 0
    await this.dropSession()
  }

  async run(signal) {
    for (;;) {
      const item = await this.queue.receiveOrNull(signal)
      if (item === null) return
      try {
        if (item.kind === 'start') {
          this.keep(item.frames, true)
          await this.onStart(item.t, item.frames, signal)
        } else if (item.kind === 'audio') {
          this.keep(item.frames)
          await this.sendFrames(item.frames)
        } else await this.onEnd(item.t)
      } catch (e) {
        if (isCancel(e)) throw e
        this.failures++
        this.onNotice(`Transcriber problem: ${errMessage(e)}`)
        await this.dropSession()
      }
    }
  }

  async onStart(t, frames, signal) {
    if (this.linger) this.linger.cancel()
    this.linger = null
    this.stretchStarted = t - this.timing.prerollMs / 1000
    const s = this.session
    if (s == null || s.isClosed) await this.openSession(signal)
    await this.sendFrames(frames)
  }

  async openSession(signal) {
    for (let attempt = 0; attempt <= 1; attempt++) {
      const s = this.sessionFactory(this.multilang, (msg) => {
        launch(() => this.onMessage(msg), { signal: this.signal, onError: this.onError })
      }, this.withWords)
      try {
        await guard(s.open(signal), signal)
        this.session = s
        this.meter.sttConnected(s.connectMs)
        return
      } catch (e) {
        if (isCancel(e)) {
          // stopped while connecting (Kotlin's session cancels its own socket): close it here
          Promise.resolve().then(() => s.close()).catch(() => {})
          throw e
        }
        // an unknown multilingual flag is the likeliest reason for a refused handshake
        if (attempt === 0 && this.multilang && errMessage(e).includes('400')) {
          this.multilang = false
          this.onNotice('Transcriber refused the languages; using automatic language only')
          continue
        }
        throw e
      }
    }
  }

  async sendFrames(frames) {
    const s = this.session
    if (!s) return
    if (!frames.length) return
    this.buf.push(...frames)
    while (this.buf.length >= ScribeProtocol.CHUNK_FRAMES) {
      const chunk = joinFrames(this.buf.splice(0, ScribeProtocol.CHUNK_FRAMES))
      await s.send(chunk)
      this.meter.sttSent(chunk.length)
    }
  }

  async onEnd(t) {
    const s = this.session
    if (!s) return
    if (this.buf.length) {
      const chunk = joinFrames(this.buf)
      this.buf.length = 0
      await s.send(chunk)
      this.meter.sttSent(chunk.length)
    }
    await s.commit()
    const has = this.keepAudio && this.kept.length > 0
    const audio = has ? joinSamples(this.kept, this.keptSamples) : null
    const raw = has && this.keepRaw ? joinSamples(this.kept.map(f => f.raw ?? f), this.keptSamples) : null
    const loud = loudness(has ? this.kept : [])
    this.kept = []
    this.keptSamples = 0
    this.pending.push({ started: this.stretchStarted, ended: t, committed: this.clock(), audio, raw, ...loud })
    this.linger = launch(sig => this.closeLater(sig), { signal: this.signal, onError: this.onError })
  }

  async closeLater(signal) {
    await this.scheduler.sleep(Math.trunc(this.timing.lingerS * 1000) / 1000, signal)
    const deadline = this.clock() + this.timing.finalWaitS
    while (this.pending.length && this.clock() < deadline) await this.scheduler.sleep(0.1, signal)
    if (this.pending.length) {
      this.pending.length = 0
      this.onNotice('A sentence got no transcript (timeout)')
    }
    this.linger = null
    await this.dropSession()
  }

  async dropSession() {
    const s = this.session
    this.session = null
    this.buf.length = 0
    if (s) await s.close()
  }

  onMessage(msg) {
    const kind = str(msg, 'message_type')
    if (kind === 'partial_transcript') {
      const text = pyStrip(str(msg, 'text'))
      if (text) this.onPartial(text)
    } else if (kind === 'committed_transcript_with_timestamps') {
      const text = pyStrip(str(msg, 'text'))
      const now = this.clock()
      const p = this.pending.shift() ?? { started: now, ended: now, committed: now }
      if (text) {
        const line = new HeardLine(text, str(msg, 'language_code'), p.started, p.ended, (this.clock() - p.committed) * 1000,
          p.audio ?? null)
        line.raw = p.raw ?? null
        line.db = p.db ?? null
        line.gainDb = p.gainDb ?? null
        Object.assign(line, readable(msg.words))
        this.meter.sttFinal(line.sttMs)
        this.onLine(line)
      }
    } else if (ScribeProtocol.ERRORS.has(kind)) {
      const err = str(msg, 'error') || str(msg, 'message') || kind
      this.onNotice(`Transcriber: ${kind}: ${err}`)
      if (kind === 'invalid_request' && this.withWords) {
        this.withWords = false                                    // the next line goes without: a word never keeps her deaf
        this.onNotice('The next lines go without the word list')
      }
    }
  }
}
