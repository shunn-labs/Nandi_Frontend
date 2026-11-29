// ═══════════════════════════════════════════════════════════
//  session.js  –  the signed-in account, and what it leaves behind
// ═══════════════════════════════════════════════════════════

import { setAudioBaseOverride } from './endpoints.js'

// Whose settings this browser holds (the login token's user id).
const ACCOUNT_KEY = 'nandi_account'
// Belong to one account, not to the browser: the next person to sign in here
// must not inherit this device's name, a server address (their login token
// would be sent to it) or a camera key.
const ACCOUNT_KEYS = ['nandi_vision_signal_url', 'nandi_media_key']

function userOf(token) {
  try {
    const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return String(JSON.parse(atob(body)).sub || '')
  } catch {
    return ''
  }
}

function forgetAccountSettings() {
  for (const key of ACCOUNT_KEYS) localStorage.removeItem(key)
  setAudioBaseOverride('')
  document.cookie = 'nandi_device_id=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/;SameSite=Lax'
}

/**
 * Call whenever someone is signed in (at page load and after a sign-in). When
 * it is a different account from the one whose settings are here, they are
 * dropped; the same person coming back keeps everything.
 */
export function adoptAccount() {
  try {
    const user = userOf(localStorage.getItem('user_token') || '')
    if (!user) return
    const before = localStorage.getItem(ACCOUNT_KEY)
    if (before && before !== user) forgetAccountSettings()
    localStorage.setItem(ACCOUNT_KEY, user)
  } catch { /* site data blocked: nothing was stored */ }
}

export function signOut() {
  try { localStorage.removeItem('user_token') } catch { /* nothing was stored */ }
}
