// ═══════════════════════════════════════════════════════════
//  talk.js  –  Nandi talking first, on this device (talk mode)
//
//  With talk mode on (the brain answered `registered` with "talk" in its
//  features), the brain picks the ONE device that should say something it
//  wants the owner to hear, and sends that device a talk_say on
//  /ws/client-control. If he does not answer there it tries the next device,
//  and in the end WhatsApp (Brain: manager/talk.py). This module is this
//  device's side of one talk, as plain logic with no browser in it: ChatView
//  gives it the real speech player, the voice session's listening window and
//  the socket. Its tests are talk.test.js (`npm test`).
//
//  One talk at a time; a newer talk_say replaces the one before. What this
//  device reports back ({type:'talk_state', talk_id, attempt, state, reason}):
//    can't at all: Speak off, Do Not Disturb, a call, no mic   → failed (speak_off|dnd|in_call|no_mic)
//    busy in a voice turn, or speaking already                 → waiting, and starts once free
//    the line starts to sound                                  → speaking
//    the speech server failed, or the browser wants a tap      → failed (tts_failed|blocked)
//    the line was said to the end                              → spoken
//    the mic is open for listen_s seconds                      → listening (failed no_session: no voice session)
//    he starts to speak                                        → heard: an ordinary voice turn goes on from here
//    nothing said in time                                      → ended
//  talk_cancel stops it, and nothing more is said about it; talk_closed drops
//  it the same way. Neither touches a conversation that already started.
//  Cut off here by the owner (Esc, Space, a tap on the core, typing) counts as
//  "Got it": he heard it and wants quiet, so a talk_ack goes instead of a state.
// ═══════════════════════════════════════════════════════════

const DEFAULT_LISTEN_S = 8
const MIN_LISTEN_S = 2
const MAX_LISTEN_S = 30
// A listening window that never says it ended is closed this long after listen_s.
const WINDOW_SPARE_S = 3
// How often a waiting talk looks again whether this device is free, and how
// long it waits at most: the brain gives a device that said `waiting` 60 s to
// start, then tries the next one, so a line kept longer would only be said twice.
const POLL_MS = 500
const MAX_WAIT_MS = 60000

/** Reasons a device can't take a talk at all (blockedReason), as the brain knows them. */
export const BLOCKED_REASONS = ['speak_off', 'dnd', 'in_call', 'no_mic']

const asText = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v))

function listenSeconds(v) {
  const n = Number(v)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LISTEN_S
  return Math.min(MAX_LISTEN_S, Math.max(MIN_LISTEN_S, n))
}

function attemptOf(v) {
  const n = Number(v)
  return v != null && v !== '' && Number.isFinite(n) ? n : null
}

/**
 * The line a notification card shows once its talk is over (talk_closed):
 * "Answered on Phone", "Sent to WhatsApp", "Saved for later", or '' for nothing.
 */
export function talkOutcomeText({ outcome, by, via } = {}) {
  if (outcome === 'acked') return asText(by).trim() ? `Answered on ${asText(by).trim()}` : 'Answered'
  if (outcome === 'fallback') {
    if (via === 'whatsapp') return 'Sent to WhatsApp'
    if (via === 'digest') return 'Saved for later'
  }
  return ''
}

// ── the Devices tab (Console): the owner's order of places ─────────────

/**
 * Every place the brain knows (GET /api/talk/settings), in the owner's saved order: saved
 * ones first, then the rest as the brain listed them. A saved place the brain has not
 * seen lately stays in the list, as offline.
 */
export function orderedPlaces(settings) {
  if (!settings) return []
  const places = Array.isArray(settings.places) ? settings.places : []
  const byPlace = new Map(places.map(p => [p.place, p]))
  const seen = new Set()
  const out = []
  for (const place of Array.isArray(settings.order) ? settings.order : []) {
    if (seen.has(place)) continue
    seen.add(place)
    out.push(byPlace.get(place) || { place, label: place, status: 'offline', online: false, eligible: false, why: '', kind: '', busy: false })
  }
  for (const p of places) if (!seen.has(p.place)) { seen.add(p.place); out.push(p) }
  return out
}

