// ═══════════════════════════════════════════════════════════
//  level.js  –  automatic volume: a quiet or distant voice at a normal level
//
//  Spec L-028. From the chair the webcam hears him at -35 to -40 dBFS, from
//  across the room below -50; the speech gate, the transcriber and the voice
//  check want about -26. Every awake frame goes through here before all three:
//
//    clean    the microphone's constant offset and the low hum go (80 Hz high-pass);
//             the C270's offset alone reads as -38 dBFS of "room"
//    learn    the speaker's level, only from windows the speech detector calls
//             speech: quickly when a stretch begins, slowly inside it; not while
//             Nandi talks, so its own echo is never made louder than it is
//    gain     what brings that level to the target: 0 to +30 dB, rising 60 dB a
//             second, falling at once
//    limit    a frame never goes over -1 dBFS
//
//  It cannot make a voice clearer than the room allows: the room's noise rises with it.
//
//  apply(frame) gives a new Int16Array; its `raw` is the frame as the device sent it (the kept
//  recordings are raw) and its `gainDb` what was added. Then the speech detector hears it, and learn(probabilities) is told what it said.
//  prime(frames) at a wake: "hey Nandi" is in the kept 2 s, so the first sentence is already at the right level.
// ═══════════════════════════════════════════════════════════

const SILENT_DB = -90

const dbOf = power => (power > 0 ? Math.max(SILENT_DB, 10 * Math.log10(power) - 20 * Math.log10(32768)) : SILENT_DB)
const ampOf = db => 10 ** (db / 20)

/** A second-order Butterworth high-pass, one sample at a time over a frame (its state goes on to the next frame). */
export class HighPass {
  constructor(hz, rate) {
    const w = 2 * Math.PI * hz / rate
    const c = Math.cos(w)
    const alpha = Math.sin(w) / Math.SQRT2
    const a0 = 1 + alpha
    this.b0 = (1 + c) / 2 / a0
    this.b1 = -(1 + c) / a0
    this.a1 = -2 * c / a0
    this.a2 = (1 - alpha) / a0
    this.x1 = null
    this.x2 = 0
    this.y1 = 0
    this.y2 = 0
  }

  /** The frame without its offset and hum, as numbers (not rounded, not limited). */
  run(frame) {
    const out = new Float32Array(frame.length)
    if (this.x1 === null) {                          // the first sample ever: as if the offset had always been there
      this.x1 = frame.length ? frame[0] : 0
      this.x2 = this.x1
    }
    let { x1, x2, y1, y2 } = this
    for (let i = 0; i < frame.length; i++) {
      const x = frame[i]
      const y = this.b0 * (x + x2) + this.b1 * x1 - this.a1 * y1 - this.a2 * y2
      out[i] = y
      x2 = x1
      x1 = x
      y2 = y1
      y1 = y
    }
    this.x1 = x1
    this.x2 = x2
    this.y1 = y1
    this.y2 = y2
    return out
  }
}

function power(x) {
  let s = 0
  for (let i = 0; i < x.length; i++) s += x[i] * x[i]
  return x.length ? s / x.length : 0
}

export class LiveLevel {
  /**
   * targetDb    where the speaker's level is brought to
   * startDb     the speaker's level assumed before anyone has spoken (a webcam at arm's length)
   * speechProb  the speech detector's word for "speech"
   * freshAfter  windows without speech after which the next speech is learned quickly again (~1 s)
   */
  constructor({ rate = 16000, targetDb = -26, maxGainDb = 30, startDb = -38, speechProb = 0.5, freshAfter = 30,
    slow = 1 / 30, prior = 2, upDb = 0.6, downDb = 3, ceilingDb = -1, highPassHz = 80 } = {}) {
    this.rate = rate
    this.targetDb = targetDb
    this.maxGainDb = maxGainDb
    this.speechProb = speechProb
    this.freshAfter = freshAfter
    this.slow = slow
    this.prior = prior
    this.upDb = upDb
    this.downDb = downDb
    this.ceiling = 32768 * ampOf(ceilingDb)
    this.highPassHz = highPassHz
    this.filter = new HighPass(highPassHz, rate)
    /** The speaker's level as the microphone gives it (dBFS), and what is added to it now (dB). */
    this.speechDb = startDb
    this.gainDb = this.wanted()
    this.amp = ampOf(this.gainDb)
    this.n = 0
    this.quiet = freshAfter
    this.sum = 0
    this.count = 0
  }

  /** The gain this speaker needs. */
  wanted() {
    return Math.min(this.maxGainDb, Math.max(0, this.targetDb - this.speechDb))
  }

  /** One frame → the same frame, cleaned and levelled. */
  apply(frame) {
    const x = this.filter.run(frame)
    let peak = 0
    for (let i = 0; i < x.length; i++) {
      this.sum += x[i] * x[i]
      const a = x[i] < 0 ? -x[i] : x[i]
      if (a > peak) peak = a
    }
    this.count += x.length

    const want = this.wanted()
    this.gainDb = want > this.gainDb ? Math.min(want, this.gainDb + this.upDb) : Math.max(want, this.gainDb - this.downDb)
    let amp = ampOf(this.gainDb)
    if (peak * amp > this.ceiling) {                 // too loud for this gain (someone came close): down now
      amp = this.ceiling / peak
      this.gainDb = Math.max(0, 20 * Math.log10(amp))
    }

    const out = new Int16Array(x.length)
    const ramp = Math.max(1, x.length >> (amp < this.amp ? 3 : 0))      // a rise takes the frame, a fall 1 ms of it
    for (let i = 0; i < x.length; i++) {
      const g = i < ramp ? this.amp + (amp - this.amp) * (i + 1) / ramp : amp
      const v = x[i] * g
      out[i] = Math.round(v > this.ceiling ? this.ceiling : v < -this.ceiling ? -this.ceiling : v)
    }
    this.amp = amp
    out.raw = frame
    out.gainDb = this.gainDb
    return out
  }

  /**
   * What the speech detector said about the windows that ended with the last frame (often none).
   * hold = true while Nandi talks: nothing is learned, the gain stays.
   */
  learn(probs, hold = false) {
    if (!probs.length) return
    const db = dbOf(this.count ? this.sum / this.count : 0)
    this.sum = 0
    this.count = 0
    if (hold) return
    for (const p of probs) {
      if (p >= this.speechProb) {
        if (this.quiet >= this.freshAfter) this.n = 0                    // a new stretch, perhaps from another place
        this.quiet = 0
        this.n++
        this.speechDb += Math.max(this.slow, 1 / (this.n + this.prior)) * (db - this.speechDb)
      } else this.quiet++
    }
  }

  /**
   * The kept audio of a wake (raw frames): "hey Nandi" is in it, so its loud part is his level now. Left as it
   * was when nothing in it stands out of the room (a button woke Live in a quiet room).
   */
  prime(frames) {
    if (frames.length < 20) return false
    const f = new HighPass(this.highPassHz, this.rate)
    const db = frames.map(x => dbOf(power(f.run(x)))).sort((a, b) => a - b)
    const at = q => db[Math.min(db.length - 1, Math.floor(q * db.length))]
    const loud = at(0.8)
    if (loud - at(0.2) < 8) return false
    this.speechDb = loud
    this.gainDb = this.wanted()
    this.amp = ampOf(this.gainDb)
    this.n = this.prior + 3
    this.quiet = 0
    return true
  }
}
