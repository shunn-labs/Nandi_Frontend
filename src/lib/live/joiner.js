// ═══════════════════════════════════════════════════════════
//  joiner.js  –  a sentence cut in half by a pause is put together again
//
//  Spec L-028. The gate ends a line 0.7 s after the last sound, so "Open the
//  camera on… (thinks) …my tab" came as two lines, and the first was acted on
//  as it was. This sits between the ears and the conductor:
//
//    unfinished   the line ends in "…", "-" or ",", or in a word or words nobody stops at ("and", "but",
//                 "और", "कि", "uh", "and after that", "और उसके बाद": pack words.unfinished_last), or, with no
//                 full stop after it, in "to", "with", "my" (words.unfinished_open)
//      → it waits, at most timing.join_wait_s of quiet, longer while he is talking
//    he goes on   → one line: both texts, both recordings, the times of the whole
//    a bare "ruko" after it     → what he had begun is dropped, the stop goes through
//    her name opens the next    → that is a new sentence: both go through, one after the other
//    nobody goes on             → it goes through as it is
//
//  While it waits, the words he is saying now are shown and judged together with it, so the wait costs no
//  second one when he does go on. Some lines never wait (`alone`, from the conductor): stop, sleep, "Nandi?",
//  the PC agent's words, Nandi's own echo, everything in a dictation.
// ═══════════════════════════════════════════════════════════

import { MAX_LINE_AUDIO_S } from './ears.js'
import { LiveRules } from './rules.js'
import { HeardLine } from './types.js'

/** A joined line is not made longer than this (somebody reading aloud with a pause after every clause). */
export const MAX_JOINED_WORDS = 60
/** However long he talks on, a waiting line goes through after this. */
export const MAX_WAIT_S = 15

