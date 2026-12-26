// Small per-device screen preferences, kept in localStorage. Every access is
// guarded: storage can be missing or throw (private windows, blocked site
// data), and the screen must still work with the defaults.

const AMBIENT_KEY = 'nandi_ambient_after'
const AMBIENT_DEFAULT = 60

/** How long the screen waits, idle, before ambient mode. 0 = never. */
export const AMBIENT_CHOICES = [
  { value: 30, label: '30 seconds' },
  { value: 60, label: '1 minute' },
  { value: 120, label: '2 minutes' },
  { value: 300, label: '5 minutes' },
  { value: 0, label: 'Never' },
]

export function getAmbientDelay() {
  try {
    const raw = localStorage.getItem(AMBIENT_KEY)
    if (raw === null) return AMBIENT_DEFAULT
    const n = Number(raw)
    return AMBIENT_CHOICES.some(c => c.value === n) ? n : AMBIENT_DEFAULT
  } catch {
    return AMBIENT_DEFAULT
  }
}

export function setAmbientDelay(seconds) {
  const n = AMBIENT_CHOICES.some(c => c.value === Number(seconds)) ? Number(seconds) : AMBIENT_DEFAULT
  try { localStorage.setItem(AMBIENT_KEY, String(n)) } catch { /* kept for this session only */ }
  return n
}

// ── How long the Nandi box stays after the conversation goes quiet ──────────
// The owner's parameter (lib/talkBox.js): the quiet time counts only while
// nothing is going on — no task running, no reply pending, no card waiting,
// nobody talking.
const TALK_LINGER_KEY = 'nandi_talk_linger'
export const TALK_LINGER_DEFAULT = 12

/** Seconds of quiet before the box folds. */
export const TALK_LINGER_CHOICES = [5, 8, 12, 20, 30, 60].map(s => ({ value: s, label: `${s} seconds` }))

export function getTalkLinger() {
  try {
    const raw = localStorage.getItem(TALK_LINGER_KEY)
    if (raw === null) return TALK_LINGER_DEFAULT
    const n = Number(raw)
    return TALK_LINGER_CHOICES.some(c => c.value === n) ? n : TALK_LINGER_DEFAULT
  } catch {
    return TALK_LINGER_DEFAULT
  }
}

export function setTalkLinger(seconds) {
  const n = TALK_LINGER_CHOICES.some(c => c.value === Number(seconds)) ? Number(seconds) : TALK_LINGER_DEFAULT
  try { localStorage.setItem(TALK_LINGER_KEY, String(n)) } catch { /* kept for this session only */ }
  return n
}

// ── The Space key and dictation ──
// tap: press once to start dictating, press again to stop (the words wait in the box for Enter).
// hold: dictate while the key is held, stop on letting go. Read at each key press (ChatView).
const SPACE_MODE_KEY = 'nandi_space_mode'
export const SPACE_MODE_DEFAULT = 'tap'
export const SPACE_MODE_CHOICES = [
  { value: 'tap', label: 'Tap to start, tap again to stop' },
  { value: 'hold', label: 'Hold to talk, let go to stop' },
]

export function getSpaceMode() {
  try {
    const raw = localStorage.getItem(SPACE_MODE_KEY)
    return SPACE_MODE_CHOICES.some(c => c.value === raw) ? raw : SPACE_MODE_DEFAULT
  } catch {
    return SPACE_MODE_DEFAULT
  }
}

export function setSpaceMode(mode) {
  const m = SPACE_MODE_CHOICES.some(c => c.value === mode) ? mode : SPACE_MODE_DEFAULT
  try { localStorage.setItem(SPACE_MODE_KEY, m) } catch { /* kept for this session only */ }
  return m
}

// ── A card asked aloud while Live is off (lib/munshi.js) ──
// On: Nandi says what a card is about and listens for the answer. Off: the card comes up in silence,
// and its mic button still takes a spoken answer. (Live, when it is on, always asks.)
const ASK_CARDS_KEY = 'nandi_ask_cards'

export function getAskCards() {
  try {
    return localStorage.getItem(ASK_CARDS_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setAskCards(on) {
  try { localStorage.setItem(ASK_CARDS_KEY, on ? 'on' : 'off') } catch { /* kept for this session only */ }
  return !!on
}

// ── Which camera "Share camera" opens: the side used last on this device ──
const FACING_KEY = 'nandi_camera_facing'

export function getCameraFacing() {
  try {
    return localStorage.getItem(FACING_KEY) === 'user' ? 'user' : 'environment'
  } catch {
    return 'environment'
  }
}

export function setCameraFacing(facing) {
  try { localStorage.setItem(FACING_KEY, facing === 'user' ? 'user' : 'environment') } catch { /* this session only */ }
}

// ── The brain driving this screen (navigate / ui_set frames) ──────────────
// What the brain may ask this app to do besides showing media: open a part of
// it, or change a setting. Mirrors UI_VIEWS / UI_TARGETS in the brain
// (manager/client_hub.py). Anything else is ignored, so a newer brain never
// breaks an older screen. Voice mode and its switches (navigate `voice`, ui_set
// `tts`, `speak_first`, `voice_keep`) are gone from this page: Live is its voice.
export const UI_VIEWS = new Set([
  'chat', 'transcript', 'logs', 'activity', 'devices', 'files', 'tasks', 'routines',
  'settings', 'streams',
])
const UI_NAMES = new Set(['theme', 'scheme'])          // take a name
// on / off. camera_sound: the microphone goes along with this device's camera (starts
// the camera when it is off); microphone: this device's microphone alone.
const UI_SWITCHES = new Set(['ambient', 'camera', 'camera_sound', 'microphone', 'logs'])

function asSwitch(value) {
  if (typeof value === 'boolean') return value
  const word = String(value ?? '').trim().toLowerCase()
  return ['1', 'true', 'on', 'yes', 'start', 'show', 'enable', 'enabled'].includes(word)
}

/**
 * A navigate / ui_set frame from the brain, checked and normalised:
 * { action: 'navigate', view } or { action: 'ui_set', target, value } — or null
 * for anything this screen does not understand.
 */
export function normalizeUiControl(frame) {
  if (!frame || typeof frame !== 'object') return null
  if (frame.action === 'navigate') {
    const view = String(frame.view || '').trim().toLowerCase()
    return UI_VIEWS.has(view) ? { action: 'navigate', view } : null
  }
  if (frame.action === 'ui_set') {
    const target = String(frame.target || '').trim().toLowerCase()
    if (UI_NAMES.has(target)) {
      const value = String(frame.value || '').trim().toLowerCase()
      return value ? { action: 'ui_set', target, value } : null
    }
    if (UI_SWITCHES.has(target)) return { action: 'ui_set', target, value: asSwitch(frame.value) }
  }
  return null
}
