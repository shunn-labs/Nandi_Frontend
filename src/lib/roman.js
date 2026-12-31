// ═══════════════════════════════════════════════════════════
//  roman.js  –  Hindi in English letters, the way people type it
//
//    roman('हो गया, दूसरी ट्यूब लाइट जल गई।') → 'Ho gaya, doosri tube light jal gayi.'
//
//  For the screen only: what was heard and what Nandi says come in Devanagari (the recogniser
//  and the voices need it) and are shown in English letters. A Hindi text the user asked for
//  comes in an answer's screen part and is never sent through here.
//
//  No model, no network: a table of common words, then rules for the rest. The brain has the
//  same rules (core/roman.py) and leads: roman/words.json and roman/cases.json are its files,
//  byte for byte. Change a word there, then copy both. Tests: roman.test.js.
// ═══════════════════════════════════════════════════════════
import DATA from './roman/words.json' with { type: 'json' }

const NUKTA = '\u093c'
const HALANT = '\u094d'
const NASAL = '\u0901\u0902'
const zip = (a, b) => Object.fromEntries([...a].map((c, i) => [c, b.split(' ')[i]]))
const CONS = zip('कखगघङचछजझञटठडढणतथदधनपफबभमयरलवशषसहळ',
  'k kh g gh n ch chh j jh n t th d dh n t th d dh n p f b bh m y r l v sh sh s h l')
const DOTTED = { क: 'k', ख: 'kh', ग: 'g', ज: 'z', फ: 'f', ड: 'd', ढ: 'dh', य: 'y' }
const ALONE = zip('अआइईउऊऋएऐओऔऑऍ', 'a A i I u U ri e ai o au O E')
const SIGN = zip('ािीुूृेैोौॉॅ', 'A i I u U ri e ai o au O E')
const WORD = /[\u0900-\u0963\u0970-\u097F\u200c\u200d]+/g
const HINDI = /[\u0900-\u097F]/

export const hasHindi = (text) => HINDI.test(String(text ?? ''))

/** One spelling for the table: no nukta, one nasal sign, no joiners (फ़ाइल = फाइल, हाँ = हां). */
const keyOf = (w) => w.normalize('NFD').replace(/[\u093c\u200c\u200d]/g, '').replace(/\u0901/g, '\u0902')
const table = (o) => new Map(Object.entries(o).map(([k, v]) => [keyOf(k), v]))
const WORDS = table(DATA.words)
const LOANS = table(DATA.loans)
const NONE = ['', '']

/** [['c','k'], ['v','a'], …]: c a consonant, v a vowel (a third item: the vowel nobody writes), n a nasal sign. */
function soundsOf(word) {
  const out = []
  const chars = [...word.normalize('NFD')]
  for (let i = 0; i < chars.length;) {
    const c = chars[i++]
    if (CONS[c]) {
      const dotted = chars[i] === NUKTA
      if (dotted) i++
      out.push(['c', dotted ? DOTTED[c] || CONS[c] : CONS[c]])
      if (chars[i] === HALANT) { out.at(-1).push('joined'); i++ }
      else if (SIGN[chars[i]]) out.push(['v', SIGN[chars[i++]]])
      else out.push(['v', 'a', 'silent?'])
    } else if (ALONE[c]) out.push(['v', ALONE[c]])
    else if (NASAL.includes(c)) out.push(['n', 'n'])
  }
  return out
}

const silent = (s) => s[0] === 'v' && s.length === 3

/** The written word keeps vowels nobody says: कर is "kar", करना "karna", सोमवार "somvar". */
function dropSilent(s) {
  if (s.filter(x => x[0] === 'v').length > 1 && s.at(-1)[0] === 'v' && silent(s.at(-1))) {
    const cluster = s.length > 2 && s.at(-3)[0] === 'c' && ['y', 'r', 'v'].includes(s.at(-2)[1])
    if (!cluster) s.pop()
  }
  for (let i = s.length - 3; i >= 2; i--) {
    if (silent(s[i]) && s[i - 1][0] === 'c' && 'vn'.includes(s[i - 2][0]) && s[i + 1][0] === 'c' && s[i + 2][0] === 'v') s.splice(i, 1)
  }
  return s
}

