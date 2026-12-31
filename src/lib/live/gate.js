// ═══════════════════════════════════════════════════════════
//  gate.js  –  the speech gate: what is worth paying to transcribe
//
//  Port of the agent's ears/gate.py (via Kotlin LiveGate.kt), itself the Pi
//  client's barge-in gate, tuned on real hardware:
//
//    a speech window = VAD >= 0.5 AND level >= max(-50 dBFS, noise floor + 10 dB)
//                      (+ while Nandi talks: >= its leftover echo + 12 dB; and with the automatic
//                      volume on (level.js) the -50 dBFS count as the mic gave them, so her echo is
//                      not let through just because it was made louder)
//    a stretch opens = 3 of the last 6 windows (~200 ms) are speech, one of them
//                      clearly (>= 0.8): the 600 ms pre-roll goes first, then live audio
//    it closes       = no speech for the hang time (700 ms; 1.2 s while dictating)
//
//  While Nandi talks: speech in 2 of 6 windows → "you started talking"; 5 of the
//  last 10 → "barge". Neither changes Nandi's voice (its own echo trips them
//  too); only transcribed words stop it (the conductor). Only stretches go to
//  the transcriber: silence and noise never leave the page.
//
//  Frames are Int16Array, 10 ms at 16 kHz. The VAD (Silero, 512-sample windows)
//  is injected: { feed(frame) → probabilities of the windows it completed, reset() }.
//  Probabilities are compared as 32-bit floats, as the Kotlin Float fields are.
// ═══════════════════════════════════════════════════════════

import { roundHalfEven } from './pyfmt.js'

const f32 = Math.fround
const SURELY_NOT = f32(0.3)

/** What the gate decided about one 10 ms frame. */
export class LiveGateOut {
  constructor() {
    /** A stretch of speech began; frames then start with the pre-roll. */
    this.start = false
    this.frames = []
    /** The stretch ended. */
    this.end = false
    /** You started (true) / stopped (false) talking; null = no change. */
    this.talking = null
    /** Sustained talk while Nandi speaks. */
    this.barge = false
    this.levelDb = -90
  }
}

const WINDOW_MS = 32

/** Python's round(): halves go to the even neighbour. */
function windowsFor(ms) {
  return Math.max(1, roundHalfEven(ms / WINDOW_MS))
}

function pushMax(list, x, max) {
  list.push(x)
  while (list.length > max) list.shift()
}

export class LiveGate {
  static WINDOW_MS = WINDOW_MS

  /** Loudness in dB below full scale, -90 for silence (the agent's dsp.rms_dbfs). */
  static levelDb(x) {
    if (!x.length) return -90
    let s = 0
    for (let i = 0; i < x.length; i++) s += x[i] * x[i]
    const rms = Math.sqrt(s / x.length)
    return rms > 0 ? 20 * Math.log10(rms / 32768) : -90
  }

  constructor({
    vad, prerollMs, hangMs, echoTailS, clock,
    prob = 0.5, openProb = 0.8, openNeed = 3, openWindow = 6, talkNeed = 2, bargeNeed = 5, bargeWindow = 10,
    floorMarginDb = 10, echoMarginDb = 12, minSpeechDb = -50, frameMs = 10,
  }) {
    this.vad = vad
    this.echoTailS = echoTailS
    this.clock = clock
    this.prob = f32(prob)
    this.openProb = f32(openProb)
    this.openNeed = openNeed
    this.openWindow = openWindow
    this.talkNeed = talkNeed
    this.bargeNeed = bargeNeed
    this.bargeWindow = bargeWindow
    this.floorMarginDb = floorMarginDb
    this.echoMarginDb = echoMarginDb
    this.minSpeechDb = minSpeechDb
    /** What the automatic volume adds now (dB); set by the engine before each frame, 0 without it (spec L-028). */
    this.gainDb = 0
    this.short = []
    this.peaks = []
    this.long = []
    this.preroll = []
    this.prerollMax = Math.trunc(prerollMs / frameMs)
    this.noiseDb = -60
    this.echoDb = -90
    this.hangWindows = windowsFor(hangMs)
    this.levels = []
    this.open = false
    this.quiet = 0
    this.talking = false
    this.bot = false
    this.botStopped = -1e9
    this.barged = false
    this.muted = false
    this.stretches = 0
    this.level = -90
  }

