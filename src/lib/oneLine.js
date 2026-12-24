// ═══════════════════════════════════════════════════════════
//  oneLine.js  –  his next sentence, from this page's mic (Munshi, Live off)
//
//  munshi.js says a card's question and then wants one spoken sentence. This
//  module opens the mic, finds where a sentence starts and ends with Live's own
//  speech gate (live/gate.js on the Silero detector, live/web/vad.js), and sends
//  only that piece to the voice server (POST /v1/stt, with the voice check). So
//  silence and noise never leave the page, and the mic is open only while a card
//  is being asked.
//
//    open()     the mic and the detector, while the question is still being said:
//               the first word of a quick answer is not lost to an opening mic
//    listen()   from now on a sentence counts. One that began over her last word
//               counts too, if he was still speaking when she was done (her own echo
//               is not); it is sent whole, never cut ("don't | send it")
//    close()    the mic is off again
//
//  A sentence ends with 0.8 s of quiet. Time up while he is speaking: he may
//  finish. Another voice (the server's 403), or no words in it: it goes on
//  listening. While another line of hers plays here (deaf()), nothing counts.
//  Plain logic: the mic, the detector and the server are injected (oneLine.test.js).
// ═══════════════════════════════════════════════════════════

import { LiveGate } from './live/gate.js'
import { syncVad } from './live/web/vad.js'
import { joinFrames, wavBlob } from './dictation.js'

const FRAME_MS = 10
/** This much quiet ends a sentence ("haan … bhej do" stays one). */
export const HANG_MS = 800
const PREROLL_MS = 500
/** After her last word, her echo may still ring this long: speech that ends sooner is not his answer. */
export const EARLY_MS = 200
const ECHO_TAIL_S = 0.15
/** The longest sentence sent in one piece (a free answer: "write to him that …"). */
const MAX_LINE_MS = 45000
/** Time up while he is speaking: this much more at most. */
const OVERTIME_MS = 25000
/** Audio kept while the detector is still loading (the first card of a visit). */
const MAX_WAITING_FRAMES = 1000

/** Names of getUserMedia errors that mean "no microphone for this page". */
const NO_MIC = new Set(['NotAllowedError', 'NotFoundError', 'NotReadableError', 'NotSupportedError', 'OverconstrainedError', 'SecurityError'])

/**
 * deps:
 *   openMic({ onFrames, onEnded })  → Promise of { stop(), label }: 10 ms frames, 16 kHz (live/web/mic.js)
 *   loadVad()                       → Promise of a SileroVad (kept for the next card)
 *   hearLine(blob, { micLabel })    → Promise of { text, lang, voice }; throws with `status` (audioRecorder.js)
 *   deaf()                          Nandi is saying something on this page right now
 *   timers, now                     tests pass fakes
 */
