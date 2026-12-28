// ═══════════════════════════════════════════════════════════
//  clientControl.js  –  the brain's channel to this client (/ws/client-control)
//
//  Brain → this WebSocket → something happens on this screen: a frame, a file,
//  a card, a sound — or the app itself changes (navigate / ui_set). The browser
//  identifies itself with a client_id (e.g. web_react_pc), so the brain can
//  drive every client it knows by id (api/client_control.py in the brain).
//
//  The same socket carries everything a capability needs from the user, from
//  any MCP server or brain feature (Brain's manager/interaction.py):
//    prompt / prompt_closed   cards that wait for an answer (Allow / Deny, a form)
//    prompt_ask               ask about one of them aloud here and listen for his answer: sent to one
//                             device only (Brain: manager/munshi; lib/munshi.js, or Live when it is on)
//    activity                 a live job card (steps, outcome, Stop)
//    work / work_stop_ack     the brain's tasks and their tool calls as they run: task cards
//                             (lib/work.js); Stop answers with sendDisplay({type: 'work_stop'})
//    devices / event          what each capability has connected; things that happened
//    ui_snapshot              all of the above when this socket registers
//    notification(s)          a reminder or scheduled-task result; on register,
//                             the unread ones that arrived while away
//    tasks_changed            a scheduled task was created, changed or ran
//    routines_changed         a routine was saved, run, switched off or deleted
//    navigate / ui_set        the brain opens a part of the app or changes a setting
//                             (screen__control, or POST /api/clients/{id}/control)
//    card_do                  what to do with the cards on this screen: close, lock, minimise, bring back…
//                             {command_id, request_id, acts}; answered with card_done, by the rule book
//                             (lib/stage/, Brain: manager/client_control and its docs/client-control.md)
//    close_cards, window      the same from a brain before card_do
//  Subscribe with onUiFrame(); answer with sendDisplay(). A frame is routed by its
//  `action`; the few the brain sends with `type` instead are read the same way.
//
//  This client also tells the brain about itself, so alerts are spoken by one
//  device and cards go where the owner is (an older brain ignores both):
//    register    gains kind, platform, model, app_version and features
//    presence    is this screen visible, in use, able to speak (lib/presence.js
//                decides what and when; it goes out after `registered`, with
//                every ping, and on a change)
//    screen_state  which cards are open here (lib/stage/report.ts; hooks/useDesk.js)
//
//  Talk mode (Brain: manager/talk.py). The register frame offers "talk" and
//  "wake_claim"; `registered` answers with what the brain switched on for this
//  socket (`features`: "talk", "wake"), kept here (getServerFeatures). No
//  `features` key = a brain without talk mode: everything behaves as before.
//    talk_say / talk_cancel / talk_closed   one line for this device to say, and
//                                           its end (ChatView → lib/talk.js);
//                                           answered with talk_state / talk_ack
//    wake / wake_result                     "hey Nandi" heard here: may this device
//                                           answer? (claimWake, below)
//
//  Hardened against:
//   - React StrictMode double-mount (duplicate sockets in dev)
//   - stale onclose handlers from superseded sockets rotating the URL
//   - URL rotation when a connection actually succeeded
// ═══════════════════════════════════════════════════════════

// client_id now comes from the shared helper, so the chat socket and this one
// always agree on what to call this browser.
import { getClientId, getDeviceName } from './clientId.js'
import { CLIENT_CONTROL_WS } from './endpoints.js'
import { modelReady, registerFields, sendPresence, setPresenceSender, setServerFeatures } from './presence.js'
import { takeRules } from './stage/rules.ts'


// Close codes meaning "your token is not acceptable". Retrying is pointless.
const FATAL_CLOSE_CODES = new Set([1008, 4401, 4403])
const MAX_RECONNECT_DELAY = 30000

// Keeps an idle socket from being reaped by proxies between vision commands,
// which can be minutes apart.
const PING_INTERVAL_MS = 25000

