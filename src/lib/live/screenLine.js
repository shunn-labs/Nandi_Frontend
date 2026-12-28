// ═══════════════════════════════════════════════════════════
//  screenLine.js  –  may this line be about the cards on his screen? (spec L-025, pack v22)
//
//  "Close the second card", "screen saaf karo", "make it bigger" are done by the brain's client control at
//  once, without a model. Live only has to know which lines are worth asking about, and asks a little too
//  often: the brain reads the line by its own strict rules and answers "none" in a few milliseconds when it
//  is about something else, while Haiku is at work on it already.
//
//  A line is worth asking when it is short and has
//    a word that does something to a card, or says how it shall be (`act`: close, lock, next, bada, हटाओ), or
//    the name of a card, the screen, a key or Dak (`named`), or
//    "show / open / bring" together with a number (`carry` + `number`: "show the third").
//  strict (the PC agent mode, where "close this window" is about the PC): only with a `named` word.
//
//  The lists are the pack's; the brain's (manager/client_control/words.py) decide.
// ═══════════════════════════════════════════════════════════

import { LiveRules } from './rules.js'

/** One spelling where Hindi has two (फ़ाइल / फाइल, पाँच / पांच), as the brain does it. */
const oneSpelling = text => String(text ?? '').normalize('NFC').replaceAll('\u093c', '').replaceAll('\u0901', '\u0902')

export class ScreenLine {
  /** cfg: pack.screen */
  constructor(cfg) {
    this.maxWords = cfg.maxWords
    const words = list => new Set(list.map(w => oneSpelling(w)))
    this.act = words(cfg.act)
    this.carry = words(cfg.carry)
    this.number = words(cfg.number)
    this.named = words(cfg.named)
  }

  may(text, strict = false) {
    const ws = LiveRules.words(oneSpelling(text))
    if (ws.length === 0 || ws.length > this.maxWords) return false
    const has = set => ws.some(w => set.has(w))
    if (has(this.named)) return true
    return !strict && (has(this.act) || (has(this.carry) && has(this.number)))
  }
}