function byRule(word) {
  const s = dropSilent(soundsOf(word))
  const vowels = s.flatMap((x, i) => (x[0] === 'v' ? [i] : []))
  const single = vowels.length === 1
  let out = ''
  s.forEach((x, i) => {
    const kind = x[0]
    let sound = x[1]
    const before = i ? s[i - 1] : NONE
    const after = s[i + 1] || NONE
    const last = i === s.length - 1
    if (kind === 'c') {
      if (sound === 'v' && ['a', 'A', 'o', 'ai'].includes(after[1])) sound = 'w'
      else if (sound === 'chh' && before[1] === 'ch') { out = `${out.slice(0, -2)}cc`; sound = 'h' }
      else if (sound === 'chh' && i && before[0] !== 'n') sound = 'ch'
      else if (sound === 'n' && before[1] === 'j' && word.includes('ञ')) { out = out.slice(0, -1); sound = 'gy' }
      out += sound
      return
    }
    if (kind === 'n') {
      if (last) out = before[1] === 'e' ? `${out.slice(0, -1)}ein` : `${out}n`
      else out += ['p', 'b', 'm'].includes(after[1].slice(0, 1)) ? 'm' : 'n'
      return
    }
    const glide = before[0] === 'v' && ((sound === 'e' && ['a', 'A', 'i', 'I'].includes(before[1])) || (sound === 'I' && before[1] === 'a')) ? 'y' : ''
    const nasalEnd = after[0] === 'n' && i === s.length - 2
    const first = i === vowels[0]
    if (sound === 'A') sound = (i === 0 && after.length < 3) || (i && single && !last) ? 'aa' : 'a'
    else if (sound === 'I') sound = first && !last && !nasalEnd && after[0] !== 'v' && i ? 'ee' : 'i'
    else if (sound === 'U') sound = first && !last && after[0] !== 'v' ? 'oo' : 'u'
    else if (sound === 'a' && after.length === 2 && after[0] === 'c' && after[1] === 'h') {
      const then = s[i + 2] || NONE
      sound = then[0] === 'c' || (then[0] === '' && single) || silent(then) ? 'e' : 'a'
    }
    out += glide + ({ O: 'o', E: 'e' }[sound] || sound)
  })
  return out
}

/** One Devanagari word in English letters. */
function wordOf(w) {
  const key = keyOf(w)
  const hit = WORDS.get(key) || LOANS.get(key)
  if (hit) return hit
  for (const end of ['\u0947\u0902', '\u094b\u0902', '\u090f\u0902']) {            // लाइटें, फ़ाइलों: the English plural
    const stem = key.endsWith(end) && LOANS.get(key.slice(0, -end.length))
    if (stem) return stem.endsWith('s') ? stem : `${stem}s`
  }
  return byRule(w)
}

/** Does a sentence begin after this piece of text? (start: did one begin before it) */
function startsAfter(gap, start) {
  if (/[.!?।॥\n:][^\p{L}\p{N}_]*$/u.test(gap)) return !gap.trimEnd().endsWith(':') || gap.includes('\n')
  return start && !/[\p{L}\p{N}_]/u.test(gap)
}

/** The text with every Hindi word in English letters; everything else as it is. Sentences start with a capital. */
export function roman(text) {
  const t = String(text ?? '')
  if (!HINDI.test(t)) return t
  let out = ''
  let at = 0
  let start = true
  for (const m of t.matchAll(WORD)) {
    const gap = t.slice(at, m.index)
    start = startsAfter(gap, start)
    const w = wordOf(m[0])
    out += gap + (start && w ? w[0].toUpperCase() + w.slice(1) : w)
    start = false
    at = m.index + m[0].length
  }
  return (out + t.slice(at)).replace(/ ?[।॥]/g, '.').replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966))
}
