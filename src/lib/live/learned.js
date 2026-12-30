// ═══════════════════════════════════════════════════════════
//  learned.js  –  sentences he corrected (spec L-035)
//
//  Now and then the judge takes a line that was meant for somebody else, or
//  leaves out one that was meant for Nandi. He then says so ("that wasn't for
//  you", "I was talking to you") or simply says it again with her name. The
//  conductor marks the line, and the sentence is kept here with his word:
//
//    { text, to: nandi | not_nandi, mode: idle | talking, at }
//
//  The same sentence again, in the same situation, goes his way without a
//  guess: whose() → the conductor leaves it out, or does it, also when the judge
//  thinks otherwise.
//  With her name in it a line is always for Nandi, whatever is kept here.
//
//  It is a rule and not a list the judge reads: shown to Haiku, such a list did
//  not help even with the very same sentence, and made it unsure about others
//  (measured on 326 real lines, 2026-12-30).
//
//  The newest MAX, each for KEEP_DAYS; his newest word on a sentence counts.
//  Kept in a key/value storage under nandi.live.learned: the voice server gives
//  one to all devices of an owner, so a correction on the phone counts on the PC.
// ═══════════════════════════════════════════════════════════

import { codePoints, cpTake, isBlank } from './pyfmt.js'
import { LiveRules } from './rules.js'

export const LEARNED_KEY = 'nandi.live.learned'
export const MAX = 200
export const KEEP_DAYS = 90
const TEXT_MAX = 200
/** "Okay", "do it", "haan theek hai": too short to be for one side every time. */
export const MIN_WORDS = 4
/** This alike (0-100) it is the same sentence, as speech-to-text writes it on another day … */
export const SAME = 88
/** … and this alike it is the one he said a moment ago, said again. */
export const AGAIN_SAME = 75

/** How alike two texts are, 0-100: twice what they have in common, in order, over their lengths (case and marks aside). */
export function alike(a, b) {
  const x = codePoints(LiveRules.norm(a))
  const y = codePoints(LiveRules.norm(b))
  const all = x.length + y.length
  if (!x.length || !y.length || 200 * Math.min(x.length, y.length) < AGAIN_SAME * all) return 0       // cannot reach it
  let prev = new Uint16Array(y.length + 1)
  for (const c of x) {
    const cur = new Uint16Array(y.length + 1)
    for (let i = 1; i <= y.length; i++) cur[i] = y[i - 1] === c ? prev[i - 1] + 1 : Math.max(prev[i], cur[i - 1])
    prev = cur
  }
  return 200 * prev[y.length] / all
}

export class Learned {
  constructor({ storage = null, wallMs = () => Date.now(), onError = e => console.warn('[live] learned:', e) } = {}) {
    this.storage = storage
    this.wallMs = wallMs
    this.onError = onError
    this.raw = null
    this.all = []
  }

  /** What is kept, oldest first, without what is too old. Read again whenever another device has added to it. */
  list() {
    if (this.storage != null) {
      try {
        const raw = this.storage.getItem(LEARNED_KEY) || '[]'
        if (raw !== this.raw) {
          this.raw = raw
          const all = JSON.parse(raw)
          this.all = Array.isArray(all) ? all.filter(x => x && typeof x.text === 'string' && typeof x.at === 'number') : []
        }
      } catch (e) {
        this.onError(e)
        this.all = []
      }
    }
    const from = this.wallMs() - KEEP_DAYS * 86400000
    return this.all.filter(x => x.at >= from)
  }

  /** His word on a sentence: to = nandi | not_nandi. */
  add(text, to, mode) {
    if (isBlank(text) || LiveRules.words(text).length < MIN_WORDS) return
    const one = cpTake(text, TEXT_MAX)
    this.all = [...this.list().filter(x => x.mode !== mode || alike(x.text, one) < SAME), { text: one, to, mode, at: this.wallMs() }].slice(-MAX)
    if (this.storage == null) return
    try {
      this.raw = JSON.stringify(this.all)
      this.storage.setItem(LEARNED_KEY, this.raw)
    } catch (e) {
      this.onError(e)
    }
  }

  /** Whom he said this sentence is for when it was said in this mode: nandi | not_nandi | '' (never corrected). */
  whose(text, mode) {
    const list = this.list()
    if (!list.length || LiveRules.words(text).length < MIN_WORDS) return ''
    const one = cpTake(text, TEXT_MAX)
    let best = null
    let most = SAME
    for (const x of list) {
      const like = x.mode === mode ? alike(x.text, one) : 0
      if (like >= most) [best, most] = [x, like]
    }
    return best != null ? best.to : ''
  }
}
