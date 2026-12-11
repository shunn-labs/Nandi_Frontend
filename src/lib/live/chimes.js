// ═══════════════════════════════════════════════════════════
//  chimes.js  –  the wake and sleep chimes
//
//  Two soft notes, made here (no file, no voice credits), the same sound as
//  the Pi's and the phone's (agent: mouth/chime.py, Kotlin LiveChimes.kt).
//  Wake goes up, sleep goes down. Played as Nandi's own sound (LiveVoice.sound),
//  so the gate treats them as Nandi speaking.
// ═══════════════════════════════════════════════════════════

const NOTES = { wake: [659.3, 880.0], sleep: [880.0, 587.3] }     // E5→A5, A5→D5
export const NOTE_S = 0.13
export const LEVEL_DBFS = -16.0

/** PCM16 mono (Int16Array) at `rate` for "wake" or "sleep". */
export function chime(kind, rate = 24000) {
  const [first, second] = NOTES[kind] ?? NOTES.wake
  const n = Math.trunc(NOTE_S * rate)
  const out = new Float64Array(2 * n + Math.trunc(0.05 * rate))
  let o = 0
  for (const hz of [first, second]) {
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const tone = Math.sin(2 * Math.PI * hz * t) + 0.25 * Math.sin(2 * Math.PI * 2 * hz * t)
      const env = Math.min(t / 0.008, 1.0) * Math.exp(-t / 0.09)
      out[o++] = tone * env
    }
  }
  let peak = 0
  for (const x of out) peak = Math.max(peak, Math.abs(x))
  const gain = 10 ** (LEVEL_DBFS / 20) / peak
  return Int16Array.from(out, x => Math.trunc(x * gain * 32767))
}