let ws = null
let connected = false
let commandHandler = null
let reconnectTimer = null
let reconnectAttempt = 0
let stopped = false
let pingTimer = null
// Why the server refused to register us. A refusal stops retrying, so without
// this the column could only show a grey dot and no reason.
let lastError = ''
// What the brain switched on for this socket (`registered.features`): null from
// a brain that sent no such key, which then gets exactly the old behaviour.
let serverFeatures = null
const featureListeners = new Set()
const registeredListeners = new Set()
// Wake claims waiting for the brain's wake_result: id → resolve(go).
const claims = new Map()
// How long a wake claim holds the beep and the turn at most before going ahead.
const WAKE_HOLD_MS = 800

// Frames for the chat's cards (see the header). `ui_disconnected` is synthesised
// here when the socket drops, so device status never shows stale.
const UI_ACTIONS = new Set([
  'prompt', 'prompt_ask', 'prompt_closed', 'prompt_invalid', 'activity', 'activity_stop_ack',
  'work', 'work_stop_ack',   // task cards: the brain's work as it happens (lib/work.js)
  'devices', 'event', 'ui_snapshot', 'notification', 'notifications', 'tasks_changed',
  'routines_changed',
  'card_do',       // the brain acts on this screen's cards: "remove this image", "close card 2", "clear the screen"
  'close_cards', 'window',   // the same from an older brain
  'navigate', 'ui_set',   // the brain driving this app (ChatView applies them)
  'talk_say', 'talk_cancel', 'talk_closed',   // talk mode (ChatView → lib/talk.js)
  'dak_state', 'dak_offer',   // the owner's Dak: the bell's count, and an offer for Live (lib/dak.js)
  'show_secret',   // a key's value after his Allow tap: SecretCard, never a chat message
])
const uiListeners = new Set()

function emitUi(frame) {
  for (const cb of uiListeners) {
    try { cb(frame) } catch (err) { console.error('[client-ctrl] ui listener failed', err) }
  }
}

/** Cards, live activity, device status and events from the brain. Returns unsubscribe. */
export function onUiFrame(cb) {
  uiListeners.add(cb)
  return () => uiListeners.delete(cb)
}

/** Answer a card or stop a job. True if it went out on an open, registered socket. */
export function sendDisplay(frame) {
  if (!ws || !connected || ws.readyState !== WebSocket.OPEN) return false
  ws.send(JSON.stringify(frame))
  return true
}

// Presence frames travel on this socket; presence.js decides what and when.
setPresenceSender(sendDisplay)

function getToken() {
  return localStorage.getItem('user_token')
}

// ── talk mode: what the brain switched on, and wake claims ──────────────

function setFeatures(list) {
  const next = Array.isArray(list) ? list.filter(f => typeof f === 'string') : null
  const same = next === serverFeatures
    || (next && serverFeatures && next.length === serverFeatures.length && next.every((f, i) => f === serverFeatures[i]))
  serverFeatures = next
  try { setServerFeatures(next) } catch (err) { console.warn('[client-ctrl] presence did not take the features:', err) }
  if (same) return
  for (const cb of featureListeners) {
    try { cb(next) } catch (err) { console.error('[client-ctrl] features listener failed', err) }
  }
}

/** What the brain switched on for this socket: ['talk', 'wake'] or a part of it; null = an older brain. */
export function getServerFeatures() {
  return serverFeatures
}

/** Calls cb(features) when they change (each registration). Returns unsubscribe. */
export function onServerFeatures(cb) {
  featureListeners.add(cb)
  return () => featureListeners.delete(cb)
}

/** Calls cb() after every registration: the brain knows nothing of this screen yet. Returns unsubscribe. */
export function onRegistered(cb) {
  registeredListeners.add(cb)
  return () => registeredListeners.delete(cb)
}

export function serverHas(feature) {
  return Array.isArray(serverFeatures) && serverFeatures.includes(feature)
}

/** How one talk went on this device (lib/talk.js builds the frame). */
export function sendTalkFrame(frame) {
  return sendDisplay(frame)
}

