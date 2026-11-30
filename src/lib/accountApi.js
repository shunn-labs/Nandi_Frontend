// ═══════════════════════════════════════════════════════════
//  accountApi.js  –  your devices, and (for an administrator) who has an account
//
//  Brain: api/accounts.py. The brain checks every call; what the app shows or
//  hides is only for tidiness.
// ═══════════════════════════════════════════════════════════

import { request } from './filesApi.js'

export const getMe = () => request('/api/me')

export const listDevices = async () => (await request('/api/devices')).devices
export const renameDevice = (id, name) => request(`/api/devices/${id}`, { method: 'PATCH', body: { name } })
export const removeDevice = (id) => request(`/api/devices/${id}`, { method: 'DELETE' })
/** A one-time code a new device sends to join this account: { code, expires_at }. */
export const pairingCode = (kind) => request('/api/pairing', { method: 'POST', body: { kind } })

export const listUsers = async () => (await request('/api/admin/users')).users
export const inviteUser = (email) => request('/api/admin/users', { method: 'POST', body: { email } })
/** action: 'disable' | 'enable' | 'sign-out' */
export const userAction = (id, action) =>
  request(`/api/admin/users/${encodeURIComponent(id)}/${action}`, { method: 'POST' })
