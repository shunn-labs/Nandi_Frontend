// ═══════════════════════════════════════════════════════════
//  rules.js  –  the free checks that run before any paid model
//
//  Port of the agent's mind/rules.py (via Kotlin LiveRules.kt); the word lists
//  come from the pack. Under a millisecond each. Matching works on whole words
//  (and short phrases) of the normalised text, in Latin and Devanagari script.
//  rules.test.js holds this to every answer the Python gave (rule-cases.json).
//
//  norm() is Python's, exactly: lower case; every run of characters that are
//  not \w, not Python whitespace and not Devanagari → one space; the danda
//  marks (। ॥) → spaces; then split on Python whitespace and join with " ".
// ═══════════════════════════════════════════════════════════

import { codePoints, kept, pySplit } from './pyfmt.js'

/** The sleep phrases that can only mean Nandi herself (the others, "shut down" or "quit", may be about a program). */
export const SLEEP_OR_REST = /(^| )(sleep|rest|so|sone|sojao|aaram|aram)( |$)|सो|आराम|स्लीप/

/** A longer line that also speaks of "the last command" has something of its own to say. */
const BACK_MAX_WORDS = 20

/** Between two clauses of a line. */
const CLAUSE = /[.,!?;:।॥—–-]+/

export class LiveRules {
  /** words: pack.words, th: pack.thresholds. */
  constructor(words, th) {
    this.w = words
    this.th = th
    // Going to sleep (pack v3): the name, then the sleep fillers removed (several-word ones first,
    // the longest first), then what is left must be EXACTLY one of the listed phrases: "Nandi PC shut
    // down kar do", "Nandi mujhe sona hai" or "so jao beta" never match and go to the judge.
    const sleepPhrases = words.sleepPhrases ?? []
    const sleepFillers = words.sleepFillers ?? []
    this.sleepSet = new Set(sleepPhrases.map(x => LiveRules.norm(x)))
    this.sleepMulti = sleepFillers.filter(x => LiveRules.norm(x).includes(' '))
      .sort((a, b) => b.length - a.length).map(x => LiveRules.norm(x))      // stable, by the raw length (Kotlin)
    const whom = words.whom ?? {}
    const set = k => new Set((whom[k] ?? []).map(x => LiveRules.norm(x)))
    this.whomSets = { you: set('you'), youAlone: set('you_alone'), before: set('before'), after: set('after'), other: set('other'),
      not: set('not'), saying: set('saying'), said: set('said'), was: set('was'), small: set('small'), no: words.no ?? new Set(),
      else: (whom.else ?? []).map(x => LiveRules.norm(x)) }
    const back = words.back ?? {}
    const backSet = k => new Set((back[k] ?? []).map(x => LiveRules.norm(x)))
    this.backSets = { which: backSet('which'), order: backSet('order'), line: backSet('line'), that: backSet('that'), do: backSet('do'),
      no: backSet('no'), small: backSet('small'), past: backSet('past'), mine: backSet('mine'),
      said: (back.said ?? []).map(x => LiveRules.norm(x)), about: (back.about ?? []).map(x => LiveRules.norm(x)) }
    this.sleepSingle = new Set(sleepFillers.filter(x => !LiveRules.norm(x).includes(' ')).map(x => LiveRules.norm(x)))
  }

  /** Lower case, punctuation (incl. the Devanagari danda) → spaces. Python's `\w`, exactly. */
  static norm(text) {
    const low = text.toLowerCase()
    let s = ''
    let gap = false
    for (const ch of low) {
      if (kept(ch.codePointAt(0))) {
        s += ch
        gap = false
      } else if (!gap) {
        s += ' '
        gap = true
      }
    }
    s = s.replaceAll('।', ' ').replaceAll('॥', ' ')
    return pySplit(s).join(' ')
  }

  static words(text) {
    const n = LiveRules.norm(text)
    return n === '' ? [] : n.split(' ')
  }

  wordCount(text) {
    return LiveRules.words(text).length
  }

  hasPhrase(text, phrases) {
    const n = ` ${LiveRules.norm(text)} `
    return phrases.some(p => n.includes(` ${LiveRules.norm(p)} `))
  }

  hasName(text) {
    return LiveRules.words(text).some(x => this.w.name.has(x))
  }

  withoutName(text) {
    return LiveRules.words(text).filter(x => !this.w.name.has(x) && !this.w.namePrefix.has(x))
  }

  isFiller(text) {
    const ws = this.withoutName(text)
    return LiveRules.words(text).length > 0 && ws.every(x => this.w.fillers.has(x))
  }

  isStop(text) {
    const ws = this.withoutName(text)
    if (ws.length === 0 || ws.length > this.th.stopMaxWords) return false
    return ws.some(x => this.w.stopWords.has(x)) || this.hasPhrase(ws.join(' '), this.w.stopPhrases)
  }

