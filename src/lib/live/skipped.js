// ═══════════════════════════════════════════════════════════
//  skipped.js  –  what she heard and did nothing with (spec L-037)
//
//  Now and then a command of his is taken for talk with somebody else, or its
//  voice is too weak to be sure. Such a line used to be gone after a minute. The
//  newest MAX lines of the last KEEP_S stay here, so that "the previous command
//  was for you" or "do what I said about the lights" can still have them done:
//  the conductor takes the one he means out (take) and runs it as his command.
//
//  Kept: every line of two words or more that was left out, by the judge, the
//  voice check (three words or more), the PC agent mode or busy mode; one the
//  judge could not read; one she asked him to say again. Not kept: her own echo,
//  the wake word, fillers, a command he dropped himself, and "that one was for
//  you" itself.
//
//  In memory. A new session (a reload, the voice server started again) reads
//  them back from the day log, where every line is written anyway (restore).
// ═══════════════════════════════════════════════════════════

import { AGAIN_SAME, alike } from './learned.js'
import { isBlank } from './pyfmt.js'
import { LiveRules } from './rules.js'

export const MAX = 40
export const KEEP_S = 1800
/** What a line of his is called when nothing came of it. */
export const NOTHING_DONE = 'nothing done'
/** … and a long command he told and that was never started (spec L-038; its record has long: true). */
export const LONG_KEPT = 'long listening: not started'
/** A few words the voice check dropped are nobody's command. */
const VOICE_WORDS = 3

/** Did this decided line lead to nothing, and might it have been a command? */
export function wasSkipped({ to, what, source, text }) {
  const why = String(what ?? '')
  const words = LiveRules.words(String(text ?? '')).length
  if (words < 2 || to === 'echo' || to === 'merged') return false
  if (to === 'nandi') return why === NOTHING_DONE || why === LONG_KEPT || why.startsWith('not sure enough')
  if (source === 'rule') return why.startsWith('busy:') || why.startsWith('asleep')
  return source !== 'voice id' || words >= VOICE_WORDS
}

/** The voice check was sure enough that somebody else said it (a TV, a visitor). */
export function otherVoice(rec) {
  return rec.source === 'voice id' && /not the owner's voice/.test(String(rec.what ?? ''))
}

export class SkippedLines {
  /** clock: Live's clock in seconds. pointsBack(text): a line that only points at another one is never the one he means. */
  constructor({ clock, max = MAX, keepS = KEEP_S, pointsBack = () => false }) {
    this.clock = clock
    this.pointsBack = pointsBack
    this.max = max
    this.keepS = keepS
    /** { rec, at }, oldest first. */
    this.all = []
  }

  /** A line that was just decided, heard at `at`: kept when it led to nothing. */
  add(rec, at = this.clock()) {
    if (!wasSkipped(rec) || (!rec.long && this.pointsBack(rec.text))) return
    this.all = [...this.list().filter(x => x.rec !== rec), { rec, at }].slice(-this.max)
  }

  /** What is kept, oldest first, without what is too old. */
  list() {
    const from = this.clock() - this.keepS
    return this.all.filter(x => x.at >= from)
  }

  /** The newest one of at most `withinS` seconds ago that somebody else did not say, or null. */
  last(withinS) {
    const from = this.clock() - withinS
    return this.list().filter(x => x.at >= from && !otherVoice(x.rec)).at(-1) ?? null
  }

  /** These are being done now. */
  take(entries) {
    this.all = this.all.filter(x => !entries.includes(x))
  }

  /** This was just done: the same words that were left out before are settled with it. */
  settled(text) {
    this.all = this.all.filter(x => alike(x.rec.text, text) < AGAIN_SAME)
  }

  /** The lines of the day log (type line | label, as LiveStore keeps them); a line he has marked since is settled. */
  restore(records, wallMs) {
    const marked = new Set(records.filter(r => r.type === 'label').map(r => r.id))
    const now = this.clock()
    this.all = [...records
      .filter(r => r.type === 'line' && typeof r.text === 'string' && !isBlank(r.text) && !marked.has(r.id) && wasSkipped(r) && (r.long || !this.pointsBack(r.text)))
      .map(r => ({ rec: r, at: now - (wallMs - parseInt(r.id, 10)) / 1000 }))              // an id begins with the time
      .filter(x => x.at <= now && x.at >= now - this.keepS), ...this.all].slice(-this.max)
  }
}
