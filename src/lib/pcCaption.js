// ═══════════════════════════════════════════════════════════
//  pcCaption.js  –  the one line beside Nandi's small globe (spec L-027)
//
//  While the PC agent mode is on, the desktop app (contract 5) keeps a small
//  see-through window at the bottom right of the screen. This page draws
//  Nandi's globe and one short line into it (components/desktop/PcCaption.jsx).
//  This file decides the line, with no browser in it (tests: pcCaption.test.js):
//
//    hearing   he speaks: his last words, as they are heard. They stay until
//              the brain says what it understood
//    doing     what the brain understood, in at most 8 words ("Open YouTube in
//              Brave"), from before the first button until the end
//    done      the same line, green for a moment, then it goes
//    no        it was refused or did not work
//    handed    Nandi's normal road took it over: "Nandi is working on it"
//    waiting   a card waits for his OK
//    idle      only the globe
//
//  A sentence that was not for the PC leaves no trace: its words go at once.
// ═══════════════════════════════════════════════════════════

import { liveAwake } from './livePopup.js'
import { roman } from './roman.js'

/** One line is at most this many words. */
export const MAX_WORDS = 8
/** His words stay this long after he stopped, while the brain thinks. */
export const HEARD_HOLD_MS = 5000
/** What was done stays this long. */
export const END_HOLD_MS = 3000
/** A line with no end (the brain is gone) goes after this. */
export const DOING_LIMIT_MS = 60000

export const HANDED = 'Nandi is working on it'
export const WAITING = 'Waiting for your OK'
export const NOT_DONE = 'Not done'
export const FAILED = 'That did not work'

const words = (t) => String(t ?? '').trim().split(/\s+/).filter(Boolean)

/** The last words of what is being heard, in English letters. */
export function lastWords(text, n = MAX_WORDS) {
  const w = words(roman(String(text ?? '')))
  return w.length > n ? `… ${w.slice(-n).join(' ')}` : w.join(' ')
}

/** The brain's line: at most 8 words (it keeps to that itself). */
export function firstWords(text, n = MAX_WORDS) {
  return words(roman(String(text ?? ''))).slice(0, n).join(' ')
}

export function initialCaption() {
  return {
    on: false,         // the mode is on and Live is awake: the globe shows
    kind: 'idle', text: '', id: '', at: 0,
    talking: false,    // he is speaking right now
    seen: null,        // the last pcLine of Live's state that was looked at
    heard: null,       // the last finished line of Live's state that was looked at
    echo: '',          // …and the last one that was Nandi's own voice
    lines: {},         // the brain's line for each sentence that still runs, by its id
    handed: '',        // the sentence Nandi's normal road is still working on
  }
}

/** Does the mode show the caption: the PC agent mode is on, and Live awake? */
export function captionOn(s) {
  return liveAwake(s) && !!s.pcMode
}

const lastOf = (s) => (Array.isArray(s.lines) && s.lines.length ? s.lines[s.lines.length - 1] : null)

/** One look at Live's state (it changed, or time passed): → the caption, the same object when nothing changed. */
export function captionStep(c, s, now) {
  if (!captionOn(s)) return c.on ? initialCaption() : c
  let n = c.on ? c : { ...initialCaption(), on: true, seen: s.pcLine || null, heard: lastOf(s), echo: s.lastEcho }
  const set = (kind, text, id = '') => { n = { ...n, kind, text, id, at: now } }
  const rest = () => (n.handed ? set('handed', HANDED, n.handed) : set('idle', ''))
  const partial = lastWords(s.partial)

  const l = s.pcLine || null
  if (l !== n.seen) {
    n = { ...n, seen: l }
    if (l) step(l)
  }
  function step(l) {
    const known = n.lines[l.id]                               // the line it had while it ran
    const ended = l.state !== 'doing' && l.state !== 'handed'
    if (l.state === 'doing') n = { ...n, lines: { ...n.lines, [l.id]: firstWords(l.line) } }
    else if (known !== undefined) { const { [l.id]: _, ...lines } = n.lines; n = { ...n, lines } }
    if (l.state === 'handed') n = { ...n, handed: l.id }
    else if (ended && n.handed === l.id) n = { ...n, handed: '' }
    if (partial) return                                       // he is on his next sentence: that one shows
    const older = known !== undefined && (n.kind === 'hearing' || n.id !== l.id)     // a newer sentence shows already
    if (ended && older) { if (n.kind === 'hearing') n = { ...n, at: now }; return }
    const own = known || firstWords(l.line) || (n.kind === 'hearing' ? n.text : '')
    if (l.state === 'doing') set('doing', firstWords(l.line) || own, l.id)
    else if (l.state === 'done' || l.state === 'answer') set('done', own || 'Done', l.id)
    else if (l.state === 'no') set('no', NOT_DONE, l.id)
    else if (l.state === 'failed') set('no', FAILED, l.id)
    else rest()                                               // handed, its end, or not for the PC
  }

  const line = lastOf(s)
  if (partial) {
    if (n.kind !== 'hearing' || n.text !== partial) set('hearing', partial)
    if (!n.talking) n = { ...n, talking: true }
  } else if (n.talking) {
    n = { ...n, talking: false, at: now }
  }
  if (line !== n.heard || s.lastEcho !== n.echo) {
    // finished, and not for the brain (someone else's voice, a filler, Nandi's own words): no answer will come
    const nothing = s.lastEcho !== n.echo || (line && line.to !== 'nandi')
    n = { ...n, heard: line, echo: s.lastEcho }
    if (nothing && n.kind === 'hearing' && !partial) rest()
  }

  const age = now - n.at
  if ((n.kind === 'hearing' && !partial && age >= HEARD_HOLD_MS)
    || ((n.kind === 'done' || n.kind === 'no') && age >= END_HOLD_MS)
    || (n.kind === 'doing' && age >= DOING_LIMIT_MS)) rest()
  return n
}

/** What the window shows: { kind, text }. A waiting card comes before everything but his own words and a finished line. */
export function captionView(c, s) {
  if (c.kind !== 'hearing' && c.kind !== 'done' && c.kind !== 'no'
    && Array.isArray(s?.tasks) && s.tasks.some(t => t && t.status === 'needs_you')) return { kind: 'waiting', text: WAITING }
  return { kind: c.kind, text: c.text }
}

/** The small globe's state (components/Core.jsx CORE_STATES) for a line. */
export function globeState(kind, speaking = false) {
  if (kind === 'waiting') return 'needs'
  if (speaking) return 'speaking'
  return kind === 'doing' || kind === 'handed' ? 'thinking' : 'idle'
}
