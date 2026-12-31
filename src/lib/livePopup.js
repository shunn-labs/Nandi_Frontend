// ═══════════════════════════════════════════════════════════
//  livePopup.js  –  when the desktop app's Live card comes and goes
//
//  The desktop app (contract 3) keeps a window above every app that this page
//  draws Live's card into (components/desktop/LivePopup.jsx), like the phone's
//  Live pop-up: the state, the mic level, what you said and what Nandi said,
//  Sleep and Open Nandi. This file is its plain logic, with no browser in it
//  (tests: livePopup.test.js).
//
//    comes up    Live wakes ("hey Nandi", the talk key) while the app's own
//                window isn't in front (on screen and focused); the talk key
//                while awake brings it back up
//    goes away   after Live falls asleep: 2.5 s (the goodnight is heard), then
//                once Nandi has stopped speaking and the mouse has been off the
//                card for 10 s (a minute at most), it slides away
//    at once     Live switched off; Open Nandi; the app's window comes in front;
//                something the card can't show (an Allow or a question, a plan,
//                a picture, a file), which opens the app instead. X, Sleep,
//                Close and Esc slide it away now and put Live to sleep.
//    starting    the talk key while Live is off or still starting: the card is there
//                at once ("Starting…"), says why after 10 s, and when Live can't
//                start it stays 12 s with the reason
//    closed      by the window manager: hidden until Live next wakes
// ═══════════════════════════════════════════════════════════

import { LONG_NOTE, longListening } from './liveWords.js'
import { roman } from './roman.js'

/** After Live falls asleep the card stays this long: the goodnight is heard. */
export const CLOSE_DELAY_MS = 2500
/** The mouse on the card keeps it this long after it leaves. */
export const HOVER_HOLD_MS = 10000
/** …but speaking or the mouse never keep it more than this after the delay. */
export const MAX_HOLD_MS = 60000
/** The talk key while Live starts: after this long the card says what it waits for… */
export const SLOW_START_MS = 10000
/** …it gives up after this… */
export const START_LIMIT_MS = 30000
/** …and a Live that could not start leaves its reason up this long. */
export const FAILED_HOLD_MS = 12000
/** The slide in and the slide away (LivePopup.css). */
export const ENTER_MS = 320
export const LEAVE_MS = 250

/** The card before anything happened. */
export function initialPopup() {
  return {
    open: false,       // the card is up (or sliding away)
    leaving: false,    // it is sliding away
    awake: false,      // Live is awake, as last told
    sleptAt: 0,        // when Live fell asleep while the card was up (0: awake, or nothing to wait for)
    startedAt: 0,      // the talk key is waiting for Live to start, since then (0: it isn't)
    failedAt: 0,       // Live went off again while the key waited: it could not start
  }
}

/** Live is awake for the card: on, its mic open here or followed, and not asleep. */
export function liveAwake(s) {
  return !!s && !!s.on && s.conn === 'open' && !!s.listening && !s.asleep
}

/**
 * One step: (card, event) → [card, action]. The action is what the window must do:
 *   'show'   put the card up, or keep it up and in front (it measures itself, then popup.show)
 *   'leave'  slide it away; { type: 'left' } follows when the slide is over
 *   'hide'   off the screen now (popup.hide)
 *   null     nothing
 * Events:
 *   { type: 'live', on, awake, front, now, failed }   Live's state changed (front: the app's window is in
 *                                             front; failed: it is off with a reason)
 *   { type: 'summon', front, now, starting }  the talk key: Live is awake, or is being woken; starting:
 *                                             it was off, or is still starting
 *   { type: 'tick', now, speaking, hovering, hoverAt }   every moment the card is up
 *   { type: 'left' }                          the slide away is over
 *   { type: 'dismiss' }                       X, Sleep, Close, Esc
 *   { type: 'away' }                          off at once: the app's window came in front, Open Nandi,
 *                                             something for the app
 *   { type: 'closed' }                        the window manager closed it (the shell only hides it)
 */
