// ═══════════════════════════════════════════════════════════
//  cameraId.js  –  the stream id of this browser's camera
//
//  The vision server gives a camera's name to the first account that publishes
//  it. Two accounts can use the same device name, so anyone but the owner adds
//  a short tag made from their user id: web_react_<device>.u<6 hex>_camera.
//  The owner keeps the id they always had.
// ═══════════════════════════════════════════════════════════

import { API_BASE, authHeaders } from './endpoints.js'

/** FNV-1a: stable, and only has to tell a few accounts apart. */
function tag(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 8).toString(16).padStart(6, '0')
}

export async function cameraStreamId(clientId) {
  try {
    const r = await fetch(`${API_BASE}/api/me`, { headers: authHeaders(), cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (r.ok) {
      const me = await r.json()
      if (!me.is_owner && me.user_id) return `${clientId}.u${tag(String(me.user_id))}_camera`
    }
  } catch { /* an older brain, or offline: the plain id */ }
  return `${clientId}_camera`
}