  /**
   * Spec L-013, the voice door: what a stop line names ("stop the WhatsApp one" → ["whatsapp"]): its
   * words without the name, the stop phrases and words, the fillers and the words that never name
   * anything (pack v10 brain.voice_door.no_target_words). Empty for "ruko", "stop it", "Nandi, stop this".
   */
  stopTarget(text, noTarget = new Set()) {
    let rest = ` ${this.withoutName(text).join(' ')} `
    for (const p of this.w.stopPhrases) {
      const n = ` ${LiveRules.norm(p)} `
      if (n.trim() === '') continue
      while (rest.includes(n)) rest = rest.replaceAll(n, ' ')
    }
    return rest.split(' ').filter(x => x !== '' && !this.w.stopWords.has(x) && !this.w.fillers.has(x) && !noTarget.has(x))
  }

  /** "Nandi?", "Nandi, are you there?", "नंदी सुन रहे हो?" */
  isPresence(text) {
    if (!this.hasName(text)) return false
    const rest = this.withoutName(text)
    return rest.length === 0 || (rest.length <= this.th.presenceMaxWords && this.hasPhrase(text, this.w.presence))
  }

  /** v4: the command sends, calls, deletes, pays or shuts something down (pack words.risky): it is held. */
  isRisky(command) { return this.hasPhrase(command, this.w.risky ?? []) }
  /** Spec L-042: a command that begins with what it waits for, or with a time ("When the copy is finished, …", "At eleven, …"). */
  waits(command) {
    const n = `${LiveRules.norm(command)} `
    return (this.w.waits ?? []).some(w => n.startsWith(`${LiveRules.norm(w)} `))
  }
  isBusyOn(text) { return this.hasName(text) && this.hasPhrase(text, this.w.busyOn) }
  isBusyOff(text) { return this.hasName(text) && this.hasPhrase(text, this.w.busyOff) }

  /**
   * Spec L-035: a line that says whom another line was for, and nothing else: 'nandi' ("I was talking to you", "तुमसे ही
   * बोला था", "it wasn't for anyone else"), 'not_nandi' ("not you", "वो तुम्हारे लिए नहीं था", "I was talking to my wife") or ''.
   * Every word must be one of pack words.whom, but for one name; every clause that says it must say the same. "I was
   * talking to you, turn on the fan" and "not that light" have other words in them: they go to the judge.
   */
  whom(text) {
    let found = ''
    for (const clause of text.split(CLAUSE)) {
      const says = this.whomClause(this.withoutName(clause))
      if (says == null || (found !== '' && says !== '' && says !== found)) return ''
      found = says || found
    }
    return found
  }

  /** One clause of it: nandi | not_nandi | '' (says nothing about whom) | null (it is about something else). */
  whomClause(ws) {
    const w = this.whomSets
    const b = this.backSets
    while (ws.length > 1 && w.not.has(ws[0]) && w.no.has(ws[0])) ws = ws.slice(1)     // "नहीं मैं तुमसे …": a no, not a "not"
    if (ws.length && w.was.has(ws[0]) && !w.not.has(ws[0])) return null               // "was I talking to you?"
    const has = { you: false, alone: false, other: false, person: false, else: false, not: false, saying: false, said: false, was: false }
    const line = ` ${ws.join(' ')} `
    has.else = w.else.some(p => line.includes(` ${p} `))
    const rest = w.else.reduce((x, p) => x.replaceAll(` ${p} `, ' '), line).split(' ').filter(x => x !== '')
    for (const [i, x] of rest.entries()) {
      const led = w.before.has(rest[i - 1])
      const followed = w.after.has(rest[i + 1])
      if (w.was.has(x)) has.was = true
      if (w.you.has(x) || (w.youAlone.has(x) && (led || followed))) has.you = true
      else if (w.youAlone.has(x)) has.alone = true
      else if (w.not.has(x)) has.not = true
      else if (w.saying.has(x)) has.saying = true
      else if (w.said.has(x)) has.said = true
      else if (w.other.has(x)) has.other = true
      else if (w.small.has(x) || w.was.has(x) || w.before.has(x) || w.after.has(x)) continue
      else if (b.which.has(x) || b.order.has(x) || b.line.has(x)) continue             // "the previous command was for you"
      else if (!has.person && (followed || (led && (rest[i - 1] !== 'to' || w.saying.has(rest[i - 2]))))) has.person = true    // a name, "my wife"; not "to close this"
      else return null
    }
    const told = has.saying || has.said || has.was
    const you = has.you || (has.alone && has.not && !has.saying && !has.said)
    const other = has.else || has.other || has.person
    if ((has.you || has.alone) && other) return null
    if (you) return has.not ? 'not_nandi' : told ? 'nandi' : ''
    if (!other) return ''
    if (has.not) return told ? 'nandi' : ''
    if (has.person || has.other) return has.saying || (has.other && has.was) ? 'not_nandi' : ''     // "I told Rahul" says it only beside "not you"
    return told ? 'not_nandi' : ''
  }

