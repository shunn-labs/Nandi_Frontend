// ═══════════════════════════════════════════════════════════
//  audioApi.js  –  what every call to the Nandi Audio Server shares
//
//  The audio server verifies the same brain JWT the chat socket uses, so a
//  request is just `Authorization: Bearer <user_token>`. Failures are turned
//  into one sentence the user can act on; the server's own `detail` goes to
//  the console, where it helps whoever is debugging.
// ═══════════════════════════════════════════════════════════

import { AUDIO_BASE } from './endpoints.js'

export function authHeaders(extra = {}) {
  const token = localStorage.getItem('user_token')
  return token ? { ...extra, Authorization: `Bearer ${token}` } : { ...extra }
}

// STUN only: what every audio connection used before, and the fallback whenever the
// audio server cannot be asked for its list.
export const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
]
const ICE_FETCH_MS = 2000

/**
 * ICE servers for the next WebRTC connection to the audio server. With a TURN key on the
 * server this adds short-lived Cloudflare relay logins (TLS on port 443), so voice and live
 * audio also work on networks that block WebRTC (only 443 open, e.g. a college network).
 * Fetch it right before each connection: the logins expire. Never throws.
 */
export async function audioIceServers() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), ICE_FETCH_MS)
  try {
    const res = await fetch(`${AUDIO_BASE}/v1/voice/ice`,
      { headers: authHeaders(), signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok) return DEFAULT_ICE_SERVERS        // an older audio server (404) or logged out
    const list = (await res.json())?.ice_servers
    return Array.isArray(list) && list.length ? list : DEFAULT_ICE_SERVERS
  } catch {
    return DEFAULT_ICE_SERVERS
  } finally {
    clearTimeout(timer)
  }
}

/** host[:port] of the audio server in use, for messages. */
export function audioHost() {
  try { return new URL(AUDIO_BASE).host } catch { return AUDIO_BASE }
}

/**
 * FastAPI's `{"detail": …}` (or the plain body), or '' if there is none. A
 * detail that is an object says it in its `message` ({"detail": {"message": …}}).
 */
export async function responseDetail(res) {
  try {
    const body = await res.clone().text()
    try {
      const json = JSON.parse(body)
      if (typeof json?.detail === 'string') return json.detail
      if (typeof json?.detail?.message === 'string') return json.detail.message
      if (typeof json?.error?.message === 'string') return json.error.message
    } catch { /* not JSON */ }
    return body.slice(0, 200)
  } catch {
    return ''
  }
}

/**
 * An Error for a failed audio-server response. `messages` maps a status to
 * the sentence to show, or to a function of the server's `detail` that makes
 * it (when the server's own words are the message); `fallback` is used for
 * any other status. The Error carries `status`, the server's `detail`, and `userMessage`.
 */
export async function audioResponseError(res, messages, fallback) {
  const detail = await responseDetail(res)
  const entry = messages[res.status]
  const userMessage =
    (typeof entry === 'function' ? entry(detail) : entry) ||
    (res.status === 401 ? 'Your session has expired — sign in again.' : '') ||
    fallback
  console.warn(`[audio] ${res.url} → ${res.status}${detail ? `: ${detail}` : ''}`)
  return Object.assign(new Error(userMessage), { status: res.status, detail, userMessage })
}

/** An Error for a request that never got an answer (offline, DNS, CORS, server down). */
export function audioNetworkError(cause, what = 'the audio server') {
  const userMessage = `Can't reach ${what} (${audioHost()}).`
  console.warn(`[audio] ${userMessage}`, cause)
  return Object.assign(new Error(userMessage), { status: 0, cause, userMessage })
}
