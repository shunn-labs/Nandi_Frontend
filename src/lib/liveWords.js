// ═══════════════════════════════════════════════════════════
//  liveWords.js  –  what he is saying right now, above the typing box
//
//  components/Captions.jsx LiveWords shows Live's words while he speaks, in
//  full-strength text just above the typing box (the owner's choice). This is
//  its logic, one Live state (lib/live.js) at a time:
//    speaking            his words so far (Live's partial transcript)
//    a sentence split    by a pause (spec L-015, line "merged"): its first half
//                        stays and the rest is added as he goes on
//    sent to Nandi       gone at once: the Nandi box at the top right has it
//    not sent            (room talk, skipped) shown a moment, marked, then gone
//    something long      (Live's mode "dictation", spec L-038) all he has told so far, across his pauses, until it is over
//    asleep, off         nothing; and a line from before is never shown again
//  Plain logic (tests: liveWords.test.js).
// ═══════════════════════════════════════════════════════════

/** How Live took a line of his that it did not send to Nandi (lib/live.js lines' `to`). */
export const NOT_SENT = { ignored: 'not for Nandi', skip: 'skipped', error: 'not understood' }

/** The words shown are the latest this many characters: a long sentence keeps its newest end in view. */
export const LIVE_WORDS_MAX = 220
/** … and of a long command (spec L-038), which he looks over while he thinks. */
export const LONG_WORDS_MAX = 900
/** What stands under those: how it ends. */
export const LONG_NOTE = 'Long listening · say “that’s it” when you are done'

/** Is he telling Nandi something long now? (the mode's name on the wire is an older one) */
export function longListening(s) {
  return !!(s && s.on && s.listening && !s.asleep && s.mode === 'dictation')
}

/** A fresh memory for liveWordsStep (one per Live client). */
export function liveWordsMemory() {
  return { first: true, lineId: '', prefix: '' }
}

/**
 * prev  what is shown now ({ text, final, to }, with long: true while he tells something long, or null); s: the Live state; mem: liveWordsMemory()
 * → what to show next: the same object when nothing changed, a new one, or null
 */
export function liveWordsStep(prev, s, mem) {
  const lines = Array.isArray(s && s.lines) ? s.lines : []
  const line = lines[lines.length - 1]
  const lineId = line ? String(line.id || '') : ''
  const partial = String((s && s.partial) || '').trim()
  const awake = !!(s && s.on && s.listening && !s.asleep)
  if (mem.first || !awake) {
    // Just mounted, or Live asleep or off: nothing from before is shown again.
    mem.first = !awake
    mem.lineId = lineId
    mem.prefix = ''
    if (longListening(s)) return { text: partial, final: false, to: '', long: true }
    if (awake && partial) return prev && !prev.final && prev.text === partial ? prev : { text: partial, final: false, to: '' }
    return null
  }
  if (longListening(s)) {
    const fresh = lineId !== mem.lineId
    mem.lineId = lineId
    mem.prefix = ''
    if (prev && prev.long && (prev.text === partial || (fresh && !partial))) return prev      // (his text comes again right after each line)
    return { text: partial, final: false, to: '', long: true }
  }
  if (lineId && lineId !== mem.lineId) {
    mem.lineId = lineId
    if (line.to === 'merged') {
      mem.prefix = String(line.text || '').trim()
      return mem.prefix ? { text: mem.prefix, final: false, to: '' } : null
    }
    mem.prefix = ''
    if (line.to === 'nandi') return partial ? { text: partial, final: false, to: '' } : null
    const text = String(line.text || '').trim()
    return text ? { text, final: true, to: String(line.to || '') } : null
  }
  if (partial) {
    const text = mem.prefix ? `${mem.prefix} ${partial}` : partial
    return prev && !prev.final && prev.text === text ? prev : { text, final: false, to: '' }
  }
  if (prev && !prev.final && (prev.long || !mem.prefix)) return null       // he stopped and nothing came of it
  return prev
}