export function popupStep(p, ev) {
  switch (ev && ev.type) {
    case 'live': {
      if (!ev.on && ev.failed && p.startedAt && p.open) {        // the key waited for it and it could not start: the card says why
        return [p.failedAt ? p : { ...p, awake: false, failedAt: ev.now }, null]
      }
      if (!ev.on) {                                              // Live off: nothing to show
        const next = { ...p, open: false, leaving: false, awake: false, sleptAt: 0, startedAt: 0, failedAt: 0 }
        return [next, p.open ? 'hide' : null]
      }
      if (ev.awake && !p.awake) {                                // woke
        const next = { ...p, awake: true, sleptAt: 0, startedAt: 0, failedAt: 0 }
        if (p.open && !p.leaving) return [next, null]            // up already: it stays
        if (!p.open && ev.front) return [next, null]             // the app is in front: its own Live panel shows it
        return [{ ...next, open: true, leaving: false }, 'show']
      }
      if (!ev.awake && p.awake) return [{ ...p, awake: false, sleptAt: p.open ? ev.now : 0 }, null]
      return [p, null]
    }
    case 'summon': {
      if (ev.front) return [p, null]
      if (ev.starting) return [{ ...p, open: true, leaving: false, sleptAt: 0, startedAt: ev.now, failedAt: 0 }, 'show']
      // Not awake yet (the key is waking it): if it doesn't wake, the card goes as after a sleep.
      return [{ ...p, open: true, leaving: false, sleptAt: p.awake ? 0 : ev.now, startedAt: 0, failedAt: 0 }, 'show']
    }
    case 'tick': {
      if (p.open && !p.leaving && p.startedAt) {
        const over = p.failedAt ? ev.now - p.failedAt >= FAILED_HOLD_MS && !ev.hovering : ev.now - p.startedAt >= START_LIMIT_MS + FAILED_HOLD_MS
        return over ? [{ ...p, leaving: true, startedAt: 0, failedAt: 0 }, 'leave'] : [p, null]
      }
      if (!p.open || p.leaving || p.awake || !p.sleptAt) return [p, null]
      const since = ev.now - p.sleptAt
      if (since < CLOSE_DELAY_MS) return [p, null]
      const hoverAt = Number(ev.hoverAt) || 0
      const held = !!ev.speaking || !!ev.hovering || (hoverAt > 0 && ev.now - hoverAt < HOVER_HOLD_MS)
      if (held && since < CLOSE_DELAY_MS + MAX_HOLD_MS) return [p, null]
      return [{ ...p, leaving: true }, 'leave']
    }
    case 'left':
      return p.open && p.leaving ? [{ ...p, open: false, leaving: false, sleptAt: 0 }, 'hide'] : [p, null]
    case 'dismiss':
      return p.open && !p.leaving ? [{ ...p, leaving: true, startedAt: 0, failedAt: 0 }, 'leave'] : [p, null]
    case 'away':
      return p.open ? [{ ...p, open: false, leaving: false, sleptAt: 0, startedAt: 0, failedAt: 0 }, 'hide'] : [p, null]
    case 'closed':
      return p.open ? [{ ...p, open: false, leaving: false, sleptAt: 0, startedAt: 0, failedAt: 0 }, null] : [p, null]
    default:
      return [p, null]
  }
}

/**
 * What the card says while the talk key waits for Live, or null (it isn't waiting): → { badge, light, status, hint }.
 *   s        Live's state
 *   waited   how long the key has been waiting, ms
 *   failed   Live went off again: it could not start
 *   online   the browser has a network
 */
export function startingCard(s, { waited = 0, failed = false, online = true } = {}) {
  const why = s && typeof s.error === 'string' ? s.error.trim() : ''
  if (failed) return { badge: 'off', light: 'asleep', status: 'Live could not start', hint: why || 'Press Ctrl+Alt+N to try again.' }
  const base = { badge: 'starting', light: 'connecting', status: 'Starting…', hint: 'One moment, then speak.' }
  if (waited < SLOW_START_MS) return base
  const reason = !online ? 'No internet connection.'
    : s && s.on && s.conn === 'open' ? 'Waiting for the microphone.'
      : 'Waiting for the voice server.'
  return { ...base, status: waited < START_LIMIT_MS ? 'Still starting…' : 'Live did not start', hint: reason }
}

