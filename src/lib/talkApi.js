// ═══════════════════════════════════════════════════════════
//  talkApi.js  –  the owner's device order and what Nandi said by herself
//
//  Brain: api/talk.py (owner only, with the login token):
//    GET /api/talk/settings  → { enabled, wake, order: [place…], fallback,
//                                places: [{ place, label, status, online, eligible, why, client_id, kind, busy }] }
//    PUT /api/talk/settings  { order?, fallback? } → the same
//    GET /api/talk?limit=20  → { talks: [{ talk_id, title, speech, state, created_at, closed_at,
//                                acked_on, acked_by, fallback, attempts: [{ n, place, label, state, reason, at }] }] }
//  A brain without talk mode answers 404: then these give null and the
//  Devices tab shows nothing of it.
// ═══════════════════════════════════════════════════════════

import { API_BASE } from './endpoints.js'

export const FALLBACKS = [
  { value: 'whatsapp', label: 'Send it on WhatsApp' },
  { value: 'digest', label: 'Save it for later' },
  { value: 'none', label: 'Only the card' },
]

function authHeaders(extra = {}) {
  const token = localStorage.getItem('user_token')
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra
}

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  })
  if (res.status === 404) return null
  let data = null
  try { data = await res.json() } catch { /* empty or not JSON */ }
  if (!res.ok) {
    const detail = data?.message || data?.detail || res.statusText
    throw new Error(typeof detail === 'string' && detail ? detail : `Request failed (${res.status})`)
  }
  return data
}

const text = (v) => (typeof v === 'string' ? v : '')

function settingsOf(data) {
  if (!data || typeof data !== 'object') return null
  const places = (Array.isArray(data.places) ? data.places : [])
    .filter(p => p && typeof p.place === 'string' && p.place)
    .map(p => ({
      place: p.place,
      label: text(p.label) || p.place,
      status: text(p.status),
      online: p.online !== false,
      eligible: p.eligible === true,
      why: text(p.why),
      kind: text(p.kind),
      busy: p.busy === true,
    }))
  return {
    enabled: data.enabled !== false,
    wake: data.wake === true,
    order: (Array.isArray(data.order) ? data.order : []).filter(p => typeof p === 'string' && p),
    fallback: FALLBACKS.some(f => f.value === data.fallback) ? data.fallback : 'whatsapp',
    places,
  }
}

/** The order, the fallback and every place with whether a talk could go there; null: no talk mode here. */
export async function getTalkSettings() {
  return settingsOf(await call('/api/talk/settings'))
}

/** Saves { order?, fallback? }; answers the new settings. */
export async function putTalkSettings(patch) {
  return settingsOf(await call('/api/talk/settings', { method: 'PUT', body: patch }))
}

/** The latest talks, newest first; null: no talk mode here. */
export async function getRecentTalks(limit = 20) {
  const data = await call(`/api/talk?limit=${Math.max(1, Math.min(100, Number(limit) || 20))}`)
  if (!data) return null
  return (Array.isArray(data.talks) ? data.talks : []).filter(t => t && t.talk_id).map(t => ({
    id: String(t.talk_id),
    title: text(t.title),
    speech: text(t.speech),
    state: text(t.state),
    createdAt: Date.parse(t.created_at) || 0,
    closedAt: Date.parse(t.closed_at) || 0,
    ackedOn: text(t.acked_on),
    ackedBy: text(t.acked_by),
    fallback: text(t.fallback),
    attempts: (Array.isArray(t.attempts) ? t.attempts : []).filter(a => a && typeof a === 'object').map(a => ({
      n: Number(a.n) || 0,
      label: text(a.label) || text(a.place),
      state: text(a.state),
      reason: text(a.reason),
    })),
  }))
}