  // ── settings from the conductor / voice ─────────────────────────────
  setHang(ms) {
    this.hangWindows = windowsFor(ms)
  }

  setBotActive(active) {
    if (active && !this.bot) this.barged = false
    if (!active && this.bot) this.botStopped = this.clock()
    this.bot = active
  }

  get isOpen() {
    return this.open
  }

  /**
   * A clean start (Live woke up): no half-open stretch, no old pre-roll, a fresh voice detector,
   * and the room's level as measured while asleep (null keeps the current floor).
   */
  reset(noiseDb = null) {
    this.short.length = 0
    this.long.length = 0
    this.peaks.length = 0
    this.preroll.length = 0
    this.levels.length = 0
    this.open = false
    this.quiet = 0
    this.talking = false
    this.barged = false
    if (noiseDb != null) this.noiseDb = noiseDb
    this.vad.reset()
  }

  guarding() {
    return this.bot || (this.clock() - this.botStopped) < this.echoTailS
  }

  speech(p, level, guarding) {
    if (p < SURELY_NOT) {                           // surely not speech: learn the floors
      if (guarding) {
        this.echoDb = this.echoDb <= -90 ? level : 0.9 * this.echoDb + 0.1 * level
      } else {
        // fast down, slow up (~1.5 dB/s), so speech never pulls the floor up much
        this.noiseDb = level < this.noiseDb ? level : this.noiseDb + 0.05
      }
    }
    let floor = Math.max(this.minSpeechDb, this.noiseDb + this.floorMarginDb)
    if (guarding) floor = Math.max(floor, this.echoDb + this.echoMarginDb, this.minSpeechDb + this.gainDb)
    return p >= this.prob && level >= floor
  }

  /** One 10 ms frame in; what to do with it. */
  feed(frame) {
    const out = new LiveGateOut()
    const lv = LiveGate.levelDb(frame)
    this.level = lv
    out.levelDb = lv
    if (this.muted) {
      if (this.open) {
        this.open = false
        out.end = true
      }
      this.preroll.length = 0
      return out
    }

    const g = this.guarding()
    this.levels.push(lv)
    for (const raw of this.vad.feed(frame)) {
      const p = f32(raw)
      const windowLevel = this.levels.length ? Math.max(...this.levels) : lv
      this.levels.length = 0
      const s = this.speech(p, windowLevel, g)
      pushMax(this.short, s, this.openWindow)
      pushMax(this.long, s, this.bargeWindow)
      pushMax(this.peaks, s ? p : 0, this.openWindow)
      this.quiet = s ? 0 : this.quiet + 1
    }

    const hitsShort = this.short.filter(Boolean).length
    const hitsLong = this.long.filter(Boolean).length
    const nowTalking = hitsShort >= this.talkNeed
    if (nowTalking !== this.talking && (nowTalking || this.quiet >= 6)) {
      this.talking = nowTalking
      out.talking = nowTalking
    }
    if (this.bot && !this.barged && hitsLong >= this.bargeNeed) {
      this.barged = true
      out.barge = true
    }

    const clear = (this.peaks.length ? Math.max(...this.peaks) : 0) >= this.openProb
    if (!this.open) {
      if (hitsShort >= this.openNeed && clear) {
        this.open = true
        this.stretches++
        out.start = true
        out.frames.push(...this.preroll)
        this.preroll.length = 0
        out.frames.push(frame)
      } else {
        pushMax(this.preroll, frame, this.prerollMax)
      }
      return out
    }

    out.frames.push(frame)
    if (this.quiet >= this.hangWindows) {
      this.open = false
      out.end = true
    }
    return out
  }
}
