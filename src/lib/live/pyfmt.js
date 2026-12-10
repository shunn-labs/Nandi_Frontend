// ═══════════════════════════════════════════════════════════
//  pyfmt.js  –  the agent's Python habits, copied exactly
//
//  Nandi Live's logic is the agent's Python (Nandi_Conversation_Agent); the
//  Kotlin port and this JavaScript port must give the same answers, and the
//  shared test cases (test/rule-cases.json) were recorded from the Python. So
//  wherever Python behaves differently from plain JavaScript, the Python way
//  is written out here once:
//
//    isSpace(cp)      str.isspace(): drives split(), strip() and \s (JS \s differs)
//    isWord(cp)       re's \w: letters, numbers and "_"
//    kept(cp)         rules.py _PUNCT keeps \w, \s and the Devanagari block
//    pySplit/pyStrip  str.split() / str.strip() with that one space predicate
//    cpLen/cpTake     len(s) / s[:n] count code points, not UTF-16 units
//    roundHalfEven    round(x): halves go to the even neighbour
//    pyRound(x, n)    round(x, n): exact decimal rounding of the binary value
//    pyFixed(x, n)    f"{x:.nf}" (and fmt0 = f"{x:.0f}"), "-0" included
//    pyMod(a, n)      a % n floors (ring indexes)
// ═══════════════════════════════════════════════════════════

/** Python's str.isspace() for one code point (the bidi classes B, S, WS and Zs). */
export function isSpace(cp) {
  return (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x20) || cp === 0x85 || cp === 0xa0 ||
    cp === 0x1680 || (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 ||
    cp === 0x202f || cp === 0x205f || cp === 0x3000
}

const WORD = /[\p{L}\p{N}_]/u

/** Python re's \w on str: letters (L*), numbers (Nd, Nl, No) and the underscore. */
export function isWord(cp) {
  if (cp < 0x80) {
    return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || cp === 0x5f
  }
  return WORD.test(String.fromCodePoint(cp))
}

/**
 * What rules.py's `[^\w\sऀ-ॿ]+` keeps: word characters, spaces and the whole
 * Devanagari block (its vowel signs are marks, not \w, in Python).
 */
export function kept(cp) {
  return isWord(cp) || isSpace(cp) || (cp >= 0x0900 && cp <= 0x097f)
}

/** The code points of a string (Python's view of it). */
export function codePoints(s) {
  const out = []
  for (const ch of s) out.push(ch.codePointAt(0))
  return out
}

/** len(s) in Python. */
export function cpLen(s) {
  let n = 0
  for (const _ of s) n++     // eslint-disable-line no-unused-vars
  return n
}

/** s[:n] in Python (Kotlin's takeCodePoints). */
export function cpTake(s, n) {
  if (s.length <= n) return s                     // fewer UTF-16 units than n: fewer code points too
  let out = ''
  let i = 0
  for (const ch of s) {
    if (i++ >= n) break
    out += ch
  }
  return out
}

/** str.split() with no argument: runs of Python whitespace, empty parts dropped. */
export function pySplit(s) {
  const out = []
  let cur = ''
  for (const ch of s) {
    if (isSpace(ch.codePointAt(0))) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
    } else {
      cur += ch
    }
  }
  if (cur) out.push(cur)
  return out
}

/** str.strip() with no argument. Every Python space is one UTF-16 unit, so units are safe here. */
export function pyStrip(s) {
  let a = 0
  let b = s.length
  while (a < b && isSpace(s.charCodeAt(a))) a++
  while (b > a && isSpace(s.charCodeAt(b - 1))) b--
  return a === 0 && b === s.length ? s : s.slice(a, b)
}

/** Nothing but Python whitespace (or empty): `not s.strip()`. */
export function isBlank(s) {
  return pyStrip(s) === ''
}

/** Python's a % n: the result takes the sign of n (ring indexes stay non-negative). */
export function pyMod(a, n) {
  return ((a % n) + n) % n
}

/** Python's round(x) (no ndigits): halves to the even neighbour; an integer, never -0. */
export function roundHalfEven(x) {
  if (!Number.isFinite(x)) return x
  const f = Math.floor(x)
  const d = x - f                                 // exact for doubles
  let r
  if (d < 0.5) r = f
  else if (d > 0.5) r = f + 1
  else r = f % 2 === 0 ? f : f + 1
  return r === 0 ? 0 : r
}

// ── exact decimal rounding of a binary double (what Python's round and format do) ──

const VIEW = new DataView(new ArrayBuffer(8))

/** |x| = mant · 2^exp exactly, for a finite x. */
function exactParts(x) {
  VIEW.setFloat64(0, x)
  const hi = VIEW.getUint32(0)
  const lo = VIEW.getUint32(4)
  const neg = hi >>> 31 === 1
  const e = (hi >>> 20) & 0x7ff
  let mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo)
  let exp
  if (e === 0) {
    exp = -1074
  } else {
    mant |= 1n << 52n
    exp = e - 1075
  }
  return { neg, mant, exp }
}

/** x · 10^n rounded half-even to an integer, on the exact value of x: { neg, q }. */
function scaledHalfEven(x, n) {
  const { neg, mant, exp } = exactParts(x)
  const num = mant * 10n ** BigInt(n)
  if (exp >= 0) return { neg, q: num << BigInt(exp) }
  const den = 1n << BigInt(-exp)
  let q = num / den
  const r2 = (num % den) * 2n
  if (r2 > den || (r2 === den && (q & 1n) === 1n)) q += 1n
  return { neg, q }
}

/**
 * f"{x:.{n}f}": the exact binary value, halves to the even neighbour. Negative
 * values that round to zero keep their sign ("-0", "-0.0"), as Python prints them.
 */
export function pyFixed(x, n = 0) {
  if (Number.isNaN(x)) return 'nan'
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf'
  const { neg, q } = scaledHalfEven(x, n)
  let digits = q.toString()
  if (n > 0) {
    digits = digits.padStart(n + 1, '0')
    digits = `${digits.slice(0, -n)}.${digits.slice(-n)}`
  }
  return (neg ? '-' : '') + digits
}

/** f"{x:.0f}" (Kotlin: fmt0; Kotlin prints "0" where Python prints "-0": Python wins). */
export function fmt0(x) {
  return pyFixed(x, 0)
}

/** Python's round(x, n) for n >= 1: the nearest double to the exactly rounded decimal. */
export function pyRound(x, n) {
  if (!Number.isFinite(x)) return x
  return Number(pyFixed(x, n))
}

/** Kotlin's Double.toString for the plain numbers a report prints (1.0, 0.95). */
export function ktDouble(x) {
  if (Number.isInteger(x) && Math.abs(x) < 1e7) return `${x}.0`
  return String(x)
}