  /**
   * Spec L-037: does this line point back to one he said before ("do the previous command", "that last sentence was for you",
   * "जो मैंने बोला वो करो")? 'sure': it says nothing else, and that it is to be done; 'maybe': it says more, or something else about
   * it ("what was the last line?", "the previous command, the one about the light", "वो balcony वाली बात"), so somebody has to
   * read it; '' : no.
   */
  back(text) {
    const b = this.backSets
    const w = this.whomSets
    const ws = this.withoutName(text)
    const thing = x => b.order.has(x) || b.line.has(x)
    const near = (from, to) => ws.slice(from, to).every(x => b.small.has(x) || b.that.has(x) || w.small.has(x))
    const points = ws.some((x, i) => b.which.has(x) && ws.some((y, k) => thing(y) &&
      ((k > i && k - i <= 3 && near(i + 1, k)) || (i > k && i - k <= 2 && near(k + 1, i)))))
    const line = ` ${ws.join(' ')} `
    const said = b.said.filter(p => line.includes(` ${p} `))
    const order = ws.some(x => b.that.has(x)) && ws.some(x => b.order.has(x)) && ws.some(x => w.was.has(x) || x === 'is' || x === 'है' || x === 'hai')
    if (ws.length > BACK_MAX_WORDS) return ''
    if (!points && !said.length && !order) return this.hintsBack(ws, line) ? 'maybe' : ''
    const rest = said.reduce((s, p) => s.replaceAll(` ${p} `, ' '), line).split(' ').filter(x => x !== '')
    const known = x => b.which.has(x) || thing(x) || b.that.has(x) || b.do.has(x) || b.small.has(x) || w.small.has(x) ||
      w.you.has(x) || w.youAlone.has(x) || w.before.has(x) || w.after.has(x) || w.said.has(x) || w.was.has(x)
    const wanted = rest.some(x => b.do.has(x) || w.you.has(x) || w.youAlone.has(x)) || (order && !points) ||
      rest.filter(thing).length > 1
    return wanted && rest.every(known) && !ws.some(x => b.no.has(x) || w.not.has(x)) ? 'sure' : 'maybe'
  }

  /** Words that often go with pointing back: "the thing about …", "जो मैंने … बोला था", "वो … वाली बात", "that was for you, …". */
  hintsBack(ws, line) {
    const b = this.backSets
    const w = this.whomSets
    if (b.about.some(p => line.includes(` ${p} `))) return true
    if (ws.some(x => b.past.has(x)) && ws.some(x => b.mine.has(x))) return true
    const you = ws.some((x, i) => w.you.has(x) || (w.youAlone.has(x) && w.before.has(ws[i - 1])))
    return you && ws.some(x => w.was.has(x) || w.said.has(x) || b.past.has(x))
  }

  isNotForYou(text) { return this.whom(text) === 'not_nandi' }
  isWasForYou(text) { return this.whom(text) === 'nandi' }

  /**
   * "Nandi, you can sleep now", "Nandi ek kaam karo tum so jao", "नंदी, अब सो जाओ": the name and
   * nothing else but a listed sleep phrase (and fillers).
   */
  isSleep(text) {
    if (!this.hasName(text)) return false
    let rest = ` ${this.withoutName(text).join(' ')} `
    for (const f of this.sleepMulti) rest = rest.replaceAll(` ${f} `, ' ')
    const ws = rest.split(' ').filter(x => x !== '')
    while (ws.length && this.sleepSingle.has(ws[0])) ws.shift()               // one-word fillers only around the
    while (ws.length && this.sleepSingle.has(ws[ws.length - 1])) ws.pop()     // phrase ("go to sleep" keeps its "to")
    return ws.length > 0 && this.sleepSet.has(ws.join(' '))
  }

  /** A command line that ends by telling Nandi to sleep: "Nandi lights off karo aur tum so jao". */
  endsWithSleep(text) {
    return this.hasName(text) && this.endsWithOne(text, this.sleepSet)
  }

  /**
   * spec L-029: his answer to a card, or a word about the screen, that ends with "… and then you can sleep". It is
   * known to be for Nandi, so no name is needed; only phrases that speak of sleep or rest count ("… and shut down"
   * may be about the PC).
   */
  thenSleeps(text) {
    return this.endsWithOne(text, [...this.sleepSet].filter(p => SLEEP_OR_REST.test(p)))
  }

