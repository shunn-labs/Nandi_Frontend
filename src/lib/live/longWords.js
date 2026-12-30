// ═══════════════════════════════════════════════════════════
//  longWords.js  –  the words around a long command (spec L-038)
//
//  Long listening: he tells Nandi something long, with pauses to think, and she
//  listens until his ending words (longListen.js holds the text, conductor.js runs
//  it). Which words begin it, end it and answer "Shall I start?" is decided here, by
//  word lists alone (pack words.long), at once and without a model:
//    begins(text)   "activate long listening mode", "I want to tell you a big task, listen carefully"
//    ends(text)     "…and send it to Rahul. That's it, now you can proceed."
//    answer(text)   after the question: "yes, start", "no, wait", "cancel it", "yes, and also …"
//
//  A line is read as its words, each knowing whether a new clause begins with it
//  (after a comma or a full stop). "Covered" words are made of listed phrases only;
//  anything else in a line is what he wants done, and is never lost.
//  Plain logic (tests: longWords.test.js).
// ═══════════════════════════════════════════════════════════

import { LiveRules, SLEEP_OR_REST } from './rules.js'

const CLAUSE_END = /[.,!?;:।॥…—–-]["'”’)\]]*$/u

/** Its name with this many other words around it is the wish for it. */
const NAMED_WORDS = 6
/** "Is long listening mode on?" asks about it. */
const QUESTION = new Set(['is', 'are', 'was', 'क्या', 'kya'])

/** A line as words: ws[i] the word, tok[i] the written word it belongs to, first[i] whether a clause begins with it. */
class Line {
  constructor(text) {
    this.toks = String(text ?? '').trim().split(/\s+/u).filter(x => x !== '')
    this.ws = []
    this.tok = []
    this.first = []
    let clause = true
    this.toks.forEach((t, k) => {
      for (const w of LiveRules.words(t)) {
        this.ws.push(w)
        this.tok.push(k)
        this.first.push(clause)
        clause = false
      }
      if (CLAUSE_END.test(t)) clause = true
    })
    this.n = this.ws.length
  }

  /** The text from word i on. */
  from(i) {
    return i >= this.n ? '' : this.toks.slice(this.tok[i]).join(' ')
  }

  /** The text before word i, without what only led over to the rest. */
  before(i) {
    return i >= this.n ? this.toks.join(' ') : this.toks.slice(0, this.tok[i]).join(' ').replace(/[\s,;:–—-]+$/u, '')
  }

  begins(i) {
    return i >= this.n || this.first[i]
  }
}

/** Phrases as word lists, by their first word. */
class Phrases {
  constructor(...lists) {
    this.by = new Map()
    for (const p of lists.flat()) {
      const ws = LiveRules.words(p)
      if (!ws.length) continue
      if (!this.by.has(ws[0])) this.by.set(ws[0], [])
      this.by.get(ws[0]).push(ws)
    }
  }

  /** The lengths of the phrases that stand at word i. */
  at(ws, i) {
    return (this.by.get(ws[i]) ?? []).filter(p => p.every((w, k) => ws[i + k] === w)).map(p => p.length)
  }

  /** The longest of them, 0 = none. */
  longest(ws, i) {
    return Math.max(0, ...this.at(ws, i))
  }

  within(ws, from, to) {
    for (let i = from; i < to; i++) if (this.at(ws, i).some(k => i + k <= to)) return true
    return false
  }
}

export class LongWords {
  /** words: the pack's words (words.long null in an older pack: nothing begins); rules: LiveRules of the same pack. */
  constructor(words, rules) {
    const l = words.long
    this.known = l != null
    this.rules = rules
    if (!this.known) return
    const names = [...(words.name ?? []), ...(words.namePrefix ?? [])]
    const fillers = [...words.fillers]
    const yes = [...words.yes, ...l.yes]
    const sleeps = [...words.sleepPhrases].filter(p => SLEEP_OR_REST.test(p))
    this.name = new Phrases(l.mode)
    this.act = new Phrases(l.act)
    this.me = new Phrases(l.me)
    this.tell = new Phrases(l.tell)
    this.size = new Phrases(l.size)
    this.thing = new Phrases(l.thing)
    this.you = new Phrases(l.you)
    this.listen = new Phrases(l.listen)
    this.note = new Phrases(l.note)
    this.opening = new Phrases(names, fillers, l.small, l.mode, l.act, l.me, l.tell, l.size, l.thing, l.you, l.listen)
    this.never = new Phrases(l.never)
    this.noting = new Phrases(names, fillers, l.small, l.me, l.tell, l.size, l.thing, l.you, l.listen, l.note)
    this.end = new Phrases(l.end, words.dictationEnd.filter(p => LiveRules.words(p).length > 1 && !l.end_alone.includes(p)))
    const closes = l.close.flatMap(c => l.mode.flatMap(m => [`${c} ${m}`, `${c} the ${m}`, `${m} ${c}`]))      // "stop long listening mode"
    this.endAlone = new Phrases(l.end_alone, closes)
    this.endAnywhere = new Phrases(l.end_anywhere)
    this.sleep = new Phrases(sleeps.filter(p => LiveRules.words(p).length > 1))
    this.over = new Phrases(names, fillers, l.over)                 // what leads over to the ending words
    this.closing = new Phrases(names, fillers, yes, [...words.no], words.dictationEnd, words.dictationEndTail ?? [], l.end, l.end_alone,
      l.end_anywhere, l.over, l.start, l.sleep_lead, sleeps, closes)
    this.yes = new Phrases(yes, l.start)
    this.start = new Phrases(l.start, l.end, l.end_alone, words.dictationEnd)
    this.wait = new Phrases(l.wait, words.more ?? [])
    this.waitOnly = new Phrases(l.wait.filter(p => !l.go_on.includes(p)))       // "chalo, go ahead aur start karo" is no "aur …"
    this.no = new Phrases([...words.no], l.no)
    this.dont = new Phrases(l.dont)
    this.cancel = new Phrases(l.cancel, words.cancelPlan ?? [])
    this.whole = new Phrases(l.whole, l.mode)
    this.answers = new Phrases(names, fillers, yes, [...words.no], l.no, l.start, l.end, l.end_alone, l.end_anywhere, words.dictationEnd,
      words.dictationEndTail ?? [], l.over, l.wait, words.more ?? [], l.dont, l.cancel, words.cancelPlan ?? [], l.whole, l.mode, l.sleep_lead,
      sleeps, closes)
    this.redo = new Phrases(l.redo, l.start, l.act)
    this.asking = new Phrases(names, fillers, l.small, yes, l.redo, l.start, l.act, l.mode, l.size, l.thing, l.whole, l.piece)
    this.idle = new Phrases(names, fillers, l.wait, l.over)
    this.remove = new Phrases(l.remove, words.removeLast ?? [])
    this.removing = new Phrases(names, fillers, l.remove, words.removeLast ?? [], l.over, l.piece)
  }

  /** How far a line's words from `from` on are made of these phrases only. */
  cover(line, phrases, from = 0) {
    const ok = new Array(line.n + 1).fill(false)
    ok[from] = true
    let far = from
    for (let i = from; i < line.n; i++) {
      if (!ok[i]) continue
      for (const k of phrases.at(line.ws, i)) {
        ok[i + k] = true
        far = Math.max(far, i + k)
      }
    }
    return far
  }

  /**
   * Does he ask her to listen to something long? null, or { rest, byName }: rest = what he has said of it already ('' = he only announced it).
   * By name ("activate long listening mode"), by "listen carefully", or by what he is about to do ("I want to tell you a big task").
   */
  begins(text) {
    if (!this.known) return null
    const line = new Line(text)
    if (this.namesIt(line)) return { rest: '', byName: true }
    const far = this.cover(line, this.opening)
    if (far === 0 || QUESTION.has(line.ws.find(w => !this.rules.hasName(w)))) return null
    for (let p = far; p > 0; p--) if (line.begins(p)) {
      const r = this.announced(line, p)
      if (r != null) return r
    }
    return line.begins(far) ? null : this.announced(line, far)
  }

  /** "TD mode laga do yaar": its name, a few other words, and none that asks about it or ends it. */
  namesIt(line) {
    const names = line.ws.map((_, i) => this.name.longest(line.ws, i))
    const k = Math.max(0, ...names)
    return k > 0 && line.n - k <= NAMED_WORDS && !this.never.within(line.ws, 0, line.n) && names.filter(x => x > 1).length > 0
  }

  /** The same for the words before p, all of them of the listed kinds. */
  announced(line, p) {
    const has = x => x.within(line.ws, 0, p)
    const alone = line.begins(p)                                   // the announcement stands by itself
    const byName = has(this.name) && (has(this.act) || (alone && !this.never.within(line.ws, 0, p)))     // "about this listening mode …"
    const listen = has(this.listen) && alone
    const about = has(this.me) && has(this.tell) && has(this.size) && has(this.thing) && (alone || has(this.you))
    if (!byName && !listen && !about) return null
    return { rest: alone ? line.from(p) : line.toks.join(' '), byName }
  }

  /** May it be the wish to tell something long, in words the lists do not cover? Somebody has to read it then. */
  hints(text) {
    if (!this.known) return false
    const line = new Line(text)
    const has = x => x.within(line.ws, 0, line.n)
    return has(this.name) || has(this.listen) || (has(this.size) && has(this.tell) && has(this.thing))
  }

  /** Is this only "note this plan", "I will dictate something" (said to somebody who takes it down), with nothing of it yet? */
  announces(text) {
    if (!this.known) return false
    const line = new Line(text)
    return line.n > 0 && this.cover(line, this.noting) === line.n
  }

  /** "Do that long command": the one he told and that was not started. Nothing else in the line. */
  wantsKept(text) {
    if (!this.known) return false
    const line = new Line(text)
    const has = x => x.within(line.ws, 0, line.n)
    return line.n > 0 && has(this.redo) && (has(this.name) || (has(this.size) && has(this.thing))) && this.cover(line, this.asking) === line.n
  }

  /**
   * Does the line end in ending words? null, or { rest, sleep }: what stands before them, and whether she may sleep after it.
   * A single "done" ends it only as a clause of its own ("the layout is done" is what he tells her).
   */
  ends(text) {
    if (!this.known) return null
    const line = new Line(text)
    for (let i = 0; i < line.n; i++) {
      if (this.cover(line, this.closing, i) !== line.n) continue   // from here on nothing but closing words
      let lead = i                                                 // "and that's it", "okay so, that's it"
      for (let k = this.leads(line, lead); k > 0; k = this.leads(line, lead)) lead -= k
      const strong = this.end.longest(line.ws, i) > 0 || this.endAnywhere.longest(line.ws, i) > 0
      const weak = this.endAlone.longest(line.ws, i) > 0 && (line.first[i] || line.first[lead])
      const sleeps = this.sleep.within(line.ws, i, line.n)
      const sleep = this.sleep.longest(line.ws, i) > 0 && lead < i
      if (strong || weak || sleep) return { rest: line.before(lead), sleep: sleeps }
    }
    return null
  }

  /** How many words right before word i only lead over to it ("and", "I think"). */
  leads(line, i) {
    for (let k = 1; k <= Math.min(3, i); k++) if (this.over.at(line.ws, i - k).includes(k)) return k
    return 0
  }

  /**
   * His answer to "Shall I start?": { is, rest, sleep }: is = start | more | cancel | '' (no answer: he goes on telling);
   * rest: what he said besides ("yes, and also …").
   */
  answer(text) {
    const line = new Line(text)
    const p = this.cover(line, this.answers)
    const none = { is: '', rest: line.toks.join(' '), sleep: false }
    if (p === 0) return none
    if (p === line.n) return { is: this.decide(line, p), rest: '', sleep: this.sleep.within(line.ws, 0, p) }
    let cut = 0
    for (let i = 1; i <= p; i++) if (line.first[i] && this.decide(line, i) !== '') cut = i     // "Yes, … and also open …": the clauses before it
    if (cut > 0) return { is: this.decide(line, cut), rest: line.from(cut), sleep: false }
    if (line.n - p <= 2 && this.decide(line, p) === 'start') return { is: 'start', rest: '', sleep: false }     // "yes please do it quickly"
    return none
  }

  decide(line, to) {
    const has = x => x.within(line.ws, 0, to)
    if (has(this.cancel)) return 'cancel'
    if (has(this.dont) || has(has(this.start) ? this.waitOnly : this.wait)) return 'more'
    if (has(this.start)) return 'start'
    if (has(this.no)) return 'more'
    return has(this.yes) ? 'start' : ''
  }

  /** "Cancel this", and nothing else. It may still belong to what he tells ("the meeting at five … cancel it"). */
  cancels(text) {
    const line = new Line(text)
    return line.n > 0 && this.cancel.within(line.ws, 0, line.n) && this.cover(line, this.answers) === line.n
  }

  /** "Nandi, cancel it", "cancel this command": it is about all he said. */
  drops(text) {
    const line = new Line(text)
    return this.cancels(text) && (this.whole.within(line.ws, 0, line.n) || this.rules.hasName(text))
  }

  /** "Remove the last one": the piece before goes. */
  removes(text) {
    const line = new Line(text)
    return line.n > 0 && this.remove.within(line.ws, 0, line.n) && this.cover(line, this.removing) === line.n
  }

  /** "Hmm", "wait", "one minute": nothing to keep. */
  nothing(text) {
    const line = new Line(text)
    return this.cover(line, this.idle) === line.n
  }
}
