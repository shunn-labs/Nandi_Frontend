// ═══════════════════════════════════════════════════════════
//  wsAdapter.js  –  WebSocket chat + REST upload for Nandi
// ═══════════════════════════════════════════════════════════

// Shared with clientControl.js so both sockets identify this browser the same
// way — see src/lib/clientId.js for why that matters to the planner.
import { getClientId, getDeviceName } from './clientId.js'
import { API_BASE, CHAT_WS, HEALTH_URL } from './endpoints.js'

// Close codes the server uses to reject a connection outright. Reconnecting
// after one of these is pointless — the token will still be invalid — and the
// old code did exactly that, producing an endless 4-second reconnect storm
// against the server for any user whose token had expired.
const FATAL_CLOSE_CODES = new Set([1008, 4401, 4403])

const MAX_RECONNECT_DELAY = 30000

let ws = null
let isConnected = false
let pendingQueue = []
let messageCallback = null
let connectionCallback = null
let authFailureCallback = null
let reconnectAttempt = 0
let stopped = false

// ── Helpers ───────────────────────────────────────────────

function getToken() {
  return localStorage.getItem('user_token')
}

export async function isServerHealthy() {
  try {
    const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(3000) })
    return res.ok
  } catch {
    return false
  }
}

export function getBaseUrl() {
  return API_BASE
}

/**
 * API base for callers that run before any socket exists (i.e. Login).
 *
 * The login page used to hardcode https://api.shuun.site, so signing in
 * against a local backend was impossible.
 */
export async function getApiBaseUrl() {
  return API_BASE
}

/** Called when the server rejects our token, so the UI can send the user to login. */
export function onAuthFailure(cb) {
  authFailureCallback = cb
}

export function getConnectionState() {
  return isConnected
}

// ── Connection ────────────────────────────────────────────

export function onConnectionChange(cb) {
  connectionCallback = cb
}

export function onMessage(cb) {
  messageCallback = cb
}

function setConnected(val) {
  isConnected = val
  if (connectionCallback) connectionCallback(val)
}

function handleAuthFailure(reason) {
  console.warn(`[ws] authentication rejected: ${reason}`)
  stopped = true                       // do not reconnect — the token is bad
  setConnected(false)
  pendingQueue = []                    // never replay queued messages post-logout
  if (authFailureCallback) authFailureCallback(reason)
}

function connectWS() {
  if (ws) {
    try { ws.close() } catch {}
    ws = null
    setConnected(false)
  }

  const token = getToken()
  if (!token) {
    handleAuthFailure('no token stored')
    return
  }

  console.log(`[ws] connecting → ${CHAT_WS}`)
  ws = new WebSocket(CHAT_WS)
  const sock = ws

  sock.onopen = () => {
    if (ws !== sock) return
    console.log('[ws] connected')
    sock.send(JSON.stringify({ type: 'auth', token }))

    // Flush queued messages after brief auth delay
    setTimeout(() => {
      if (ws !== sock || sock.readyState !== WebSocket.OPEN) return
      for (const item of pendingQueue) sock.send(JSON.stringify(item))
      pendingQueue = []
    }, 120)
  }

  sock.onmessage = (event) => {
    if (ws !== sock) return
    let data
    try { data = JSON.parse(event.data) } catch { return }

    if (data.status === 'authenticated') {
      console.log('[ws] authenticated')
      reconnectAttempt = 0             // a real success resets the backoff
      setConnected(true)
      return
    }

    // Re-sending the SAME token that was just rejected is what the previous
    // version did, forever. If the server says the token is bad, it is bad.
    if (data.error === 'Invalid or expired token' || data.error === 'Not authenticated') {
      handleAuthFailure(data.error)
      try { sock.close() } catch {}
      return
    }

    const responseText = data.response || data.conversation_output || ''
    if (messageCallback) messageCallback({ ...data, response_text: responseText })
  }

  sock.onerror = () => {
    if (ws === sock) setConnected(false)
  }

  sock.onclose = (event) => {
    if (ws !== sock) return
    setConnected(false)

    // The server closes with 1008 when it rejects the auth frame. Retrying
    // cannot succeed, and the old unconditional 4s retry meant one expired
    // token produced an indefinite reconnect storm against the server.
    if (FATAL_CLOSE_CODES.has(event.code)) {
      handleAuthFailure(`server closed with ${event.code}`)
      return
    }
    if (stopped) return

    // Exponential backoff with jitter, rather than a fixed 4s hammer.
    reconnectAttempt += 1
    const base = Math.min(1000 * 2 ** (reconnectAttempt - 1), MAX_RECONNECT_DELAY)
    const delay = Math.round(base * (0.7 + Math.random() * 0.6))
    console.log(`[ws] closed (${event.code}), reconnecting in ${(delay / 1000).toFixed(1)}s`)
    setTimeout(() => ensureConnection(), delay)
  }
}

