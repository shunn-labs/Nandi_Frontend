// ═══════════════════════════════════════════════════════════
//  munshi.js  –  a card asked aloud on this page, and answered by voice (Live off)
//
//  Munshi is the brain's card manager (Brain: manager/munshi/, docs/munshi.md).
//  A card shows on every screen at once; then the brain picks ONE device and
//  sends it a `prompt_ask` {id, n, say, lang, listen_s}: what to say about the
//  card, in words made for it, and how long to listen after. With Live on,
//  Live does that (ChatView → live.needsYou). With Live off this module does:
//
//    waiting     somebody is talking, or he dictates: his turn first
//    speaking    the line is being said; the mic is already open (lib/oneLine.js),
//                so an answer that comes over its last word is not lost
//    listening   his next sentence is the answer
//    thinking    the brain reads it (an ordinary spoken chat line that names its card)
//
//  Then one of:
//    answered    the brain's short closing line is said, and that was it
//    asked again the brain's line is said ("which one?"), and it listens again
//    room talk   nothing is said, and it goes on listening until the time is up
//    a command   his words were no answer: they run as a new message (taken())
//  Nobody answers in time: the mic closes, and the card waits for a tap or its
//  mic button (listenNow).
//
//  A tap on the card, typing, Esc or dictation ends it (stop): he answers another
//  way. Plain logic with no browser in it: ChatView gives it the real speech
//  player, ears and chat socket; the tests are munshi.test.js (`npm test`).
// ═══════════════════════════════════════════════════════════

/** Listening after a question that does not say how long, and after the card's own mic button. */
export const LISTEN_S = 20
const LISTEN_MAX_S = 120
/**
 * The brain keeps the floor for this card listen_s and 8 s more: a line that could not be said by then
 * is dropped, or two devices might ask at once.
 */
const WAIT_SPARE_S = 8
const POLL_MS = 300
/** The brain answers a card's line in 1 to 3 s; after this long something is wrong, and the card just waits. */
export const THINK_MS = 12000
/** The card closed while his line was being read: her closing words may still come. */
const CLOSING_MS = 4000

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))

function seconds(v, fallback = LISTEN_S) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.min(LISTEN_MAX_S, n) : fallback
}

/**
 * deps (all functions; nothing here throws into its caller):
 *   speak(text, { onEnd(outcome, { quietMs }) })  say it; onEnd once: 'ended' (said to the end; quietMs = how
 *                          long ago its last word was over) | 'stopped' (cut off) | 'blocked' | 'failed' | 'empty'.
 *                          Returns { stop() }.
 *   ears                   lib/oneLine.js: { open(), listen(seconds, {quietMs, onHearing, onWords, onOther,
 *                          onEnded}) → { stop() }, close() }
 *   send(words, { card, heard })   his words to the brain; returns the request's id, '' when it could not go
 *   isBusy()               Nandi is talking here, or he is dictating
 *   blocked()              why this page may not ask now ('' = it may)
 *   onState({ id, phase, hearing, note, say })   for the card: phase '' = nothing going on; note: 'other' (a
 *                          voice that is not his) | 'failed' | 'no_mic' | 'offline' | ''; say: her question
 *   timers, now            tests pass fakes
 */
