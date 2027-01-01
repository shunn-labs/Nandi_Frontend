// ═══════════════════════════════════════════════════════════
//  presence.js  –  telling the brain whether the owner is at this screen
//
//  The brain wants to know which device the owner is at, so a card goes to
//  the right screen and an alert is spoken by ONE device (Brain:
//  manager/presence.py). So this client says what it is when it registers on
//  /ws/client-control, and then keeps one small frame current on that socket:
//
//    {type:'presence', visible, focused, app_front, last_input_s,
//     voice:'off|asleep|listening|speaking', can_speak, can_listen, mic, in_call}
//
//  clientControl.js owns the socket and calls in here; this module decides
//  what the frame says and when it goes:
//    * the whole frame right after `registered`, and again with every 25 s ping;
//    * at once, from the event handler, when the page hides or may no longer
//      speak — a phone browser stops a page's timers the moment it hides;
//    * 2 s after any other change (focus, the voice state…), so a burst is one frame;
//    * on a real input, at most every 5 s while he uses the page: "hey Nandi" is answered by the device
//      he touched in the last 10 s (Brain: manager/wake.py, spec L-040).
//  In all other frames `last_input_s` only rides along.
//
//  The only sign that the owner is here is real input: a key, the pointer, a
//  touch, the wheel. The idle clock ChatView keeps for ambient mode is not
//  that — it is also reset when Nandi herself does something.
//
//  Talk mode (the brain answered `registered` with "talk"): the frame also
//  carries this device's own switches and whether it may be disturbed, and
//  can_speak then means only "this device can play sound now" (a busy device
//  is still a candidate: the brain sees `voice` and the talk waits):
//
//    speak_on    the Speak switch: always off on this page (below)
//    listen_on   the Listen switch (always off now: this page has no listening
//                window of its own; Live is a client of its own)
//    dnd         Do Not Disturb or a call (the desktop app); a browser says false
//
//  `voice` is Nandi Live on this page (liveVoice below; ChatView sets it): off, asleep (only "hey Nandi"
//  listens), listening or speaking. Only the page that drives Live says so. The brain offers what waits in
//  the owner's Dak (spec L-016) to ONE awake Live, and its wake referee knows a conversation runs here.
//
//  `asks` (Brain: manager/munshi): this page can say a card's question now and hear the answer. Live does it
//  while it runs here; with Live off the page itself does (lib/munshi.js), when his setting allows it, the
//  microphone is allowed and the page may play sound. The brain asks on ONE device, and never on one that
//  says false here.
//
//  A call on this PC (Brain: manager/pc_calls.py, spec L-034): `mic` says that this page itself uses the
//  microphone, so the brain does not take it for a call. The brain says "call_state" when he is on one; then
//  `in_call` is true here, the page asks about no card, and Live is quiet (ChatView).
//
//  An older brain ignores all of it: unknown register fields, unknown frame type.
//  Nothing here may throw into the socket: a failure is logged once, then skipped.
// ═══════════════════════════════════════════════════════════

import { desktopPc, isDesktop, windowState, onWindowState } from './desktop.js'
import { layoutOf } from './stage/report.ts'
import { micInUse, onMicUse, watchMic } from './micUse.js'

// This page never speaks first (the owner's choice): Nandi's voices here are
// Live and the answer to a Talk-button turn. So the brain always hears
// can_speak:false (speak_on:false in talk mode) and picks another device to
// say an alert or start a talk.
const SPEAK_FIRST = false

// 'dak': this screen shows the owner's Dak (the bell and the box, lib/dak.js) and hands the brain's offers to Live
// 'munshi': it asks about a card aloud when the brain tells it to (prompt_ask), and never by itself
// 'cards': it keeps the rule book, does the brain's card_do, and reports what is open (lib/stage/)
// 'call': it wants to know when he is on a call on this PC
// 'dak_wake': Live here wakes for a message the brain wants said (spec L-044), for an urgent one even when it is off
const FEATURES = ['presence', 'speak_flag', 'talk', 'wake_claim', 'dak', 'munshi', 'cards', 'call', 'dak_wake']
// A change in one of these sends a frame.
const TRIGGERS = ['visible', 'focused', 'app_front', 'voice', 'can_speak', 'can_listen', 'asks', 'speak_on', 'listen_on', 'dnd', 'mic', 'in_call']
const DEBOUNCE_MS = 2000
const TOUCH_MS = 5000
// Input events arrive in bursts (a scroll, a sentence typed): look again at
// what changed at most this often.
const RECHECK_MS = 1000
// Nandi's own voice failed here (the speech server refused or could not be
// reached): this screen does not offer to speak first for this long.
const FAILED_MS = 60000

