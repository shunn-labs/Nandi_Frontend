// ═══════════════════════════════════════════════════════════
//  longListen.js  –  what he has told of a long command so far (spec L-038)
//
//  The conductor's long listening collects his pieces here until his ending words
//  and his yes. No model, no voice, no timers of its own: the conductor asks when()
//  at every tick what is due.
//
//    pieces    each is what he said between two pauses; `keep` is it without his
//              ending words, for the one that ended it
//    ending    he has said that this was all: after a short quiet the question comes.
//              Does he go on first, those words belong to what he tells ("that's it
//              about the motor, now the battery …")
//    asked     "Shall I start?" was asked and is open
//    reading   a small AI call reads the newest piece (the word lists do not know it)
//
//  Nothing he said is lost: ending words are cut only when it is clear which they are.
//  Plain logic (tests: longListen.test.js).
// ═══════════════════════════════════════════════════════════

import { LiveRules } from './rules.js'

/** More than this is not kept as one text (about ten minutes of speech; the brain reads commands of any such length). */
const MAX_CHARS = 12000
/** The words a small AI call calls his ending words are cut when there are at most this many, and something is left before them … */
const CUT_WORDS = 8
/** … or when the whole piece is not longer than this. */
const ONLY_WORDS = 5

export class LongListen {
  constructor(now) {
    this.pieces = []
    /** When he last said a part of it (the end of his speech). */
    this.last = now
    /** { at } or null. */
    this.ending = null
    this.asked = false
    /** He was asked once because it was quiet for long, not because he said that this was all. */
    this.askedQuiet = false
    /** "… and then you can sleep". */
    this.sleep = false
    /** One of the pieces was surely his voice. */
    this.sure = false
    this.lang = ''
    this.reading = false
  }

  /** The whole text, without the ending words. */
  get text() {
    return this.pieces.map(p => p.keep).filter(x => x !== '').join(' ').slice(0, MAX_CHARS)
  }

  /** The same with the words he is just saying: what his screen shows. */
  shown(partial = '') {
    return [this.text, String(partial).trim()].filter(x => x !== '').join(' ')
  }

  /** One more piece. rest: what stands before his ending words, null = it has none. */
  add(text, at, rest = null) {
    const p = this.pieces.at(-1)
    if (p != null && !p.asked && rest !== '') p.keep = p.text      // he went on: those were no ending words
    this.asked = false
    this.pieces.push({ text, keep: rest ?? text })
    this.last = at
    this.ending = rest != null ? { at } : null
    return this.pieces.at(-1)
  }

  /** The newest piece has turned out to be his ending: `words` is the end of it, or all of it. */
  ends(piece, words) {
    if (piece !== this.pieces.at(-1)) return
    piece.keep = cutEnding(piece.text, words)
    this.ending = { at: this.last }
  }

  removeLast() {
    this.pieces.pop()
    this.ending = null
    this.asked = false
  }

  /**
   * What is due now: 'ask' | 'over' (he said that this was all, but nothing before it) | 'give up' | ''.
   * quiet: seconds since anybody spoke here; t: { endS, askS, giveUpS }.
   */
  when(quiet, t) {
    if (this.reading) return ''
    if (this.ending != null && quiet >= t.endS) return this.text === '' ? 'over' : 'ask'
    if (quiet >= t.giveUpS) return 'give up'
    if (!this.asked && !this.askedQuiet && this.ending == null && this.text !== '' && quiet >= t.askS) return 'ask'
    return ''
  }

  ask() {
    if (this.ending == null) this.askedQuiet = true
    this.ending = null
    this.asked = true
    if (this.pieces.length) this.pieces.at(-1).asked = true        // his ending words were taken as such: they stay out
  }
}

/** The text without the ending words a small AI call found in it; all of it when that is not clear. */
export function cutEnding(text, words) {
  const t = LiveRules.words(text)
  const w = LiveRules.words(words)
  const at = t.length - w.length
  if (!w.length || at < 0 || w.some((x, i) => t[at + i] !== x)) return text
  if (at === 0) return t.length <= ONLY_WORDS ? '' : text
  if (w.length > CUT_WORDS) return text
  const toks = text.trim().split(/\s+/u)
  let left = w.length
  while (toks.length && left > 0) left -= LiveRules.words(toks.pop()).length
  return left === 0 ? toks.join(' ').replace(/[\s,;:–—-]+$/u, '') : text
}