function newId() {
  try { if (crypto?.randomUUID) return crypto.randomUUID() } catch { /* not a secure page */ }
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function settleClaims(go) {
  for (const settle of [...claims.values()]) settle(go)
}

/**
 * "Hey Nandi" was really heard here (never a tap or a button): ask the brain
 * whether this device answers, when several heard it. `snrDb` is how far the
 * wake word stood above this room's noise (lib/wakeLevel.js), or null.
 *
 * Returns null when there is nothing to ask (a brain without the referee, or no
 * socket): wake at once. Otherwise a Promise of true (go ahead) or false (another
 * device answers: back to sleep, no beep), settled by the brain's wake_result or
 * after 800 ms at the latest as true, so a slow brain never costs a wake.
 */
export function claimWake({ score, snrDb = null } = {}) {
  if (!serverHas('wake') || !connected) return null
  const id = newId()
  const frame = {
    type: 'wake', id,
    score: Number.isFinite(score) ? Math.round(score * 1000) / 1000 : null,
    snr_db: Number.isFinite(snrDb) ? snrDb : null,
  }
  if (!sendDisplay(frame)) return null
  return new Promise((resolve) => {
    const timer = setTimeout(() => settle(true), WAKE_HOLD_MS)
    function settle(go) {
      clearTimeout(timer)
      claims.delete(id)
      resolve(go)
    }
    claims.set(id, settle)
  })
}


export function getMyClientId() {
  return getClientId()
}

// ── Set the handler that receives vision commands ──────────
export function onVisionCommand(handler) {
  commandHandler = handler
}

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer)
    pingTimer = null
  }
}

function startPing(sock) {
  stopPing()
  pingTimer = setInterval(() => {
    if (ws !== sock || sock.readyState !== WebSocket.OPEN) return
    sock.send(JSON.stringify({ type: 'ping' }))
    // The current presence frame rides with every ping: it is what keeps this
    // socket from going stale on the brain's side.
    sendPresence()
  }, PING_INTERVAL_MS)
}

function scheduleReconnect() {
  if (reconnectTimer || stopped) return
  reconnectAttempt += 1
  const base = Math.min(1000 * 2 ** (reconnectAttempt - 1), MAX_RECONNECT_DELAY)
  const delay = Math.round(base * (0.7 + Math.random() * 0.6))
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, delay)
}