export function createEars({
  openMic, loadVad, hearLine, deaf = () => false,
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
  now = () => Date.now(),
}) {
  let session = null            // the open mic
  let detector = null           // the loaded speech detector (a promise)
  let detectorTurn = Promise.resolve()
  let win = null                // the listening going on
  let reading = Promise.resolve()

  // ── the mic and the detector ──────────────────────────────────────

  function loadDetector() {
    if (!detector) {
      detector = loadVad()
      detector.catch(() => { detector = null })      // tried again for the next card
    }
    return detector
  }

  /** One frame at a time through the detector: it keeps a state between frames. */
  function probsOf(s, frame) {
    const p = detectorTurn.then(() => (s.closed ? [] : s.vad.process(frame)))
    detectorTurn = p.catch(() => {})
    return p
  }

  async function start(s) {
    const mic = openMic({ onFrames: (frames) => arrived(s, frames), onEnded: () => lost(s) })
    mic.catch(() => {})                              // told below, also when the detector is not there yet
    try {
      const vad = await loadDetector()
      const facade = syncVad(vad)
      const gate = new LiveGate({ vad: facade, prerollMs: PREROLL_MS, hangMs: HANG_MS, echoTailS: ECHO_TAIL_S, clock: () => now() / 1000 })
      gate.setBotActive(true)
      vad.reset()
      Object.assign(s, { vad, facade, gate })
      s.mic = await mic
    } catch (err) {
      s.closed = true
      if (session === s) session = null
      mic.then((m) => m.stop(), () => {})
      throw err
    }
    if (s.closed) s.mic.stop()                       // closed while it was opening
    else pump(s)
  }

  function open() {
    if (session) return session.ready
    const s = { mic: null, vad: null, facade: null, gate: null, queue: [], pumping: false, closed: false, line: null, ready: null }
    session = s
    s.ready = start(s)
    s.ready.catch(() => {})                          // listen() tells it; open() alone has nobody to tell
    return s.ready
  }

  function lost(s) {
    if (s.closed) return
    if (win) end(win, 'no_mic')
    if (session === s) close()
  }

  function close() {
    if (win) silence(win)
    const s = session
    session = null
    if (!s) return
    s.closed = true
    s.queue = []
    s.line = null
    if (s.mic) s.mic.stop()
  }

  // ── what the mic hears ────────────────────────────────────────────

  function arrived(s, frames) {
    if (s.closed) return
    const at = now()
    frames.forEach((frame, i) => s.queue.push({ frame, at: at - (frames.length - 1 - i) * FRAME_MS }))
    while (s.queue.length > MAX_WAITING_FRAMES) s.queue.shift()
    pump(s)
  }

  async function pump(s) {
    if (s.pumping || !s.gate || s.closed) return
    s.pumping = true
    try {
      while (s.queue.length && !s.closed) {
        const { frame, at } = s.queue.shift()
        const probs = await probsOf(s, frame)
        if (s.closed) break
        s.facade.set(probs)
        heard(s, frame, at)
      }
    } catch (err) {
      console.warn('[munshi] the speech detector failed:', err)
      if (win) end(win, 'failed')
      if (session === s) close()
    } finally {
      s.pumping = false
    }
  }

  function heard(s, frame, at) {
    const w = win
    const hers = !!w && deaf()                       // another line of hers plays meanwhile
    if (hers) {
      w.since = at
      if (s.line) s.line.spoilt = true
    }
    const gate = s.gate
    if (gate.bot !== (!w || hers)) gate.setBotActive(!w || hers)
    const out = gate.feed(frame)
    if (out.start) s.line = { frames: [], began: at, spoke: at, spoilt: hers }
    const line = s.line
    if (line) {
      line.frames.push(...out.frames)
      if (gate.quiet === 0) line.spoke = at
      if (out.start && w) hearing(w, true)
      if (out.end || line.frames.length * FRAME_MS >= MAX_LINE_MS || (w && at >= w.until + OVERTIME_MS)) {
        s.line = null
        if (!out.end) gate.reset()                   // cut here: the gate starts afresh
        if (w) lineOver(s, w, line)
      }
    }
    if (w && at >= w.until && !s.line && !w.reading) end(w, 'time')
  }

  function lineOver(s, w, line) {
    hearing(w, false)
    // Her own last words, or his that were over before she was: not an answer to the question.
    if (line.spoilt || line.spoke < w.since + EARLY_MS) return
    const clip = wavBlob(joinFrames(line.frames))
    const micLabel = (s.mic && s.mic.label) || ''
    w.reading++
    reading = reading.then(() => read(w, clip, micLabel))
  }

  async function read(w, clip, micLabel) {
    try {
      if (w.over) return
      const got = await hearLine(clip, { micLabel })
      const text = String((got && got.text) || '').trim()
      if (!w.over && /[\p{L}\p{N}]/u.test(text)) w.on.onWords?.(text, got)
    } catch (err) {
      if (w.over) return
      if (err && err.status === 403) { w.on.onOther?.(); return }      // somebody else's voice
      console.warn('[munshi] the answer could not be read:', err?.userMessage || err)
      end(w, 'failed')
    } finally {
      w.reading--
    }
  }

  // ── a listening ───────────────────────────────────────────────────

  function hearing(w, on) {
    if (w.over || w.hearing === on) return
    w.hearing = on
    w.on.onHearing?.(on)
  }

  function silence(w) {
    w.over = true
    timers.clearTimeout(w.timer)
    if (win === w) win = null
  }

  function end(w, why) {
    if (w.over) return
    silence(w)
    w.on.onEnded?.(why)
  }

  /**
   * Listens for `seconds`. onWords(text, { text, lang, voice }) for each sentence in his voice, and it goes on;
   * onOther() for a sentence in somebody else's; onHearing(bool) while somebody speaks; onEnded(why) once, when
   * it is over by itself: 'time' | 'no_mic' | 'failed'. quietMs: how long ago her last word was over.
   */
  function listen(seconds, { quietMs = 0, ...on } = {}) {
    if (win) silence(win)
    const w = { on, over: false, hearing: false, reading: 0, since: now() - quietMs, until: Infinity, timer: null }
    win = w
    open().then(() => {
      if (w.over) return
      w.until = now() + seconds * 1000
      w.timer = timers.setTimeout(() => end(w, 'time'), seconds * 1000 + 2 * OVERTIME_MS)      // a mic that sends nothing
      if (session && session.line) hearing(w, true)
    }, (err) => {
      console.warn('[munshi] no microphone:', err?.name || '', err?.message || err)
      end(w, NO_MIC.has(err?.name) ? 'no_mic' : 'failed')
    })
    return { stop: () => { if (!w.over) silence(w) } }
  }

  return { open: () => { open().catch(() => {}) }, listen, close }
}