  endsWithOne(text, phrases) {
    const ws = this.withoutName(text)
    while (ws.length && this.sleepSingle.has(ws[ws.length - 1])) ws.pop()
    const tail = ' ' + ws.join(' ')
    for (const p of phrases) if (tail.endsWith(` ${p}`)) return true
    return false
  }

  /** true = yes, false = no, null = neither (or both). */
  yesNo(text) {
    const rest = this.withoutName(text)
    const ws = new Set(rest)
    const joined = rest.join(' ')
    const no = [...ws].some(x => this.w.no.has(x))
    const yes = [...ws].some(x => this.w.yes.has(x)) || this.w.yesPhrases.some(p => joined.includes(p))
    if (no && !yes) return false
    if (yes && !no) return true
    return null
  }

  /**
   * His words beyond a short answer (spec L-032): without her name, the fillers, every yes and no, these phrases and the
   * words that may stand beside them. "haan zara dikhao" → [], "haan light band karo" → ["light", "band"].
   */
  beyond(text, phrases, beside) {
    let rest = ` ${this.withoutName(text).join(' ')} `
    for (const p of [...phrases, ...this.w.yesPhrases].map(x => LiveRules.norm(x)).sort((a, b) => b.length - a.length)) {
      while (p !== '' && rest.includes(` ${p} `)) rest = rest.replace(` ${p} `, ' ')
    }
    return rest.split(' ').filter(x => x !== '' && !beside.has(x) && !this.w.fillers.has(x) && !this.w.yes.has(x) && !this.w.no.has(x))
  }

  /** spec L-039: her words must be at least this part of the line's length: her "Okay." inside his "Okay, open my mail" is no echo. */
  static ECHO_COVERS = 0.6

  /** 0..1: how much of what was heard is something Nandi itself said (one thing, or all of it in a row). */
  echoScore(heard, spoken) {
    const h = LiveRules.norm(heard)
    if (h === '' || spoken.length === 0) return 0
    const hw = h.split(' ')
    const said = spoken.map(s => LiveRules.norm(s)).filter(s => s !== '')
    if (said.length > 1) said.push(said.join(' '))
    let best = 0
    for (const sn of said) {
      if (hw.length > 1 && sn.length < LiveRules.ECHO_COVERS * h.length) continue
      const score = hw.length === 1 ? (sn.split(' ').includes(hw[0]) ? 1 : 0)
        : Similarity.partialRatio(h, sn) / 100
      best = Math.max(best, score)
    }
    return best
  }

  isEcho(heard, spoken, threshold = this.th.echoMatch) {
    return this.echoScore(heard, spoken) >= threshold
  }
}

/**
 * rapidfuzz's fuzz.partial_ratio (0..100): the best Indel similarity of the shorter string
 * against every window of the longer one of the same length, and against the longer one's
 * shorter prefixes and suffixes (both ways round when the lengths are equal). rapidfuzz prunes
 * that search; checking every window gives the same maximum. Code points, as in Python.
 * (Kotlin uses a 64-bit bit-parallel LCS up to 64 code points and this plain table above; both
 * give the same LCS, so only the table is ported.)
 */
export const Similarity = {
  partialRatio(a, b) {
    let s1 = codePoints(a)
    let s2 = codePoints(b)
    if (s1.length > s2.length) [s1, s2] = [s2, s1]
    if (s1.length === 0 || s2.length === 0) return s1.length === s2.length ? 100 : 0
    let best = windows(s1, s2)
    if (best !== 100 && s1.length === s2.length) best = Math.max(best, windows(s2, s1))
    return best
  },
}

function windows(s1, s2) {
  const len1 = s1.length
  const len2 = s2.length
  const prev0 = new Int32Array(len1 + 1)
  const cur0 = new Int32Array(len1 + 1)
  /** Longest common subsequence of s1 and s2[from, to). */
  const lcs = (from, to) => {
    let prev = prev0.fill(0)
    let cur = cur0.fill(0)
    for (let k = from; k < to; k++) {
      const c = s2[k]
      for (let i = 1; i <= len1; i++) {
        cur[i] = s1[i - 1] === c ? prev[i - 1] + 1 : Math.max(prev[i], cur[i - 1])
      }
      const t = prev
      prev = cur
      cur = t
    }
    return prev[len1]
  }
  let best = 0
  const score = (from, to) => {
    const n = to - from
    const dist = len1 + n - 2 * lcs(from, to)
    const r = (1 - dist / (len1 + n)) * 100
    if (r > best) best = r
  }
  for (let i = 0; i <= len2 - len1; i++) {
    score(i, i + len1)
    if (best === 100) return best
  }
  for (let i = 1; i < len1; i++) score(0, i)
  for (let i = len2 - len1 + 1; i < len2; i++) score(i, len2)
  return best
}