// ── Connect with auto-retry on alternate URLs ──────────────
function connect() {
  // Already connecting or open? Don't open a second socket.
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) {
    return
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }

  const url = CLIENT_CONTROL_WS
  const clientId = getClientId()
  const token = getToken()

  if (!token) {
    console.warn('[client-ctrl] no token — not connecting')
    stopped = true
    return
  }

  console.log(`[client-ctrl] connecting → ${url} as ${clientId}`)

  let sock
  try {
    sock = new WebSocket(url)
  } catch (err) {
    console.error('[client-ctrl] WebSocket creation failed:', err)
    scheduleReconnect()
    return
  }
  ws = sock

  sock.onopen = () => {
    if (ws !== sock) return   // superseded
    console.log('[client-ctrl] connected, registering…')
    // device_name lets the server push vision results to the device a query
    // came from without having to parse it back out of client_id.
    // What this client is (kind, platform, model, app_version, features) is
    // extra: registering must work without it, and an older brain ignores it.
    let about = {}
    try { about = registerFields() } catch (err) { console.warn('[client-ctrl] registering without client details:', err) }
    sock.send(JSON.stringify({
      ...about,
      type: 'register',
      client_id: clientId,
      device_name: getDeviceName(),
      token,
      // "secret": this screen can show a key's value on a card of its own (SecretCard: copy,
      // hides itself, never kept, never spoken). Only such sockets get show_secret.
      capabilities: ['screen', 'audio', 'secret'],
    }))
  }

  sock.onmessage = (event) => {
    if (ws !== sock) return   // ignore messages from an old socket
    let msg
    try { msg = JSON.parse(event.data) } catch { return }

    if (msg.type === 'registered') {
      connected = true
      reconnectAttempt = 0
      lastError = ''
      // Before the first presence frame: with talk on it carries the Speak / Listen switches.
      setFeatures(msg.features)
      if (msg.rules) takeRules(msg.rules)      // the brain's rule book for the cards; without one, this page's own
      sendPresence()        // the whole frame first, so the brain knows this socket from the start
      for (const cb of registeredListeners) {
        try { cb() } catch (err) { console.error('[client-ctrl] registered listener failed', err) }
      }
      startPing(sock)
      console.log(`[client-ctrl] registered as ${msg.client_id}`)
      return
    }

    if (msg.type === 'pong') return

    // Current servers send {type:'error', error} and then close with 4401;
    // older ones send a bare {error}. Either way it is a refusal.
    if (msg.type === 'error' || msg.error) {
      // The server now rejects bad tokens and client_ids owned by someone
      // else. Neither is fixable by reconnecting, so stop instead of looping.
      lastError = msg.error || msg.message || 'registration refused'
      console.warn('[client-ctrl] registration refused:', lastError)
      stopped = true
      connected = false
      stopPing()
      return
    }

    // Routed by `action`. routines_changed used to arrive as `type`, which no
    // listener looked at, so the Routines tab never followed a routine saved
    // by voice: both spellings now reach the listeners as `action`.
    const kind = msg.action || msg.type
    // The referee's answer to a wake claim of ours (claimWake).
    if (kind === 'wake_result') {
      const settle = claims.get(typeof msg.id === 'string' ? msg.id : '')
      if (settle) settle(msg.go !== false)
      return
    }
    if (kind && UI_ACTIONS.has(kind)) {
      emitUi(msg.action ? msg : { ...msg, action: kind })
      return
    }

    // Forward display commands to handler
    //   { action: 'show_frame',  image_b64, mime, label, wid, request_id, camera, file_id }
    //   { action: 'show_stream', stream_id, label, wid, request_id }
    //   { action: 'show_file',   file: {file_id, filename, mime, size, kind, ...}, url, label, wid }
    //   { action: 'play_audio',  url, mime, label, wid, duration_s, autoplay, request_id }
    //   { action: 'show_audio_stream', stream_id, label, wid, request_id }
    //   { action: 'close',       wid }
    //   { action: 'close_all' }
    if (msg.action && commandHandler) {
      commandHandler(msg)
    }
  }

  sock.onerror = () => {
    // Don't log the noisy Event object; onclose handles retry.
  }

  sock.onclose = (event) => {
    if (ws !== sock) return   // a newer socket already took over — ignore
    connected = false
    stopPing()
    settleClaims(true)        // nobody to answer them now: go ahead
    emitUi({ action: 'ui_disconnected' })
    if (FATAL_CLOSE_CODES.has(event.code)) {
      console.warn(`[client-ctrl] rejected (${event.code}) — not retrying`)
      stopped = true
      // Keep the error frame's text if there was one; otherwise say something.
      if (!lastError) lastError = event.reason || `rejected by server (${event.code})`
      return
    }
    if (stopped) return
    console.warn(`[client-ctrl] closed (${event.code}), will retry`)
    scheduleReconnect()
  }
}

// ── Public ─────────────────────────────────────────────────
export function startClientControl() {
  // Idempotent: if a socket is already live or connecting, do nothing.
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) {
    return
  }
  // A fresh start — e.g. after logout and a new login — must undo the stop
  // left by disconnect() or by a refusal, or nothing would ever connect again.
  stopped = false
  reconnectAttempt = 0
  // A phone or tablet's model has to be asked for: the first socket waits for
  // the answer, 300 ms at most (later ones use the remembered value at once).
  // connect() itself refuses to open a second socket, so two starts are safe.
  // Whatever happens to the question, the socket opens.
  const open = () => { if (!stopped) connect() }
  modelReady().then(open, open)
}

export function isClientControlConnected() {
  return connected
}

/** Why the server refused this browser's registration, or '' if it has not. */
export function getClientControlError() {
  return lastError
}

export function disconnect() {
  stopped = true
  stopPing()
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
  if (ws) {
    const sock = ws
    ws = null            // mark superseded so handlers no-op
    try { sock.close() } catch {}
  }
  connected = false
  settleClaims(true)
  emitUi({ action: 'ui_disconnected' })
}
