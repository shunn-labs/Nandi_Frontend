// ═══════════════════════════════════════════════════════════
//  activityApi.js  –  the vision server's camera-events demo
//
//  /api/vision/activity/* on the vision server this build talks to (staging
//  for dev.shunnlabs.in). Same login as every vision call: a Bearer header for
//  fetch, ?token= for <img> / <video> addresses, which can't carry headers.
//  Not part of Nandi's chat: nothing here goes through the brain.
// ═══════════════════════════════════════════════════════════
import { getVisionApiBase, visionHeaders, withVisionToken } from './endpoints.js'

const base = () => `${getVisionApiBase()}/api/vision/activity`

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${base()}${path}`, {
    method,
    headers: visionHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) {
    let msg = `HTTP ${res.status}`
    try { msg = (await res.json()).detail || msg } catch { /* not JSON */ }
    throw new Error(msg)
  }
  return res.json()
}

function query(params) {
  const q = new URLSearchParams()
  Object.entries(params || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') q.set(k, v) })
  const s = q.toString()
  return s ? `?${s}` : ''
}

export const activityStatus = () => call('/status')
export const listActivityCameras = () => call('/cameras').then(r => r.cameras || [])
export const setActivityCamera = (camera, body) =>
  call(`/cameras/${encodeURIComponent(camera)}`, { method: 'PUT', body })
export const listSegments = (params) => call(`/segments${query(params)}`).then(r => r.segments || [])
export const getSegment = (id) => call(`/segments/${id}`)
export const describeSegment = (id) => call(`/segments/${id}/describe`, { method: 'POST' })
export const setVerdict = (eventId, verdict) =>
  call(`/events/${eventId}/verdict`, { method: 'POST', body: { verdict } })
export const getAccuracy = (params) => call(`/accuracy${query(params)}`).then(r => r.types || [])

/** Address of a snapshot (.jpg) or clip (.mp4), with the login in it. */
export function mediaUrl(key) {
  if (!key) return ''
  return withVisionToken(`${base()}/media/${key.split('/').map(encodeURIComponent).join('/')}`)
}
