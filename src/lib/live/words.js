// ═══════════════════════════════════════════════════════════
//  words.js  –  the owner's word list for speech-to-text (spec L-031)
//
//  Speech-to-text writes everyday words well and gets names wrong ("Brinki"
//  for Bhringi). Nandi's brain keeps the names and hard words he uses, with
//  what they were misheard as, and learns new ones each night:
//    GET <httpUrl>/api/live/words → { focus, context, pairs, count, version }
//
//    focus    the words that need help most, her name first → the transcriber's
//             key words (keyterms), with every connection
//    context  one sentence with the first of them in it → what the transcriber
//             is told was said before (previous_text)
//    pairs    [wrong form, right word] → correct(): the line as the judge reads
//             it, with the right word in its place. Only forms nobody says and
//             means: "dock" for Dak is not among them, that one the brain
//             settles by its sense
//
//  Who uses it: Live (web/scribe.js, conductor.js) and the dictation button
//  (../dictation.js, which puts the words right in the text box). When and how
//  it is fetched: feed.js. No list (signed out, an older brain, somebody
//  else's login): the pack's own key words, and nothing is put right.
// ═══════════════════════════════════════════════════════════

import { BrainFeed } from './feed.js'

/** What ElevenLabs takes in one connection; one more and it refuses the whole connection. */
export const TERMS_MAX = 100
export const TERMS_CHARS = 1000
const TERM_CHARS = 50
/** The sentence before: a long one does harm (measured). */
const CONTEXT_CHARS = 200
const PAIRS_MAX = 1000

/** One spelling to look a form up by: "Cloud-Code" → "cloud code". */
const formKey = (text) => text.normalize('NFC').toLowerCase().split(/[\s-]+/).filter(Boolean).join(' ')
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export class WordsFeed extends BrainFeed {
  constructor(options) {
    super({ ...options, path: '/api/live/words' })
    this.focus = []
    this.context = ''
    this.setPairs([])
  }

  take(body) {
    this.focus = []
    let size = 0
    for (const w of Array.isArray(body.focus) ? body.focus : []) {
      const word = typeof w === 'string' ? w.trim() : ''
      if (!word || word.length > TERM_CHARS) continue
      size += word.length
      if (size > TERMS_CHARS || this.focus.length >= TERMS_MAX) break
      this.focus.push(word)
    }
    this.context = typeof body.context === 'string' && body.context.length <= CONTEXT_CHARS ? body.context : ''
    this.setPairs(Array.isArray(body.pairs) ? body.pairs : [])
  }

  setPairs(pairs) {
    this.right = new Map()
    for (const p of pairs.slice(0, PAIRS_MAX)) {
      if (!Array.isArray(p) || typeof p[0] !== 'string' || typeof p[1] !== 'string' || p[1].trim() === '') continue
      const wrong = formKey(p[0])
      if (/[\p{L}\p{N}]/u.test(wrong) && wrong !== formKey(p[1]) && !this.right.has(wrong)) this.right.set(wrong, p[1].trim())
    }
    const forms = [...this.right.keys()].sort((a, b) => b.length - a.length).map(f => literal(f).replaceAll(' ', '[\\s-]+'))
    /** Any wrong form as whole words, the longest first; null = none known. */
    this.wrong = forms.length ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${forms.join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'giu') : null
  }

  clear() {
    super.clear()
    this.focus = []
    this.context = ''
    this.setPairs([])
  }

  /** The key words for a connection; `own`: what there is without a list. */
  terms(own) {
    return this.focus.length ? this.focus : own
  }

  /** A line with the right words in place of the known wrong forms: "open Brinki" → "open Bhringi". */
  correct(text) {
    const line = String(text ?? '')
    if (this.wrong == null) return line
    let found = false
    const out = line.normalize('NFC').replace(this.wrong, (form) => {
      found = true
      return this.right.get(formKey(form)) ?? form
    })
    return found ? out : line
  }
}
