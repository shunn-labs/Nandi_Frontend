// ═══════════════════════════════════════════════════════════
//  chimes.js  –  the wake and sleep chimes, and the PC agent's sounds
//
//  Two soft notes, made here (no file, no voice credits), the same sound as
//  the Pi's and the phone's (agent: mouth/chime.py, Kotlin LiveChimes.kt).
//  Wake goes up, sleep goes down. Played as Nandi's own sound (LiveVoice.sound),
//  so the gate treats them as Nandi speaking.
//
//  The PC agent mode (spec L-024) answers with a sound: "ok" (done: two quick
//  notes up), "no" (not done: two low notes down), "work" (Nandi took it over
//  and will speak: one soft low note). Shorter and softer than the chimes.
// ═══════════════════════════════════════════════════════════

export const NOTE_S = 0.13
export const LEVEL_DBFS = -16.0
const NOTES = {
  wake: { hz: [659.3, 880.0] },                                   // E5→A5
  sleep: { hz: [880.0, 587.3] },                                  // A5→D5
  ok: { hz: [784.0, 1174.7], noteS: 0.07, level: -20.0 },         // G5→D6
  no: { hz: [392.0, 293.7], noteS: 0.1, level: -18.0 },           // G4→D4
  work: { hz: [523.3], noteS: 0.1, level: -24.0 },                // C5
}

/** PCM16 mono (Int16Array) at `rate` for "wake", "sleep", "ok", "no" or "work". */
export function chime(kind, rate = 24000) {
  const { hz: notes, noteS = NOTE_S, level = LEVEL_DBFS } = NOTES[kind] ?? NOTES.wake
  const n = Math.trunc(noteS * rate)
  const out = new Float64Array(notes.length * n + Math.trunc(0.05 * rate))
  let o = 0
  for (const hz of notes) {
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const tone = Math.sin(2 * Math.PI * hz * t) + 0.25 * Math.sin(2 * Math.PI * 2 * hz * t)
      const env = Math.min(t / 0.008, 1.0) * Math.exp(-t / 0.09)
      out[o++] = tone * env
    }
  }
  let peak = 0
  for (const x of out) peak = Math.max(peak, Math.abs(x))
  const gain = 10 ** (level / 20) / peak
  return Int16Array.from(out, x => Math.trunc(x * gain * 32767))
}