export async function ensureConnection() {
  if (stopped) return
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return
  connectWS()
}

/** Clear the stop flag after a fresh login so the socket can come back up. */
export function resetConnection() {
  stopped = false
  reconnectAttempt = 0
}

// ── Send a chat message ──────────────────────────────────

// The server echoes request_id on every progress frame and on the final answer,
// which is how a reply finds its own placeholder when several are in flight.
// crypto.randomUUID only exists in secure contexts (https, localhost), so a
// phone reaching the dev server over plain http on the LAN needs the fallback.
function newRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

function queryFrame(text, attachments, extra = {}) {
  return {
    ...extra,
    query: text,
    client_id: getClientId(),
    device_name: getDeviceName(),
    request_id: newRequestId(),
    attachments,
  }
}

/**
 * A line that only means something now: his spoken answer to a card (lib/munshi.js). It goes out on the
 * open socket or not at all, because a "yes" that arrives after a reconnect may meet another card.
 * extra: { mode: 'voice', card, lang?, speaker?: { verdict, score } } (Brain: api/chat.py).
 * Returns its request id, or '' when it could not go.
 */
export function sendLine(text, extra = {}) {
  if (!isConnected || !ws || ws.readyState !== WebSocket.OPEN) return ''
  const payload = queryFrame(text, [], extra)
  ws.send(JSON.stringify(payload))
  return payload.request_id
}

/**
 * Send a chat message.
 *
 * Returns `{ status, requestId }`. `requestId` is what the server will quote
 * back on this message's progress frames and answer. `status` says what
 * actually happened, because the caller draws a "Thinking…" placeholder and
 * needs to know whether a reply is even possible:
 *
 *   'sent'    went out on an open socket
 *   'queued'  socket is down but reconnecting — it will go out on reconnect
 *   'offline' the socket is stopped (auth rejected, or disconnect() was
 *             called). Nothing will reconnect on its own, so queueing would
 *             leave the message — and the placeholder above it — pending
 *             forever. This is what used to happen silently.
 */
export function sendMessage(text, attachments = []) {
  const payload = queryFrame(text, attachments)
  const requestId = payload.request_id

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload))
    return { status: 'sent', requestId }
  }

  if (stopped) return { status: 'offline', requestId }

  // The payload is queued whole, so it still carries its request_id when it
  // is flushed on reconnect.
  pendingQueue.push(payload)
  ensureConnection()
  return { status: 'queued', requestId }
}

// ── Upload a file ────────────────────────────────────────

export async function uploadFile(file) {
  const token = getToken()
  if (!token) throw new Error('Not authenticated')

  const baseUrl = API_BASE
  const form = new FormData()
  form.append('file', file)

  const res = await fetch(`${baseUrl}/api/upload`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  })

  if (!res.ok) {
    const msg = await res.text().catch(() => res.statusText)
    throw new Error(`Upload failed (${res.status}): ${msg}`)
  }

  const json = await res.json()
  return {
    file_id: json.file_id,
    filename: json.filename,
    content_type: json.content_type,
  }
}

// ── Disconnect ───────────────────────────────────────────

export function disconnect() {
  stopped = true
  if (ws) {
    const sock = ws
    ws = null                 // mark superseded so handlers no-op
    try { sock.close() } catch {}
  }
  pendingQueue = []
  setConnected(false)
}