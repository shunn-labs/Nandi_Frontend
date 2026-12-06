// ═══════════════════════════════════════════════════════════
//  wakeLevel.js  –  how loud "hey Nandi" was here, over this room's noise
//
//  When several devices hear the wake word, the brain lets the closest one
//  answer (Brain: manager/wake.py). Each device says how far its wake word
//  stood above its own recent background noise, in dB (`snr_db` in its wake
//  claim): a big number means the owner is close to that microphone.
//
//  The wake-word listener notes the level of every 80 ms chunk it hears. At a
//  wake: the loudest chunk of the last 1.2 s is the wake word, and the quiet
//  end (the 20th percentile) of the 30 s before that is the noise floor.
//  Plain logic, tested in wakeLevel.test.js.
// ═══════════════════════════════════════════════════════════

const SPEECH_MS = 1200      // the wake word itself: the last this-many ms
const GAP_MS = 1500         // not counted in the floor (the phrase and its run-up)
const FLOOR_MS = 30000      // the floor is taken from this far back at most
const FLOOR_PCT = 0.2
const MIN_FLOOR = 5         // fewer chunks than this: no floor yet, no answer
const KEEP = 400            // chunks remembered (80 ms each: about 32 s)
const SILENT_DB = -100

/** The level of one chunk of samples (-1..1), in dB below full scale. */
export function levelDb(samples) {
  if (!samples || !samples.length) return SILENT_DB
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  const rms = Math.sqrt(sum / samples.length)
  return rms > 0 ? Math.max(SILENT_DB, 20 * Math.log10(rms)) : SILENT_DB
}

/**
 * The wake word's level over the noise floor, dB (one decimal), from
 * [{ t: ms, db }] in time order; null while there is not enough history.
 */
export function wakeSnr(levels, now) {
  if (!Array.isArray(levels) || !levels.length) return null
  let speech = -Infinity
  const floor = []
  for (const { t, db } of levels) {
    const age = now - t
    if (age < 0) continue
    if (age <= SPEECH_MS) speech = Math.max(speech, db)
    else if (age >= GAP_MS && age <= FLOOR_MS) floor.push(db)
  }
  if (speech === -Infinity || floor.length < MIN_FLOOR) return null
  floor.sort((a, b) => a - b)
  const noise = floor[Math.min(floor.length - 1, Math.floor(floor.length * FLOOR_PCT))]
  return Math.round((speech - noise) * 10) / 10
}

/** The listener's memory of recent chunk levels. */
export class LevelHistory {
  constructor() { this.levels = [] }

  push(t, db) {
    this.levels.push({ t, db })
    if (this.levels.length > KEEP) this.levels.splice(0, this.levels.length - KEEP)
  }

  snr(now) { return wakeSnr(this.levels, now) }

  clear() { this.levels = [] }
}
