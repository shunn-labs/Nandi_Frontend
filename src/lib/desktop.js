// ═══════════════════════════════════════════════════════════
//  desktop.js  –  running inside the Nandi desktop app (Linux)
//
//  shunn-labs/Nandi_Desktop_Assistant is a native shell around this web app.
//  Its preload script puts `window.nandiDesktop` on the page; when it is there
//  the app runs in "desktop mode". The shell's contract number says what it
//  can do:
//
//    contract 5 (desktop app 0.7): contract 4, plus the caption: a second
//      window on top, at the bottom right, that this page draws Nandi's small
//      globe and one line of text into while the PC agent mode is on
//      (components/desktop/PcCaption.jsx); clicks go through it.
//      desktopCaption() shows and hides it.
//    contract 4 (desktop app 0.4): contract 3, plus copySecret(text): the app
//      itself copies a key, also while another window is in front, and wipes
//      the clipboard five minutes later if the key is still in it
//      (lib/clipboard.js; the key card).
//    contract 3 (desktop app 0.3): contract 2, plus the talk key and Live's
//      pop-up card. Ctrl+Alt+N (the tray's Talk to Nandi, `nandi --wake`)
//      sends { command: 'wake' }, and this page answers it itself (it says so
//      with ready({ talk: true })): Live wakes and the card comes up over the
//      other apps. The card is drawn by this page into a window the shell
//      keeps on top (components/desktop/LivePopup.jsx); desktopPopup() moves
//      it.
//    contract 2 (desktop app 0.2): a slim shell. No wake word, voice mode or
//      pop-up: Live (in this page) is the always-listening conversation, the
//      globe is one spoken turn, and the app has its own Settings window
//      (server, start at login, updates, the PC tools service) that this page
//      opens with openDesktopSettings(). Commands from the tray, Ctrl+Alt+L and
//      `nandi --live`: { command: 'live', on? }.
//    contract 1 (desktop app 0.1, no number): the old shell. Its voice and
//      pop-up calls are no longer made; Settings asks to update the app.
//
//  Either way Google sign-in happens in the system browser (Google refuses
//  embedded browsers): the browser opens /?desktop_login=<port>&state=<nonce>,
//  signs in there and hands the token to the app on 127.0.0.1:<port>.
//
//  Since app 0.5 the bridge also names the PC the app is installed on (`pc`:
//  'pc' the main one, 'pc2' the second; desktopPc below).
//
//  In a normal browser `window.nandiDesktop` doesn't exist and nothing here
//  does anything.
// ═══════════════════════════════════════════════════════════

const bridge = typeof window !== 'undefined' ? window.nandiDesktop || null : null

export const isDesktop = !!bridge
export const desktop = bridge

/** The shell's contract: 0 in a browser, 1 for the 0.1 shells (they name none), else the number it names. */
export function contractOf(b) {
  if (!b) return 0
  const n = Number(b.contract)
  return Number.isInteger(n) && n >= 1 ? n : 1
}
export const desktopContract = contractOf(bridge)

/**
 * Which of the owner's PCs this is, as the brain calls it: 'pc' (main) | 'pc2' (second); '' in a
 * browser and in an app before 0.5 (the brain then places the app by itself, as before).
 */
export function pcOf(b) {
  const id = typeof b?.pc === 'string' ? b.pc : ''
  return /^pc\d*$/.test(id) ? id : ''
}
export const desktopPc = pcOf(bridge)

/** Does this shell have its own Settings window (contract 2)? */
export function hasSettingsWindow(b) {
  return contractOf(b) >= 2 && typeof b.openSettings === 'function'
}
export const canOpenDesktopSettings = hasSettingsWindow(bridge)

/** Can this shell copy a key by itself, and wipe it later (contract 4)? */
export function canCopySecret(b) {
  return contractOf(b) >= 4 && typeof b.copySecret === 'function'
}

/**
 * Opens the desktop app's own Settings window at a section ('general' | 'backend', the PC tools
 * page). → true when it was asked, false when this shell has no such window (a browser, an old app).
 */
export function openDesktopSettings(section = '', b = bridge) {
  if (!hasSettingsWindow(b)) return false
  try {
    b.openSettings(typeof section === 'string' ? section : '')
    return true
  } catch {
    return false
  }
}

/** The main window right now: { visible, focused }. */
export function windowState() {
  if (!bridge) return { visible: !document.hidden, focused: document.hasFocus() }
  return bridge.windowState()
}

/** The app's own window is on screen and focused. */
export function appInFront() {
  const s = windowState()
  return s.visible && s.focused
}

export function onWindowState(fn) {
  return bridge ? bridge.onWindowState(fn) : () => {}
}

/**
 * Commands from the shell: { command: 'live', on? } from the tray, Ctrl+Alt+L and `nandi --live`
 * (on absent = switch); { command: 'wake' } from the talk key (contract 3: Ctrl+Alt+N, the tray,
 * `nandi --wake`; an older app's wake is one spoken turn). An older app also sends 'speak' {on}
 * (its tray's Speak switch); anything else is ignored.
 */
export function onDesktopCommand(fn) {
  return bridge ? bridge.onCommand(fn) : () => {}
}

