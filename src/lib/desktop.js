// ═══════════════════════════════════════════════════════════
//  desktop.js  –  running inside the Nandi desktop app (Linux)
//
//  shunn-labs/Nandi_Desktop_Assistant is a native shell around this web app.
//  Its preload script puts `window.nandiDesktop` on the page; when it is there
//  the app runs in "desktop mode". The shell's contract number says what it
//  can do:
//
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

/** Does this shell have its own Settings window (contract 2)? */
export function hasSettingsWindow(b) {
  return contractOf(b) >= 2 && typeof b.openSettings === 'function'
}
export const canOpenDesktopSettings = hasSettingsWindow(bridge)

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
 * (on absent = switch). An older app also sends 'wake' (now one spoken turn) and 'speak' {on}
 * (its tray's Speak switch); anything else is ignored.
 */
export function onDesktopCommand(fn) {
  return bridge ? bridge.onCommand(fn) : () => {}
}

/**
 * What the page is doing, for the tray: { signedIn, connected, live, liveListening, liveError, … }.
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

let readySent = false
/** The page is up and can take the shell's commands. */
export function desktopReady() {
  if (!bridge || readySent) return
  readySent = true
  bridge.ready()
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
