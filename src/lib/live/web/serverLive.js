// ═══════════════════════════════════════════════════════════
//  serverLive.js  –  does Nandi's voice server offer Live? (browser only)
//
//  GET {voice server}/v1/live/info → { available, running, voice_id }. Where
//  it is offered (staging today), Live runs there and this page holds no key
//  (remoteEngine.js); elsewhere (production until it is switched on there)
//  the page runs Live itself with the owner's keys, as before.
// ═══════════════════════════════════════════════════════════

import { AUDIO_BASE } from '../../endpoints.js'
import { authHeaders } from '../../audioApi.js'

let asked = null

/** The voice server's answer when it offers Live, else null (not offered, not reachable, signed out). */
export function serverLiveInfo({ fresh = false } = {}) {
  if (!asked || fresh) {
    const p = fetch(`${AUDIO_BASE}/v1/live/info`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : null))
      .then(j => (j && j.available ? j : null))
      .catch(() => null)
    asked = p
    p.then((v) => { if (!v && asked === p) asked = null })      // a "no" is asked again next time
  }
  return asked
}

/** The voice server's Live socket. */
export function serverLiveUrl() {
  return `${AUDIO_BASE.replace(/^http/, 'ws')}/v1/live/ws`
}