/** The badge: off, starting, asleep, "PC agent" (that mode is on: spec L-024), "long listening" (spec L-038), or Live's mode (talking, busy; idle shows as "awake"). */
export function badgeOf(s) {
  if (!s || !s.on) return 'off'
  if (s.conn !== 'open' || !s.listening) return 'starting'
  if (s.asleep) return 'asleep'
  if (longListening(s)) return 'long listening'
  if (s.pcMode) return 'PC agent'
  return s.mode && s.mode !== 'idle' ? String(s.mode) : 'awake'
}

/**
 * The light by the badge, the globe's own colours (lib/globe.js): 'awake' green, 'asleep' red,
 * 'connecting' amber, 'off' none.
 */
export function lightOf(s) {
  if (!s || !s.on) return 'off'
  if (s.conn !== 'open' || !s.listening) return 'connecting'
  return s.asleep ? 'asleep' : 'awake'
}

/** One line on what Live is doing now (the phone's Live card has the same lines). */
export function popupStatus(s) {
  if (!s || !s.on) return 'Not listening'
  if (s.conn !== 'open' || !s.listening) return 'Starting…'
  if (s.speaking) return 'Nandi is speaking'
  if (s.asleep) return 'Asleep · say “hey Nandi” to wake it (nothing is sent)'
  if (s.link === 'refused') return 'Listening · sign in again for commands'
  if (s.link === 'down') return "Listening · can't reach the brain, trying again"
  if (longListening(s)) return LONG_NOTE
  const tasks = Array.isArray(s.tasks) ? s.tasks : []
  if (tasks.some(t => t && t.status === 'needs_you')) return 'Waiting for your OK on the screen'
  const running = tasks.find(t => t && t.status === 'running')
  if (running) return `Working: ${running.text}`
  return s.pcMode ? 'Listening · every sentence is a command for this PC' : 'Listening · say “Nandi …”'
}

/** The pop-up's two lines hold about this many characters. */
const POPUP_WORDS_MAX = 120

/**
 * What the card says under the level bar: the words being heard (in quotes), else the last line
 * meant for Nandi ("You: …"), else a hint; then Nandi's last words and any error.
 * → { heard: { kind: 'partial' | 'you' | 'hint', text }, said, error }
 */
export function popupLines(s) {
  const text = (v) => (typeof v === 'string' ? v.trim() : '')
  const all = roman(text(s && s.partial))
  const partial = all.length > POPUP_WORDS_MAX ? `…${all.slice(-POPUP_WORDS_MAX)}` : all      // two lines: the newest of it
  const heard = roman(text(s && s.lastHeard))
  return {
    heard: partial ? { kind: 'partial', text: `“${partial}”` }
      : heard ? { kind: 'you', text: `You: ${heard}` }
        : { kind: 'hint', text: s && s.asleep ? 'Asleep' : s && s.pcMode ? 'Say what to do on the PC' : 'Say “Nandi …”' },
    said: text(s && s.said) ? `Nandi: ${roman(text(s.said))}` : '',
    error: text(s && s.error),
  }
}

/** The mic level bar, 0…1, from the level in dBFS: -70 dB and below is empty, -10 dB and above is full. */
export function levelOf(db) {
  const n = Number(db)
  if (db == null || !Number.isFinite(n)) return 0
  return Math.min(1, Math.max(0, (n + 70) / 60))
}

/**
 * A stage item (hooks/useStageItems.js) the card can't show, so the app opens on it: an Allow or
 * a question still waiting for an answer, a plan (a job's or a memory's) to approve, a picture, a file or a live view, a
 * notification that carries files, an answer's text (a list, a table: more than Nandi says), a key. Not a question
 * that only waits here too because he has not answered it on the screen he asked from (`quiet`).
 */
export function needsApp(item) {
  if (!item || item.quiet) return false
  if (item.type === 'vision' || item.type === 'key') return true
  if (item.type === 'answer') return true          // a list or a table the brain wrote: too long for the card
  if (item.type === 'prompt' || item.type === 'plan' || item.type === 'memoryPlan' || item.type === 'jobPlan') return !!item.alert
  if (item.type === 'notification') return Array.isArray(item.data?.fileIds) && item.data.fileIds.length > 0
  return false
}