export function createMunshi({
  speak, ears, send, isBusy = () => false, blocked = () => '', onState = () => {},
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
  now = () => Date.now(),
}) {
  let cur = null
  let shown = ''
  const gone = new Set()                         // cards that closed: a question can cross the closing on its way

  const safe = (fn, fallback) => {
    try { return fn() } catch (err) {
      console.warn('[munshi] a step failed:', err)
      return fallback
    }
  }

  function report(t, note = '') {
    // A card that has its answer shows how it closed, not what Munshi does.
    const state = t && !t.closed && !t.final
      ? { id: t.id, phase: t.phase, hearing: t.phase === 'listening' && t.hearing, note: note || t.note,
          say: t.phase && t.phase !== 'waiting' ? t.say : '' }
      : { id: t ? t.id : '', phase: '', hearing: false, note, say: '' }
    const key = `${state.id}|${state.phase}|${state.hearing}|${state.note}|${state.say}`
    if (key === shown) return
    shown = key
    safe(() => onState(state))
  }

  const live = (t) => cur === t && !t.over

  function after(t, ms, fn) {
    if (t.timer != null) timers.clearTimeout(t.timer)
    t.timer = timers.setTimeout(() => {
      t.timer = null
      if (live(t)) fn()
    }, ms)
  }

  function calm(t) {
    if (t.timer != null) timers.clearTimeout(t.timer)
    t.timer = null
  }

  function closeWindow(t) {
    const w = t.window
    t.window = null
    t.hearing = false
    if (w) safe(() => w.stop())
  }

  /** Over with this card: nothing more is said or heard for it. */
  function finish(t, note = '') {
    if (t.over) return
    t.over = true
    calm(t)
    closeWindow(t)
    const speech = t.speech
    t.speech = null
    if (cur === t) cur = null
    if (speech) safe(() => speech.stop())
    safe(() => ears.close())
    t.phase = ''
    report({ ...t, closed: false, final: false, note: '' }, note)
  }

  function make(f) {
    return {
      id: asText(f.id).trim(), n: Number(f.n) || 0, say: asText(f.say).trim(), seconds: seconds(f.listen_s),
      phase: 'waiting', note: '', hearing: false, final: false, closed: false, over: false,
      requestId: '', sent: '', held: null, since: now(), timer: null, speech: null, window: null,
    }
  }

  // ── saying it ─────────────────────────────────────────────────────

  function sayIt(t) {
    if (!t.say) { hear(t, 0); return }
    if (!t.final) safe(() => ears.open())        // so the mic is ready the moment she is done
    t.phase = 'speaking'
    report(t)
    let handle = null
    try {
      handle = speak(t.say, { onEnd: (outcome, info) => said(t, outcome, info) })
    } catch (err) {
      console.warn('[munshi] the line could not be said:', err)
      said(t, 'failed')
      return
    }
    if (live(t) && t.phase === 'speaking') t.speech = handle || null
  }

  function said(t, outcome, info) {
    if (!live(t) || t.phase !== 'speaking') return
    t.speech = null
    if (t.final) { finish(t); return }
    if (outcome === 'blocked' || outcome === 'failed') { finish(t, outcome === 'failed' ? 'failed' : ''); return }
    // 'stopped' with nothing else ending it: he cut her off (Space, the core) to answer.
    hear(t, outcome === 'ended' ? Number(info && info.quietMs) || 0 : 0)
  }

  /** Waits for a free moment (nobody talks), then goes on. */
  function whenFree(t, next) {
    if (!safe(isBusy, false)) { next(); return }
    t.phase = 'waiting'
    t.next = next
    report(t)
    look(t)
  }

  function look(t) {
    after(t, POLL_MS, () => {
      if (!safe(isBusy, false)) { const next = t.next; t.next = null; next(); return }
      if (now() - t.since >= (t.seconds + WAIT_SPARE_S) * 1000) finish(t)      // the brain has moved on
      else look(t)
    })
  }

  // ── hearing him ───────────────────────────────────────────────────

  function hear(t, quietMs) {
    if (safe(isBusy, false)) {                   // another line of hers cut in: after it
      t.since = now()
      whenFree(t, () => hear(t, 0))
      return
    }
    t.phase = 'listening'
    t.hearing = false
    report(t)
    let handle = null
    try {
      handle = ears.listen(t.seconds, {
        quietMs,
        onHearing: (on) => { if (live(t)) { t.hearing = !!on; report(t) } },
        onWords: (words, heard) => { if (live(t)) wordsOf(t, words, heard) },
        onOther: () => { if (live(t)) { t.note = 'other'; report(t) } },
        onEnded: (why) => ended(t, why),
      })
    } catch (err) {
      console.warn('[munshi] could not listen:', err)
      finish(t, 'failed')
      return
    }
    if (live(t)) t.window = handle || null
    else if (handle) safe(() => handle.stop())
  }

  function ended(t, why) {
    if (!live(t)) return
    t.window = null
    t.hearing = false
    if (t.requestId) return                      // his line is still being read: the reply decides
    finish(t, why === 'time' ? '' : why === 'no_mic' ? 'no_mic' : 'failed')
  }

  function wordsOf(t, words, heard) {
    const text = asText(words).trim()
    if (!text) return
    if (t.requestId) {                           // more of it while the first part is being read
      t.held = { text: t.held ? `${t.held.text} ${text}` : text, heard }
      return
    }
    const id = safe(() => send(text, { card: t.id, heard }), '')
    if (!id) { finish(t, 'offline'); return }
    t.requestId = id
    t.sent = text
    t.note = ''
    t.phase = 'thinking'
    report(t)
    after(t, THINK_MS, () => finish(t))
  }

  // ── what the brain made of it ─────────────────────────────────────

  function drop() {
    if (cur) finish(cur)
  }

  return {
    /** A `prompt_ask` for this page. False = it can't ask now, and nothing happens. */
    ask(f) {
      const t = make(f && typeof f === 'object' ? f : {})
      if (!t.id || gone.has(t.id) || safe(blocked, '')) return false
      if (cur && cur.id === t.id && !cur.final && t.n && t.n <= cur.n) return true     // the same question again
      if (cur && cur.final) cur = null           // her closing line for the last card is said to its end
      drop()
      cur = t
      whenFree(t, () => sayIt(t))
      return true
    },

    /** The mic button on a card: listen for his answer now (again: stop). False = this page can't. */
    listenNow(id, listenS = LISTEN_S) {
      const same = cur && cur.id === id && !cur.final
      if (same && (cur.phase === 'listening' || cur.phase === 'thinking')) { drop(); return true }
      drop()
      const t = make({ id, listen_s: listenS })
      if (!t.id) return false
      cur = t
      hear(t, 0)
      return true
    },

    /**
     * The brain's answer to a line of his heard here. Returns null when that request is not Munshi's, else
     * { text, used }: his words, and whether the card took them (false = room talk: show nothing).
     *   say, listenS   her line, and how long to listen after it (0 = the card has its answer)
     *   quiet          used up without a word (status "duplicate"); listenS: room talk, it goes on listening
     */
    reply(requestId, { say = '', listenS = 0, quiet = false } = {}) {
      const t = cur
      if (!t || !requestId || t.requestId !== requestId) return null
      const text = t.sent
      calm(t)
      t.requestId = ''
      if (quiet) {
        const held = t.held
        t.held = null
        if (t.closed) finish(t)
        else if (held) wordsOf(t, held.text, held.heard)
        else if (t.window) { t.phase = 'listening'; report(t) } else if (Number(listenS) > 0) {
          t.seconds = seconds(listenS)
          t.since = now()
          hear(t, 0)
        } else finish(t)
        return { text, used: false }
      }
      const again = Number(listenS) > 0
      closeWindow(t)
      t.held = null
      t.say = asText(say).trim()
      t.final = !again
      t.since = now()
      if (again) t.seconds = seconds(listenS)
      else safe(() => ears.close())
      // Nothing to say, or she asks again about a card that was tapped meanwhile.
      if (again ? t.closed : !t.say) finish(t)
      else sayIt(t)
      return { text, used: true }
    },

    /** That line runs as a new message after all: his words, for the conversation (null = not Munshi's). */
    taken(requestId) {
      const t = cur
      if (!t || !requestId || t.requestId !== requestId) return null
      const text = t.sent
      t.requestId = ''
      finish(t)
      return text
    },

    /** The card closed (prompt_closed): a tap somewhere, his answer, or its time was up. */
    closed(id) {
      if (id) gone.add(id)
      if (gone.size > 50) gone.delete(gone.values().next().value)
      const t = cur
      if (!t || t.id !== id || t.final) return
      if (!t.requestId) { finish(t); return }
      t.closed = true                            // his own line closed it: her closing words are on their way
      closeWindow(t)
      t.held = null
      safe(() => ears.close())
      report(t)
      after(t, CLOSING_MS, () => finish(t))
    },

    /** He answers another way (a tap, typing, Esc, dictation, Live): no more asking or listening. */
    stop: drop,

    /** Whatever kept this page busy just ended. */
    poke() {
      const t = cur
      if (!t || t.phase !== 'waiting' || !t.next || safe(isBusy, false)) return
      calm(t)
      const next = t.next
      t.next = null
      next()
    },

    /** Is this request a line Munshi sent? */
    owns: (requestId) => !!cur && !!requestId && cur.requestId === requestId,

    /** { id, phase } of the card in hand, or null. */
    current: () => (cur ? { id: cur.id, phase: cur.phase } : null),

    dispose: drop,
  }
}