const MODEL_KEY = 'nandi_device_model'
const MODEL_WAIT_MS = 300

// ── what this client is (sent once, in the register frame) ──────────────

function detectPlatform() {
  const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || ''
  const touch = !isDesktop && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1
  if (/Android/i.test(ua)) return 'android'
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  // An iPad asking for desktop sites calls itself a Mac; a Mac has no touch screen.
  if (/Macintosh|Mac OS X/i.test(ua)) return touch ? 'ios' : 'mac'
  if (/Windows/i.test(ua)) return 'windows'
  // Chrome on Android with "Desktop site" on calls itself plain Linux.
  if (/Linux|X11|CrOS/i.test(ua)) return touch ? 'android' : 'linux'
  return 'other'
}

const platform = detectPlatform()
// A phone or tablet browser is suspended in the background: it can only speak while it shows.
const handheld = !isDesktop && (platform === 'android' || platform === 'ios')

const cleanModel = (v) => (typeof v === 'string' ? v.trim().slice(0, 64) : '')

let model = ''
try { model = cleanModel(localStorage.getItem(MODEL_KEY)) } catch { /* site data blocked */ }
let modelAsked = null

/**
 * Resolves when the device model is known, or after 300 ms at the latest; never
 * rejects. Only the browser's own answer is used (Chromium, https) — the
 * user-agent string no longer carries a model — and it is remembered, so only
 * the first socket of a browser ever waits.
 */
export function modelReady() {
  try {
    const hints = navigator.userAgentData
    if (model || !hints?.getHighEntropyValues) return Promise.resolve()
    if (!modelAsked) {
      modelAsked = hints.getHighEntropyValues(['model']).then((v) => {
        const found = cleanModel(v?.model)
        if (!found) return
        model = found
        try { localStorage.setItem(MODEL_KEY, found) } catch { /* this visit only */ }
      }).catch(() => {})
    }
    return Promise.race([modelAsked, new Promise(resolve => setTimeout(resolve, MODEL_WAIT_MS))])
  } catch {
    return Promise.resolve()
  }
}