/** `order` with the place at `index` moved one step up (-1) or down (+1). */
export function movePlace(order, index, step) {
  const next = [...order]
  const to = index + step
  if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next
  ;[next[index], next[to]] = [next[to], next[index]]
  return next
}

/**
 * deps (all functions; the client never throws into its caller):
 *   speak(text, { onStart, onEnd })      play the line; onStart() when sound really starts, onEnd(outcome)
 *                                        once: 'ended' (said to the end) | 'stopped' (cut off) | 'blocked'
 *                                        (the browser wants a tap) | 'failed' | 'empty'. Returns { stop() }.
 *   listen(seconds, { onListening, onHeard, onEnded })
 *                                        open the mic for that long without the wake word. Returns
 *                                        { stop() }, or null when there is no voice session to open.
 *   isBusy()                             in a voice turn, speaking, or taking dictation
 *   blockedReason()                      '' or one of BLOCKED_REASONS
 *   send(frame)                          to the brain (talk_state, talk_ack)
 *   timers                               { setTimeout, clearTimeout } (tests pass fakes)
 *   now()                                ms
 *
 * Returns { say(frame), cancel(frame), closed(frame), ackedHere(talkId), poke(), current(), dispose() }.
 */
export function createTalkClient({
  speak, listen, isBusy = () => false, blockedReason = () => '', send,
  timers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) },
  now = () => Date.now(), pollMs = POLL_MS, maxWaitMs = MAX_WAIT_MS,
}) {
  let cur = null

  const safe = (fn, fallback) => {
    try { return fn() } catch (err) {
      console.warn('[talk] a step failed:', err)
      return fallback
    }
  }

  function report(t, state, reason = '') {
    const frame = { type: 'talk_state', talk_id: t.id, attempt: t.attempt, state }
    if (reason) frame.reason = reason
    safe(() => send(frame))
  }

  function stopTimer(t) {
    if (t.timer != null) safe(() => timers.clearTimeout(t.timer))
    t.timer = null
  }

  // Over: nothing more is reported or played for this talk.
  function forget(t) {
    t.done = true
    stopTimer(t)
    t.speech = null
    t.window = null
    if (cur === t) cur = null
  }

  /** Stops what it is doing (speech, an open window, a wait) and says nothing more. */
  function drop(t) {
    if (!t || t.done) return
    const { speech, window: win } = t
    forget(t)
    if (speech) safe(() => speech.stop())
    if (win) safe(() => win.stop())
  }

  /** The last word on it: one state frame, then it is forgotten. */
  function finish(t, state, reason = '') {
    if (t.done) return
    report(t, state, reason)
    forget(t)
  }

  const live = (t) => !t.done && cur === t

  function start(t) {
    t.phase = 'speaking'
    let handle = null
    try {
      handle = speak(t.text, {
        onStart: () => {
          if (!live(t) || t.started) return
          t.started = true
          report(t, 'speaking')
        },
        onEnd: (outcome) => spoken(t, outcome),
      })
    } catch (err) {
      console.warn('[talk] the line could not be played:', err)
      spoken(t, 'failed')
      return
    }
    if (live(t) && t.phase === 'speaking') t.speech = handle || null
  }

  function spoken(t, outcome) {
    if (!live(t) || t.phase !== 'speaking') return     // cancelled, replaced or reported already
    t.speech = null
    if (outcome === 'ended') {
      if (!t.started) { t.started = true; report(t, 'speaking') }
      report(t, 'spoken')
      openWindow(t)
    } else if (outcome === 'stopped') {
      // He cut her off on this device: he heard it, and wants quiet.
      safe(() => send({ type: 'talk_ack', talk_id: t.id }))
      forget(t)
    } else {
      finish(t, 'failed', outcome === 'blocked' ? 'blocked' : 'tts_failed')
    }
  }

  function openWindow(t) {
    t.phase = 'listening'
    let handle = null
    try {
      handle = listen(t.listenS, {
        onListening: () => {
          if (!live(t) || t.listening) return
          t.listening = true
          report(t, 'listening')
        },
        // From here it is an ordinary voice turn: the window is not closed.
        onHeard: () => { if (live(t)) finish(t, 'heard') },
        onEnded: () => { if (live(t)) finish(t, 'ended') },
      })
    } catch (err) {
      console.warn('[talk] could not open the mic:', err)
      handle = null
    }
    if (!live(t)) return
    if (!handle) {
      finish(t, 'failed', 'no_session')
      return
    }
    t.window = handle
    t.timer = timers.setTimeout(() => {
      t.timer = null
      if (!live(t)) return
      const win = t.window
      t.window = null
      if (win) safe(() => win.stop())
      finish(t, 'ended')
    }, (t.listenS + WINDOW_SPARE_S) * 1000)
  }

  function waitAgain(t) {
    t.timer = timers.setTimeout(() => {
      t.timer = null
      check(t)
    }, pollMs)
  }

  function check(t) {
    if (!live(t) || t.phase !== 'waiting') return
    const why = safe(blockedReason, '')
    if (why) { finish(t, 'failed', why); return }
    if (safe(isBusy, false)) {
      if (now() - t.waitingSince >= maxWaitMs) drop(t)      // the brain has moved on by now
      else waitAgain(t)
      return
    }
    start(t)
  }

  function say(frame) {
    const f = frame && typeof frame === 'object' ? frame : {}
    const id = asText(f.talk_id).trim()
    if (!id) return false
    if (cur) drop(cur)                                        // a newer talk replaces it
    const t = {
      id, attempt: attemptOf(f.attempt), text: asText(f.text).trim(), listenS: listenSeconds(f.listen_s),
      phase: 'new', started: false, listening: false, done: false, timer: null, speech: null, window: null,
      waitingSince: 0,
    }
    cur = t
    const why = safe(blockedReason, '')
    if (why) { finish(t, 'failed', why); return true }
    if (!t.text) { finish(t, 'failed', 'tts_failed'); return true }
    if (safe(isBusy, false)) {
      t.phase = 'waiting'
      t.waitingSince = now()
      report(t, 'waiting')
      waitAgain(t)
      return true
    }
    start(t)
    return true
  }

  const sameTalk = (f) => {
    const t = cur
    if (!t || !f || asText(f.talk_id).trim() !== t.id) return null
    const attempt = attemptOf(f.attempt)
    if (attempt != null && t.attempt != null && attempt !== t.attempt) return null   // an older attempt's
    return t
  }

  return {
    say,
    /** talk_cancel: stop playing or listening, drop it if it still waits; report nothing more. */
    cancel(frame) {
      const t = sameTalk(frame)
      if (!t) return false
      drop(t)
      return true
    },
    /** talk_closed: over everywhere (answered, sent on, or dropped). */
    closed(frame) {
      const t = cur
      if (!t || !frame || asText(frame.talk_id).trim() !== t.id) return false
      drop(t)
      return true
    },
    /** "Got it" was pressed here: stop at once (talk_closed follows from the brain). */
    ackedHere(talkId) {
      const t = cur
      if (!t || asText(talkId).trim() !== t.id) return false
      drop(t)
      return true
    },
    /** Something that kept this device busy ended: a waiting talk looks again now. */
    poke() {
      const t = cur
      if (!t || t.phase !== 'waiting') return
      stopTimer(t)
      check(t)
    },
    /** The talk in hand: { id, attempt, phase } or null. */
    current() {
      return cur ? { id: cur.id, attempt: cur.attempt, phase: cur.phase } : null
    },
    dispose() {
      if (cur) drop(cur)
    },
  }
}
