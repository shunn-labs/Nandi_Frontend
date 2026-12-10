// ═══════════════════════════════════════════════════════════
//  vad.js  –  Silero VAD in the page (the app's SileroVad.kt)
//
//  Silero VAD (ONNX, public/live/silero_vad.onnx, see SOURCE.md there) on
//  onnxruntime-web's WebAssembly build, one thread. Fed 10 ms at a time:
//  512-sample windows plus 64 samples of context from the previous window,
//  a recurrent state, and a state reset after 5 s of quiet so long
//  non-speech can't numb it (Pi client vad.py → pipecat's copy → Kotlin).
//
//  The browser runs the model asynchronously, while the core's gate asks
//  its VAD synchronously ({ feed(frame) → probabilities }). So the engine
//  awaits process(frame) for each frame and hands the result to the gate
//  through syncVad(): same windows, same order, same numbers.
// ═══════════════════════════════════════════════════════════

export const RATE = 16000
export const WINDOW = 512
export const CONTEXT = 64
/** Windows of quiet (p < 0.15) before the state is reset: int(5 s × 16000 / 512) = 156. */
export const RESET_AFTER = Math.trunc(5.0 * RATE / WINDOW)
const QUIET = Math.fround(0.15)

export class SileroVad {
  /** ort: onnxruntime-web (for its Tensor); session: an InferenceSession on the model. */
  constructor({ ort, session }) {
    this.ort = ort
    this.session = session
    this.state = new Float32Array(2 * 128)
    this.context = new Float32Array(CONTEXT)
    this.buf = new Float32Array(WINDOW)
    this.bufN = 0
    this.quiet = 0
    this.prob = 0
    this.sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(RATE)]), [])
    this.outProb = session.outputNames ? session.outputNames[0] : 'output'
    this.outState = session.outputNames ? session.outputNames[1] : 'stateN'
  }

  reset() {
    this.state = new Float32Array(2 * 128)
    this.context = new Float32Array(CONTEXT)
  }

  async window(x) {
    const T = this.ort.Tensor
    const inp = new Float32Array(CONTEXT + WINDOW)
    inp.set(this.context, 0)
    inp.set(x, CONTEXT)
    const r = await this.session.run({
      input: new T('float32', inp, [1, inp.length]),
      state: new T('float32', this.state, [2, 1, 128]),
      sr: this.sr,
    })
    const p = Math.fround(r[this.outProb].data[0])
    this.state = Float32Array.from(r[this.outState].data)
    this.context = inp.slice(inp.length - CONTEXT)
    this.quiet = p < QUIET ? this.quiet + 1 : 0
    if (this.quiet >= RESET_AFTER) {
      this.reset()
      this.quiet = 0
    }
    return p
  }

  /** 16 kHz audio in; the probability of every window it completed (often none). */
  async process(frame) {
    const probs = []
    for (let i = 0; i < frame.length; i++) {
      this.buf[this.bufN++] = frame[i] / 32768
      if (this.bufN === WINDOW) {
        this.bufN = 0
        this.prob = await this.window(this.buf)
        probs.push(this.prob)
      }
    }
    return probs
  }

  close() {
    try {
      const p = this.session.release && this.session.release()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* already released */ }
  }
}

/**
 * The gate's synchronous VAD in front of an async one: set(probs) before gate.feed(frame), and the
 * gate's vad.feed(frame) returns exactly those probabilities.
 */
export function syncVad(vad) {
  let pending = []
  return {
    set(probs) { pending = probs },
    feed() {
      const p = pending
      pending = []
      return p
    },
    reset() { vad.reset() },
  }
}

/** Loads onnxruntime-web (loadOrt() → the module) and the model from modelUrl; resolves with a SileroVad. */
export async function loadSileroVad({ loadOrt, modelUrl, fetch = globalThis.fetch }) {
  const ort = await loadOrt()
  const r = await fetch(modelUrl)
  if (!r.ok) throw new Error(`the speech detector model did not load (HTTP ${r.status})`)
  const bytes = new Uint8Array(await r.arrayBuffer())
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
  return new SileroVad({ ort, session })
}