/** The file name of the bundle this page runs ("index-<hash>.js"); '' on the dev server. */
function bundleName() {
  const src = document.querySelector('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') || ''
  return src.split(/[?#]/)[0].split('/').pop() || ''
}

/** The optional fields of the register frame: kind, platform, model, app_version, features, the screen (layout, w, h), and
 *  in the desktop app `pc`: which of his PCs this is, so that "open the calculator" opens it here. */
export function registerFields() {
  const w = window.innerWidth, h = window.innerHeight
  const fields = { kind: isDesktop ? 'desktop' : 'web', platform, features: [...FEATURES], layout: layoutOf(w), w, h }
  if (model) fields.model = model
  if (desktopPc) fields.pc = desktopPc
  const version = bundleName()
  if (version) fields.app_version = version
  return fields
}

// ── the presence frame ───────────────────────────────────────────────────

let sender = null                                   // frame → true when it went out (clientControl's sendDisplay)
// What the voice UI last said (setPresence); listen_on matters in talk mode only.
const app = { voice: 'off', can_listen: false, hold: false, listen_on: false, dnd: false, asks: false, live_asks: false, in_call: false }
let talkOn = false                                  // the brain switched talk mode on for this socket
let lastInputAt = 0                                 // the last real input, ms; 0 = none since the page loaded
let toldInputAt = 0                                 // when an input last sent a frame, ms
let lastCheckAt = 0
let blocked = false                                 // the browser refused to play Nandi's voice (until the next tap)
let failedUntil = 0                                 // Nandi's voice failed here: no speaking first before this time, ms
let failTimer = null
let gone = false                                    // pagehide: the page is on its way out
let sent = {}                                       // the last frame that went out
let timer = null
let complained = false

function guard(fn) {
  try {
    return fn()
  } catch (err) {
    if (!complained) {
      complained = true
      console.warn('[presence] skipped (said once):', err)
    }
    return undefined
  }
}

/** Has the owner tapped or typed in this page yet? null where the browser cannot say. */
function userActive() {
  const activation = navigator.userActivation
  return activation ? activation.hasBeenActive === true : null
}

function current() {
  const win = isDesktop ? windowState() : null
  const visible = win ? !!win.visible : !gone && !document.hidden
  const focused = win ? !!win.focused : document.hasFocus()
  const playable = !blocked && Date.now() >= failedUntil && (!handheld || visible)
  const now = {
    visible,
    focused,
    voice: app.voice,
    // Talk mode: only "can play sound now". The switches go separately, and a busy
    // device is still a candidate (the talk waits for the conversation to end).
    // Otherwise: the desktop app may always play sound; a browser only once the page
    // has been used. Not while her voice just failed here, nor while a voice
    // conversation here is awake: an alert would only wait (and might never be
    // said), so the brain looks elsewhere.
    can_speak: talkOn ? playable
      : SPEAK_FIRST && playable && !app.hold && (isDesktop || userActive() === true),
    can_listen: app.can_listen,
    // A page nobody has touched yet may not play sound; the desktop app always may.
    asks: !app.in_call && (app.live_asks || (app.asks && playable && !app.dnd && (isDesktop || userActive() !== false))),
    mic: micInUse(),
    in_call: app.in_call,
  }
  if (talkOn) {
    now.speak_on = SPEAK_FIRST
    now.listen_on = app.listen_on
    now.dnd = app.dnd || app.in_call
  }
  if (win) now.app_front = visible && focused
  return now
}

const differs = (now) => TRIGGERS.some(k => now[k] !== sent[k])

function sendNow() {
  clearTimeout(timer)
  timer = null
  const frame = { type: 'presence', ...current() }
  if (lastInputAt) frame.last_input_s = Math.max(0, Math.round((Date.now() - lastInputAt) / 1000))
  if (!sender || !sender(frame)) return
  sent = frame
}

function check() {
  lastCheckAt = Date.now()
  tellTap()
  const now = current()
  if (!differs(now)) return
  // Hidden, unable to speak any more, or no longer listening on a hidden page:
  // said now, from the event handler. A timer may never fire on a hidden phone page.
  const hid = sent.visible === true && !now.visible
  const mute = sent.can_speak === true && !now.can_speak
  const deaf = !now.visible && sent.can_listen === true && !now.can_listen
  // It can no longer ask about a card, a switch turned off, or Do Not Disturb on (the last two in
  // talk mode): at once too, so the brain does not pick this screen meanwhile.
  const off = (sent.asks === true && !now.asks)
    || (sent.speak_on === true && now.speak_on === false) || (sent.listen_on === true && now.listen_on === false)
    || (sent.dnd === false && now.dnd === true)
  // Its microphone went on: the brain must hear it before it takes that recording for a call.
  const mic = now.mic && sent.mic !== true
  if (hid || mute || deaf || off || mic) {
    sendNow()
    return
  }
  if (timer) return
  timer = setTimeout(() => guard(() => {
    timer = null
    if (differs(current())) sendNow()
  }), DEBOUNCE_MS)
}

/** clientControl.js hands over its sender; frames are dropped until the socket is registered. */
export function setPresenceSender(fn) {
  sender = typeof fn === 'function' ? fn : null
}

/** The whole frame, now: right after `registered`, and with every ping. */
export function sendPresence() {
  guard(sendNow)
}

/**
 * What the voice UI knows: { voice: 'off'|'asleep'|'listening'|'speaking', can_listen: bool,
 * hold: bool, listen_on: bool, dnd: bool, asks: bool, live_asks: bool, in_call: bool }. `hold`: a voice
 * conversation here is awake (or answering), so an alert chosen for this screen to speak would only
 * wait: can_speak is false meanwhile (not in talk mode). listen_on / dnd: see the header (talk mode
 * only). `live_asks`: Live runs on this page and can ask about a card (asleep too: it wakes for it);
 * `asks`: with Live off, his setting and the microphone let the page itself do it.
 */
export function setPresence(patch) {
  guard(() => {
    if (typeof patch?.voice === 'string') app.voice = patch.voice
    if (typeof patch?.can_listen === 'boolean') app.can_listen = patch.can_listen
    if (typeof patch?.hold === 'boolean') app.hold = patch.hold
    if (typeof patch?.listen_on === 'boolean') app.listen_on = patch.listen_on
    if (typeof patch?.dnd === 'boolean') app.dnd = patch.dnd
    if (typeof patch?.asks === 'boolean') app.asks = patch.asks
    if (typeof patch?.live_asks === 'boolean') app.live_asks = patch.live_asks
    if (typeof patch?.in_call === 'boolean') app.in_call = patch.in_call
    check()
  })
}

/**
 * Live's state (lib/live.js getState) as the frame's `voice`: only the page that drives Live reports it (a
 * page that follows another's Live, or Live off or still connecting, says 'off').
 */
export function liveVoice(st) {
  if (!st || !st.on || !st.control || !st.listening || st.conn !== 'open') return 'off'
  if (st.asleep) return 'asleep'
  return st.speaking ? 'speaking' : 'listening'
}

/**
 * What the brain switched on for this socket (clientControl, on `registered`): with
 * "talk" in it the frame changes as the header says. Called before the first frame.
 */
export function setServerFeatures(list) {
  guard(() => { talkOn = Array.isArray(list) && list.includes('talk') })
}

/** Talk mode is on for this screen (the brain said so when it registered). */
export function talkMode() {
  return talkOn
}

/** Something this frame depends on changed elsewhere. */
export function refreshPresence() {
  guard(check)
}

/**
 * The browser refused to play Nandi's voice (nobody has tapped this page yet):
 * the brain hears `can_speak:false` at once, so it stops choosing this screen
 * to speak. The next tap or key press lifts it. Never happens in the desktop app.
 */
export function speechBlocked() {
  guard(() => {
    if (isDesktop) return
    blocked = true
    check()
  })
}

/**
 * Nandi's voice failed here: the speech server refused or could not be reached
 * (the desktop app too). The brain hears `can_speak:false` at once, so the next
 * alerts are queued or said elsewhere instead of failing here as well. It lifts
 * after a minute, or sooner when a line is said to the end (speechWorked).
 */
export function speechFailed() {
  guard(() => {
    failedUntil = Date.now() + FAILED_MS
    clearTimeout(failTimer)
    // Said again when it lifts (each ping's frame would carry it as well).
    failTimer = setTimeout(() => guard(() => { failTimer = null; failedUntil = 0; check() }), FAILED_MS)
    check()
  })
}

/** A line was said to the end: the speech server works again. */
export function speechWorked() {
  guard(() => {
    if (Date.now() >= failedUntil) return
    failedUntil = 0
    clearTimeout(failTimer)
    failTimer = null
    check()
  })
}

// ── "tap once so Nandi can speak" (for the screen's own hint) ────────────

const tapListeners = new Set()
let lastTap = null

/** Sound still needs one tap on this page: it was refused, or the page has not been used yet. */
export function needsTap() {
  return guard(() => !isDesktop && (blocked || userActive() === false)) === true
}

function tellTap() {
  const value = !isDesktop && (blocked || userActive() === false)
  if (value === lastTap) return
  lastTap = value
  for (const fn of tapListeners) {
    try { fn(value) } catch { /* a listener's own problem */ }
  }
}

/** Calls fn(bool) when needsTap() changes. Returns an unsubscribe. */
export function onNeedsTap(fn) {
  tapListeners.add(fn)
  return () => tapListeners.delete(fn)
}

// ── what is watched ──────────────────────────────────────────────────────

function onInput(e) {
  guard(() => {
    if (e?.isTrusted === false) return           // a scripted event is not the owner
    const now = Date.now()
    lastInputAt = now
    // A tap or a key press is what unlocks sound in a browser.
    const unlocked = blocked && (e.type === 'pointerdown' || e.type === 'keydown')
    if (unlocked) blocked = false
    const tell = now - toldInputAt >= TOUCH_MS
    if (tell) {
      toldInputAt = now
      sendNow()
    }
    if (tell || unlocked || now - lastCheckAt >= RECHECK_MS) check()
  })
}

const onChange = () => guard(check)

if (typeof window !== 'undefined') {
  const quiet = { capture: true, passive: true }
  for (const type of ['keydown', 'pointerdown', 'touchstart', 'wheel']) window.addEventListener(type, onInput, quiet)
  // A touch only counts as "used the page" once the finger lifts.
  window.addEventListener('pointerup', onChange, quiet)
  document.addEventListener('visibilitychange', onChange)
  window.addEventListener('pagehide', () => { gone = true; onChange() })
  window.addEventListener('pageshow', () => { gone = false; onChange() })
  window.addEventListener('focus', onChange)
  window.addEventListener('blur', onChange)
  // The desktop app: its shell says when the window shows, hides or comes to the front.
  if (isDesktop) guard(() => onWindowState(onChange))
  watchMic()
  onMicUse(onChange)
}
