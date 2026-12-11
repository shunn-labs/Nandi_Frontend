// ═══════════════════════════════════════════════════════════
//  wake.js  –  "hey Nandi" while Live sleeps, in the page
//
//  The asleep ears (../asleepEars.js) ask a wake word synchronously, one
//  10 ms frame at a time: { feed(frame) → a score when it fired, else null,
//  reset() }. The phone answers with its WakeWordDetector (Kotlin, in step);
//  here the same openWakeWord models run on onnxruntime-web (WebAssembly, one
//  thread, the runtime Silero already loaded), which only answers
//  asynchronously. So LiveWakeWord sits in between:
//
//    frames ─► + faint dither ─► 1280-sample chunks (80 ms) ─► one run at a time
//              (melspectrogram → embedding → hey_nandi: ../../wakeword/oww.js)
//                                      │ a wake
//                                      ▼
//              reported by the next feed(): at most one chunk (80 ms) plus
//              the run late; the asleep ears keep 2 s before it, so nothing
//              of "hey Nandi" is lost
//
//  - Dither (±3 LSB): exact digital silence makes the log-mel front end
//    misbehave and can produce false wakes (Pi client finding; voice mode's
//    WakeListener does the same).
//  - At most 6 chunks wait for the models (a slow machine): more are dropped
//    rather than building an ever-growing delay.
//  - reset() (Live went back to sleep) starts a new generation: runs queued
//    or in flight from before are dropped, and the detector starts fresh
//    before its next run, so nothing heard while awake counts.
//  - The threshold may be a function: read before every run, so the wake
//    sensitivity in Settings applies at once (null = the model's own).
// ═══════════════════════════════════════════════════════════

import { CHUNK, WakeWordDetector } from '../../wakeword/oww.js'

/** Dither, in 16-bit steps (±3 LSB). */
export const DITHER_LSB = 3
/** Chunks that may wait for the models before audio is dropped. */
export const MAX_BACKLOG = 6
/** The model files, in the model's folder (public/wakeword/<version>/). */
export const WAKE_FILES = Object.freeze({ melspec: 'melspectrogram.onnx', embedding: 'embedding_model.onnx', model: 'hey_nandi.onnx' })

export class LiveWakeWord {
  /**
   * detector   a WakeWordDetector (or anything with process(chunk) → [{ score, wake }], reset(), opts)
   * threshold  null (the detector's own), a number, or () => number | null
   */
  constructor(detector, { threshold = null, maxBacklog = MAX_BACKLOG, dither = DITHER_LSB, random = Math.random,
    onScore = null, onError = (e) => console.warn('[live] wake word:', e) } = {}) {
    this.detector = detector
    this.baseThreshold = detector.opts ? detector.opts.threshold : null
    this.threshold = threshold
    this.maxBacklog = maxBacklog
    this.dither = dither
    this.random = random
    this.onScore = onScore
    this.onError = onError
    this.buf = new Int16Array(CHUNK)
    this.n = 0
    this.gen = 0
    this.resetDue = false
    this.chain = Promise.resolve()
    this.backlog = 0
    this.fired = null
    this.closed = false
    /** Counters (the lab, the CPU check): chunks run, chunks dropped, the last and the highest score. */
    this.runs = 0
    this.dropped = 0
    this.lastScore = 0
    this.top = 0
  }

  /** One 10 ms frame (Int16Array, 16 kHz). A score if "hey Nandi" was heard since the last call, else null. */
  feed(frame) {
    if (this.closed) return null
    for (let i = 0; i < frame.length; i++) {
      let x = frame[i]
      if (this.dither) x = Math.max(-32768, Math.min(32767, Math.round(x + (this.random() * 2 - 1) * this.dither)))
      this.buf[this.n++] = x
      if (this.n === CHUNK) this.flush()
    }
    const s = this.fired
    this.fired = null
    return s
  }

  flush() {
    const chunk = this.buf
    this.buf = new Int16Array(CHUNK)
    this.n = 0
    if (this.backlog >= this.maxBacklog) {
      this.dropped++
      return
    }
    this.backlog++
    const gen = this.gen
    this.chain = this.chain.then(() => this.run(chunk, gen))
  }

  async run(chunk, gen) {
    try {
      if (this.closed || gen !== this.gen) return
      if (this.resetDue) {
        this.resetDue = false
        this.detector.reset()
      }
      if (this.detector.opts) {
        const t = typeof this.threshold === 'function' ? this.threshold() : this.threshold
        this.detector.opts.threshold = t ?? this.baseThreshold
      }
      const results = await this.detector.process(chunk)
      this.runs++
      if (this.closed || gen !== this.gen) return
      for (const r of results) {
        this.lastScore = r.score
        if (r.score > this.top) this.top = r.score
        if (this.onScore) this.onScore(r.score)
        if (r.wake && this.fired == null) this.fired = r.score
      }
    } catch (e) {
      this.onError(e)
    } finally {
      this.backlog--
    }
  }

  /** Starts fresh (Live went back to sleep): nothing heard before counts. */
  reset() {
    this.gen++
    this.n = 0
    this.fired = null
    this.resetDue = true
  }

  /** Resolves when every chunk handed over so far has run (the tests, the lab). */
  idle() {
    return this.chain
  }

  /** Live is off: nothing more is run or reported; the models are released once the last run ends. */
  close() {
    if (this.closed) return
    this.closed = true
    this.gen++
    this.fired = null
    const d = this.detector
    this.chain = this.chain.then(() => {
      for (const s of [d.mel, d.emb, d.clf]) {
        try {
          const p = s && s.release && s.release()
          if (p && typeof p.catch === 'function') p.catch(() => {})
        } catch { /* already released */ }
      }
    })
  }
}

/**
 * Loads the wake word for Live: onnxruntime-web (loadOrt() → the module, shared with Silero), the three
 * model files from modelDir, and the model's own settings (meta: threshold, patience, debounce_s from its
 * .json). Resolves with a LiveWakeWord; rejects when a file is missing (Live then wakes by button only).
 */
export async function loadLiveWakeWord({ loadOrt, modelDir, meta = {}, fetch = globalThis.fetch, ...opts }) {
  const ort = await loadOrt()
  const bytes = async (name) => {
    const r = await fetch(modelDir + name)
    if (!r.ok) throw new Error(`the wake word model did not load (${name}: HTTP ${r.status})`)
    return new Uint8Array(await r.arrayBuffer())
  }
  const [melspec, embedding, model] = await Promise.all([WAKE_FILES.melspec, WAKE_FILES.embedding, WAKE_FILES.model].map(bytes))
  const detector = new WakeWordDetector(ort, {
    melspec, embedding, model,
    threshold: Number(meta.threshold) || 0.99,
    patience: Number(meta.patience) || 1,
    debounceMs: (Number(meta.debounce_s) || 1.5) * 1000,
  })
  await detector.init()
  return new LiveWakeWord(detector, opts)
}