/**
 * What the page is doing, for the tray: { signedIn, connected, live, liveListening, liveError, … };
 * contract 3 adds liveAsleep and talk (this page answers the talk key).
 * Merged with what was sent before and sent only when something changed.
 */
export function stateReporter(b) {
  let reported = {}
  return (patch) => {
    if (!b) return
    const next = { ...reported, ...patch }
    if (Object.keys(next).every(k => next[k] === reported[k])) return
    reported = next
    b.setState(next)
  }
}
export const reportDesktopState = stateReporter(bridge)

/**
 * "The page is up and can take the shell's commands", sent once. To a contract-3 shell it says
 * ready({ talk: true }) as well: this page answers the talk key itself (Live and its card), so the
 * shell doesn't bring its window forward for it. The shell reads `talk` afresh at every ready, so
 * it must travel with the ready itself. An older shell gets ready() as before.
 */
export function readySender(b) {
  let sent = false
  return () => {
    if (!b || sent) return
    sent = true
    if (contractOf(b) >= 3) b.ready({ talk: true })
    else b.ready()
  }
}
export const desktopReady = readySender(bridge)

/** The talk key as the shell registered it (contract 3): { label, ok }, or null (no talk key). */
export function talkShortcut(b) {
  if (contractOf(b) < 3) return null
  const t = b.shortcuts && b.shortcuts.talk
  if (!t || typeof t !== 'object') return null
  return { label: String(t.label || t.accelerator || ''), ok: t.ok === true }
}

// ── the pop-up card (contract 3) ────────────────────────────

/** Does this shell keep a pop-up window for the page's card (contract 3)? */
export function hasPopup(b) {
  return contractOf(b) >= 3 && !!b.popup && typeof b.popup.show === 'function' && typeof b.popup.hide === 'function'
}
export const canPopup = hasPopup(bridge)

const NOT_OPEN = Object.freeze({ open: false, visible: false })

/**
 * The card's window, as the shell moves it (contract 3), safe on any shell: below contract 3 (a
 * browser, the 0.2 and 0.1 apps) every call does nothing and state() says it isn't open.
 *   show(height)    at the bottom of the screen the mouse is on, the card's height, above every app,
 *                   without taking the keyboard. The page opens the window first (popupWindow.js).
 *   resize(height)  the card grew or shrank
 *   hide()          off the screen (the window stays for the next time)
 *   focus()         give it the keyboard
 *   state()         { open, visible }
 *   onState(fn)     fn({ open, visible, reason? }) on every change; reason 'closed' = the window
 *                   manager closed it (it is only hidden). → unsubscribe
 */
export function desktopPopup(b = bridge) {
  const p = hasPopup(b) ? b.popup : null
  const call = (name, ...args) => {
    if (!p || typeof p[name] !== 'function') return
    try { p[name](...args) } catch { /* the app is going away */ }
  }
  const height = (h) => Math.max(0, Math.ceil(Number(h) || 0))
  return {
    show: (h) => call('show', height(h)),
    resize: (h) => call('resize', height(h)),
    hide: () => call('hide'),
    focus: () => call('focus'),
    state: () => {
      try { return (p && typeof p.state === 'function' && p.state()) || NOT_OPEN } catch { return NOT_OPEN }
    },
    onState: (fn) => {
      try { return (p && typeof p.onState === 'function' && p.onState(fn)) || (() => {}) } catch { return () => {} }
    },
  }
}

// ── the caption (contract 5) ────────────────────────────────

/** Does this shell keep a window for the small globe with its line (contract 5)? */
export function hasCaption(b) {
  return contractOf(b) >= 5 && !!b.caption && typeof b.caption.show === 'function' && typeof b.caption.hide === 'function'
}
export const canCaption = hasCaption(bridge)

/**
 * The caption's window, safe on any shell: below contract 5 both calls do nothing.
 *   show()   at the bottom right of the screen the mouse is on, above every app; again = move it there now
 *   hide()   off the screen (the window stays for the next time)
 */
export function desktopCaption(b = bridge) {
  const call = (name) => {
    if (!hasCaption(b)) return
    try { b.caption[name]() } catch { /* the app is going away */ }
  }
  return { show: () => call('show'), hide: () => call('hide') }
}

// ── sign-in handoff (in the system browser) ─────────────────

const STATE_RE = /^[A-Za-z0-9_-]{16,128}$/

/**
 * This page was opened by the desktop app to sign in: { port, state }, or
 * null. Only a numeric port on 127.0.0.1 is ever used.
 */
export function desktopLoginRequest(search = typeof location !== 'undefined' ? location.search : '') {
  const q = new URLSearchParams(search)
  const port = Number(q.get('desktop_login'))
  const state = q.get('state') || ''
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !STATE_RE.test(state)) return null
  return { port, state }
}

/** Where the browser goes with the token: the desktop app's loopback server. */
export function desktopLoginUrl({ port, state }, token) {
  const u = new URL(`http://127.0.0.1:${port}/done`)
  u.searchParams.set('state', state)
  u.searchParams.set('token', token)
  return u.toString()
}