/** The marks a cut sentence ends in, also a full stop put there too early, taken off before the rest is put behind it (a comma stays). */
const CUT = /[\s]*(?:[.।॥]+|…|[-–—])[\s"'”’]*$/
const ENDS_CUT = /(?:\.{2,}|…|[-–—,])["'”’]*$/
const LAST = /([^\s.,!?;:।॥…"'”’“‘\-–—]+)([.,!?;:।॥…"'”’\s\-–—]*)$/

/** The end mark of a finished question or exclamation ("Who are you talking to?"). */
const ASKED = /[?!]/

/**
 * Does this text stop in the middle of a sentence? words: { unfinishedLast: Set, unfinishedOpen: Set }; the first may
 * also hold up to three words together: "then" alone may end a sentence ("ठीक है फिर।"), "and then" does not.
 */
export function unfinished(text, words) {
  const t = String(text ?? '').trim()
  if (t === '') return false
  if (ENDS_CUT.test(t)) return true
  const m = LAST.exec(t)
  if (m == null || ASKED.test(m[2])) return false
  const last = m[1].toLowerCase()
  const said = LiveRules.words(t)
  return words.unfinishedLast.has(last) || (words.unfinishedOpen.has(last) && m[2].trim() === '') ||
    [2, 3].some(n => said.length >= n && words.unfinishedLast.has(said.slice(-n).join(' ')))     // "and after that" (spec L-033)
}

/** "Open the camera on…" + "my tab." → "Open the camera on my tab." */
export function joinText(a, b) {
  return `${String(a).replace(CUT, '').trim()} ${String(b).trim()}`.trim()
}

/** Two recordings one after the other, at most MAX_LINE_AUDIO_S (null when neither was kept). */
export function joinAudio(a, b, max = MAX_LINE_AUDIO_S * 16000) {
  if (a == null || b == null) return a ?? b ?? null
  const out = new Int16Array(Math.min(max, a.length + b.length))
  out.set(a.length > out.length ? a.subarray(0, out.length) : a)
  if (a.length < out.length) out.set(b.subarray(0, out.length - a.length), a.length)
  return out
}

/** One line out of two (the second went on from the first). */
export function joinLines(a, b) {
  const l = new HeardLine(joinText(a.text, b.text), a.lang === b.lang ? a.lang : [a.lang, b.lang].includes('hi') ? 'hi' : b.lang,
    a.started, b.ended, b.sttMs, joinAudio(a.audio, b.audio))
  l.raw = joinAudio(a.raw, b.raw)
  l.sure = a.sure == null || b.sure == null ? (b.sure ?? a.sure ?? null) : Math.min(a.sure, b.sure)
  l.unclear = [...(a.unclear ?? []), ...(b.unclear ?? [])]
  l.db = b.db ?? a.db ?? null
  l.gainDb = b.gainDb ?? a.gainDb ?? null
  l.pieces = (a.pieces ?? 1) + (b.pieces ?? 1)
  return l
}

export class LineJoiner {
  /**
   * alone(line)    true: this line never waits
   * onLine(line)   a line to act on
   * onDrop(line)   what he had begun, given up with a bare stop
   * noTarget       words that name nothing to stop (pack brain.voice_door.no_target_words)
   */
  constructor({ rules, words, waitS, clock, alone = () => false, onLine, onDrop = () => {}, noTarget = new Set() }) {
    this.rules = rules
    this.words = words
    this.waitS = waitS
    this.clock = clock
    this.alone = alone
    this.onLine = onLine
    this.onDrop = onDrop
    this.noTarget = noTarget
    /** The unfinished line that waits: { line, at } (null = none). */
    this.held = null
  }

  get waiting() {
    return this.held != null
  }

  /** What he is saying now, with the half before it; a stop word stands by itself (it must act at once). */
  partial(text) {
    return this.held == null || this.rules.isStop(text) || this.opensWithName(text) ? text : joinText(this.held.line.text, text)
  }

  line(line) {
    const h = this.held
    this.held = null
    if (h != null) {
      if (this.stopsIt(line.text)) this.onDrop(h.line)
      else if (this.goesOn(h.line, line)) line = joinLines(h.line, line)
      else this.onLine(h.line)
    }
    if (this.waits(line)) this.held = { line, at: this.clock() }
    else this.onLine(line)
  }

  /** "Ruko", "no, stop", "stop it": it names nothing, so it is what he had begun that he gives up. */
  stopsIt(text) {
    const { yes, no } = this.rules.w
    return this.rules.isStop(text) && this.rules.stopTarget(text, this.noTarget).every(w => yes.has(w) || no.has(w))
  }

  goesOn(a, b) {
    return b.started - a.ended < this.waitS && !this.opensWithName(b.text) &&
      this.rules.wordCount(a.text) + this.rules.wordCount(b.text) <= MAX_JOINED_WORDS
  }

  /** "Nandi, …", "Okay Nandi, …": he starts again, this is no second half. */
  opensWithName(text) {
    return LiveRules.words(text).slice(0, 3).some(w => this.rules.w.name.has(w))
  }

  waits(line) {
    if (!(this.waitS > 0) || !unfinished(line.text, this.words)) return false
    const n = this.rules.wordCount(line.text)
    // one word alone is an answer or a nod ("Okay,", "Hmm…"), unless it is one that joins ("And…", "और।")
    if (n > MAX_JOINED_WORDS || (n < 2 && !this.words.unfinishedLast.has(LiveRules.norm(line.text)))) return false
    return !this.alone(line)
  }

  /** Every tick. talking: someone is talking now; lastEnd: when that last ended (clock seconds). */
  tick(now, talking, lastEnd) {
    const h = this.held
    if (h == null) return
    const quiet = !talking && now - Math.max(h.line.ended, lastEnd) >= this.waitS
    if (quiet || now - h.at >= MAX_WAIT_S) this.release()
  }

  release() {
    const h = this.held
    this.held = null
    if (h != null) this.onLine(h.line)
  }

  /** Going to sleep: what he had begun is forgotten. */
  drop() {
    this.held = null
  }
}
