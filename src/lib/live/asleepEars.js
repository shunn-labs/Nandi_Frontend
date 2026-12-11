// ═══════════════════════════════════════════════════════════
//  asleepEars.js  –  asleep: the mic feeds only the wake word, on this device
//
//  A port of the agent's ears/asleep.py (via Kotlin AsleepEars.kt;
//  asleepEars.test.js copies its tests; the double clap is left out).
//  Nothing is sent anywhere while asleep.
//
//    each 10 ms frame ─ feed(clean, ownVoice) ─► wake word?   keeps the last few
//                          │                                  seconds of clean audio
//                          ▼ a wake (handed to the Sleeper)
//    handOver(wake, take) ─► the kept audio goes to Live, from 2 s before
//                            "hey Nandi"; then the mic goes to Live directly
//    sleep() ─► back to the detector
//
//  Frames that land while a wake is being handed over go to Live in order,
//  after the kept ones. A wake that comes after Live was put back to sleep is
//  ignored.
//
//  The wake word is injected: { feed(frame) → a score when it fires on this
//  frame, else null; reset() } (web/wake.js adapts the openWakeWord detector;
//  the tests use a fake).
// ═══════════════════════════════════════════════════════════

import { LiveGate } from './gate.js'

/** A wake, as the asleep ears report it: why ("word", "manual", …), the frame Live hears from, the score. */
export class Wake {
  constructor(reason, start, at, score = null, gen = 0) {
    this.reason = reason
    this.start = start
    this.at = at
    this.score = score
    this.gen = gen
  }
}

/** The room's level handed to the speech gate: the quietest 30 ms in 10 s. */
export const FLOOR_KEEP_S = 10.0

const NOT_TAKEN = () => [false, null]
const TAKEN = () => [true, null]

export class AsleepEars {
  constructor({
    word = null, prerollMs = 2000, keepS = 6.0, ownVoiceTailS = 0.5,
    clock = () => performance.now() / 1000, wall = () => Date.now() / 1000, frameMs = 10,
  } = {}) {
    this.word = word
    this.ownVoiceTailS = ownVoiceTailS
    this.clock = clock
    this.wall = wall
    this.preroll = Math.trunc(prerollMs / frameMs)
    this.keep = Math.trunc(keepS * 1000 / frameMs)
    this.floorsMax = Math.trunc(FLOOR_KEEP_S * 1000 / 30)
    this.asleep = false
    /** Frames heard while asleep, ever. */
    this.n = 0
    this.gen = 0
    this.ring = []                     // [k, frame]
    this.floors = []
    this.three = []
    this.pending = null
    this.voiceUntil = 0
    this.closed = false
  }

  /**
   * One 10 ms frame. Returns [taken, wake]: taken = false means Live is awake, so the frame is
   * Live's. A wake is returned once; the frames after it are kept until handOver().
   */
  feed(clean, ownVoice = false) {
    if (!this.asleep || this.closed) return NOT_TAKEN()
    const k = this.n++
    this.ring.push([k, clean])
    while (this.ring.length > this.keep) this.ring.shift()
    this.three.push(LiveGate.levelDb(clean))
    if (this.three.length === 3) {
      this.floors.push(Math.max(...this.three))
      while (this.floors.length > this.floorsMax) this.floors.shift()
      this.three.length = 0
    }
    if (this.pending != null) return TAKEN()
    const now = this.clock()
    if (ownVoice) this.voiceUntil = now + this.ownVoiceTailS          // (no clap is listened for meanwhile)
    const score = this.word ? this.word.feed(clean) : null
    if (score == null) return TAKEN()
    const w = new Wake('word', Math.max(0, this.n - this.preroll), this.wall(), Math.round(score * 1000) / 1000, this.gen)
    this.pending = w
    return [true, w]
  }

  /** A wake from a button or a command. null if awake already (or one is on its way). */
  wakeNow(reason = 'manual') {
    if (!this.asleep || this.pending != null || this.closed) return null
    const w = new Wake(reason, this.n, this.wall(), null, this.gen)
    this.pending = w
    return w
  }

  /** The quietest 30 ms of the last 10 s, in dBFS (one decimal); null before any frame. */
  floorHint() {
    if (!this.floors.length) return null
    return Math.round(Math.min(...this.floors) * 10) / 10
  }

  /**
   * Gives Live the kept audio (take(frames)), then the mic. False if this wake is stale (Live was
   * put to sleep again, or it was handed over already).
   */
  handOver(wake, take) {
    if (!this.asleep || wake !== this.pending || wake.gen !== this.gen) return false
    const frames = this.ring.filter(([k]) => k >= wake.start).map(([, f]) => f)
    const upto = this.n
    take(frames)                                                    // frames may keep landing meanwhile
    if (wake !== this.pending || wake.gen !== this.gen) return false
    take(this.ring.filter(([k]) => k >= upto).map(([, f]) => f))
    this.asleep = false
    this.pending = null
    this.ring.length = 0
    return true
  }

  /** Back to the detector (fresh, so nothing heard while awake counts). */
  sleep() {
    this.gen++
    this.pending = null
    this.ring.length = 0
    this.three.length = 0
    if (this.word) this.word.reset()
    this.voiceUntil = this.clock() + this.ownVoiceTailS
    this.asleep = true
  }

  /** Live is switched off: takes nothing more. */
  close() {
    this.closed = true
    this.asleep = false
    this.pending = null
    this.ring.length = 0
  }
}
