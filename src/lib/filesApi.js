// ═══════════════════════════════════════════════════════════
//  filesApi.js  –  Nandi's file store and notifications (brain REST API)
//
//  Every file that reached Nandi — uploads, camera frames, phone/PC
//  screenshots — lives in the brain's central file store
//  (Brain: manager/file_store.py, api/files.py). This module lists them,
//  downloads them, and asks the brain to show or send one somewhere.
// ═══════════════════════════════════════════════════════════

import { API_BASE } from './endpoints.js'

function authHeaders(extra = {}) {
  const token = localStorage.getItem('user_token')
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra
}

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: authHeaders(body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  })
  let data = null
  try { data = await res.json() } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    // The brain's own refusals carry `message` (a delivery that failed is a 422
    // with the reason); FastAPI's validation errors carry a `detail` list.
    const detail = data?.message || data?.detail || res.statusText
    const text = Array.isArray(detail) ? detail.map(d => d?.msg).filter(Boolean).join('; ') : detail
    throw new Error(typeof text === 'string' && text ? text : `Request failed (${res.status})`)
  }
  return data
}

/** A link the brain handed out (/f/<token>) made absolute for this backend. */
export function absoluteUrl(url) {
  if (!url) return ''
  return /^https?:\/\//.test(url) ? url : `${API_BASE}${url}`
}

/** ?q=&kind=&source=&limit= → { files, next_before } */
export function listFiles({ q = '', kind = '', source = '', limit = 50, before = '' } = {}) {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (kind) params.set('kind', kind)
  if (source) params.set('source', source)
  if (before) params.set('before', before)
  params.set('limit', String(limit))
  return request(`/api/files?${params}`)
}

export const updateFile = (id, patch) => request(`/api/files/${id}`, { method: 'PATCH', body: patch })
/** Into "Recently deleted" for a week: { restore_until }. */
export const deleteFile = (id) => request(`/api/files/${id}`, { method: 'DELETE' })
export const deleteForGood = (id) => request(`/api/files/${id}?forever=1`, { method: 'DELETE' })
/** What waits there: { days, files: [{ …, deleted_at, restore_until }] } */
export const listDeleted = () => request('/api/files/deleted')
/** Back in his files, and in the records it was in: { …, records: [title] } */
export const restoreFile = (id) => request(`/api/files/${id}/restore`, { method: 'POST', body: {} })

/** A signed download URL, usable without a login, for a limited time. */
export async function fileLink(id, ttlSeconds) {
  const data = await request(`/api/files/${id}/link`, {
    method: 'POST', body: ttlSeconds ? { ttl_seconds: ttlSeconds } : {},
  })
  return absoluteUrl(data.url)
}

/**
 * Ask the brain to send a file somewhere:
 *   { type: 'client', client_id }   a screen of yours (or { type: 'client', all: true })
 *   { type: 'whatsapp', chat_id, caption }        chat_id '' = your own number
 *   { type: 'email', email, subject, caption }    email '' = your own address
 *   { type: 'pc' }                                saved on the PC
 *   { type: 'android', device: 'phone' | 'tab' }  downloaded on the phone or tablet
 * Resolves to the brain's result ({ ok, message, ... }); a refusal rejects
 * with its reason.
 */
export const deliverFile = (id, target) => request(`/api/files/${id}/deliver`, { method: 'POST', body: { target } })

/** Save a file to this device (authenticated fetch → browser download). */
export const downloadFile = (id, filename) => save(`/api/files/${id}/content?download=1`, filename)

/** The same for a Markdown file made into a 'pdf' or 'docx' by the brain. */
export const downloadAs = (id, format, filename) =>
  save(`/api/files/${id}/as/${format}`, `${(filename || 'file').replace(/\.(md|markdown|txt)$/i, '')}.${format}`)

async function save(path, filename) {
  const res = await fetch(`${API_BASE}${path}`, { headers: authHeaders() })
  if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : `Download failed (${res.status})`)
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename || 'file'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// ── Viewing a file in a window (FileViewer) ──────────────────────────────
// Read with the login, from /api/files/{id}/content, rather than through the
// signed /f/ link: /f/ answers with a `sandbox` Content-Security-Policy, and
// the browsers' PDF viewers refuse to run under it.

/** The file's bytes as a Blob. Rejects (err.tooLarge) above maxBytes. */
export async function fetchFileBlob(id, { maxBytes = 0, signal } = {}) {
  const res = await fetch(`${API_BASE}/api/files/${id}/content`, { headers: authHeaders(), signal })
  if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : `Could not load the file (${res.status})`)
  const length = Number(res.headers.get('content-length')) || 0
  if (maxBytes && length > maxBytes) {
    res.body?.cancel?.()
    throw Object.assign(new Error('Too large to show here'), { tooLarge: true })
  }
  return res.blob()
}

/** The first maxBytes of a text file → { text, truncated }. */
export async function fetchFileText(id, { maxBytes = 512 * 1024, size = 0, signal } = {}) {
  const res = await fetch(`${API_BASE}/api/files/${id}/content`, {
    headers: authHeaders({ Range: `bytes=0-${maxBytes - 1}` }), signal,
  })
  if (!res.ok) throw new Error(res.status === 404 ? 'File not found' : `Could not load the file (${res.status})`)
  const buf = await res.arrayBuffer()
  // A cut can land inside a multi-byte character; the decoder replaces it.
  const text = new TextDecoder('utf-8').decode(buf.byteLength > maxBytes ? buf.slice(0, maxBytes) : buf)
  return { text, truncated: (size && size > maxBytes) || buf.byteLength > maxBytes }
}

/**
 * A text / table preview the brain made of a document it cannot show as is
 * (Word, Excel…): { format: 'markdown' | 'table' | 'text', text, truncated },
 * or null when it has none.
 */
export async function fetchPreview(id, { signal } = {}) {
  const res = await fetch(`${API_BASE}/api/files/${id}/preview`, { headers: authHeaders(), signal })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Could not load a preview (${res.status})`)
  const data = await res.json()
  return data && typeof data.text === 'string' ? data : null
}

/** This user's devices with a Nandi screen open: [{ client_id, device_name, display_connected, ... }] */
export async function listClients() {
  const data = await request('/api/vision/clients')
  return Array.isArray(data?.clients) ? data.clients : []
}

export const markNotificationsRead = (ids) =>
  request('/api/notifications/read', { method: 'POST', body: ids ? { ids } : {} })

// ── Dak, what the brain kept for the owner (Brain: api/dak.py, lib/dak.js) ───

/** The box: { items: [...], unseen } (new first, then those seen in the last 7 days). */
export const fetchDak = (limit = 50) => request(`/api/dak?limit=${limit}`)
/** He opened them (every new one without ids) → { marked }; every screen's bell follows. */
export const dakSeen = (ids = null) => request('/api/dak/seen', { method: 'POST', body: ids ? { ids } : {} })
/** He cleared them (every item without ids) → { marked }. */
export const dakDone = (ids = null) => request('/api/dak/done', { method: 'POST', body: ids ? { ids } : {} })
/** Locked (on) or unlocked: it stays through "clear all". */
export const dakLock = (ids, on = true) => request('/api/dak/lock', { method: 'POST', body: { ids, on } })
/** What he cleared last comes back (10 minutes). */
export const dakBack = () => request('/api/dak/back', { method: 'POST', body: {} })

// ── Where the owner is (Brain: manager/presence.py, GET /api/presence) ───

/**
 * The places Nandi knows the owner by (this screen, the phone, the PC…) and how
 * lately it saw him at each, the most recent first:
 *   → [{ place, label, status: 'here' | 'near' | 'idle' | 'away' | 'offline', seenS: seconds | null }]
 * null from a brain that does not keep track of this yet (404).
 */
export async function fetchPresence() {
  const res = await fetch(`${API_BASE}/api/presence`, { headers: authHeaders(), signal: AbortSignal.timeout(8000) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  const places = Array.isArray(data?.places) ? data.places : []
  return places.filter(p => p && typeof p.place === 'string' && p.place).map(p => ({
    place: p.place,
    label: typeof p.label === 'string' && p.label ? p.label : p.place,
    status: typeof p.status === 'string' ? p.status : '',
    seenS: Number.isFinite(p.evidence_s) ? Math.max(0, p.evidence_s) : null,
  }))
}

// ── Older log lines (Brain: manager/log_lake.py, GET /api/logs/search) ───

/**
 * What the brain logged before this page was listening, from its log store:
 *   → [{ ts (ISO time), level, msg }], newest first; `until` (an ISO time)
 *   asks for the lines before that moment.
 * null when there is nothing to offer: a brain without the log store (404), or
 * a login the store is not open to (403: it is the owner's).
 */
export async function searchLogs({ source = 'brain-log', limit = 200, until = '' } = {}) {
  const params = new URLSearchParams({ source, limit: String(limit) })
  if (until) params.set('until', until)
  // The brain gives a search up to 20 s before it answers with what it has.
  const res = await fetch(`${API_BASE}/api/logs/search?${params}`, { headers: authHeaders(), signal: AbortSignal.timeout(30000) })
  if (res.status === 404 || res.status === 403) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return (Array.isArray(data?.lines) ? data.lines : [])
    .filter(l => l && typeof l.msg === 'string')
    .map(l => ({ ts: typeof l.ts === 'string' ? l.ts : '', level: typeof l.level === 'string' ? l.level : '', msg: l.msg }))
}

/**
 * What Nandi did (Brain: GET /api/journal), a page of whole cards, newest first: { cards, next }; before = the last
 * page's `next`. null: a brain without the journal.
 */
export async function readJournal({ before = '', parts = [], failed = false, q = '', limit = 0 } = {}) {
  const params = new URLSearchParams(parts.map(p => ['part', p]))
  if (limit) params.set('limit', limit)
  if (before) params.set('before', before)
  if (failed) params.set('failed', '1')
  if (q) params.set('q', q)
  const res = await fetch(`${API_BASE}/api/journal?${params}`, { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return { cards: Array.isArray(data?.cards) ? data.cards : [], next: typeof data?.next === 'string' ? data.next : '' }
}

/** Everything in the order it happened (Brain: GET /api/journal/stream), newest first: { entries, next }. null: a brain without it. */
export async function readStream({ before = '', q = '' } = {}) {
  const params = new URLSearchParams({ ...(before && { before }), ...(q && { q }) })
  const res = await fetch(`${API_BASE}/api/journal/stream?${params}`, { headers: authHeaders(), signal: AbortSignal.timeout(20000) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  return { entries: Array.isArray(data?.entries) ? data.entries : [], next: typeof data?.next === 'string' ? data.next : '' }
}

export function humanSize(n) {
  const size = Number(n) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`
  return `${(size / 1024 ** 3).toFixed(1)} GB`
}

export const SOURCE_LABEL = {
  chat_upload: 'upload', vision: 'camera', android: 'phone', ubuntu: 'PC', mcp: 'tool',
  audio: 'recording', job: 'job', device: 'device', nandi: 'made by Nandi', web: 'web', whatsapp: 'WhatsApp',
}

// ── Scheduled tasks (Brain: manager/scheduler.py, api/tasks.py) ──────────

/** → [{ task_id, title, kind, trigger_type, trigger, status, next_run_at, ... }] */
export async function listTasks({ includeFinished = false } = {}) {
  const data = await request(`/api/tasks?include_finished=${includeFinished ? 1 : 0}`)
  return Array.isArray(data?.tasks) ? data.tasks : []
}

/** action: pause | resume | cancel | run */
export const taskAction = (id, action) => request(`/api/tasks/${id}/${action}`, { method: 'POST' })

export async function taskRuns(id, limit = 10) {
  const data = await request(`/api/tasks/${id}/runs?limit=${limit}`)
  return Array.isArray(data?.runs) ? data.runs : []
}

// ── Chaukidar (Brain: manager/chaukidar/, api/chaukidar.py) ──────────────

/** What he waits for: { on, jobs: [{ number, title, state, step, steps, ends_at, story, … }], ended }. Not on: this brain has none. */
export async function chaukidarJobs() {
  const data = await request('/api/chaukidar')
  const rows = (name) => (Array.isArray(data?.[name]) ? data[name] : [])
  return { on: data?.on === true, jobs: rows('jobs'), ended: rows('ended') }
}

/** → { text }: what came of it, for him. */
export const cancelChaukidar = (number) => request(`/api/chaukidar/${number}/cancel`, { method: 'POST' })

// ── Routines (Brain: manager/routines.py, api/routines.py) ───────────────
// A routine is a procedure the user taught Nandi once and now triggers by
// saying it ("pack up", "activate working mode"). The scheduler decides *when*
// something runs; a routine holds *what* is done and how they want it done.

/** → [{ routine_id, name, aliases, when_to_use, instructions, plan, run_mode, confirm, enabled, ... }] */
export async function listRoutines({ includeDisabled = true } = {}) {
  const data = await request(`/api/routines?include_disabled=${includeDisabled ? 1 : 0}`)
  return Array.isArray(data?.routines) ? data.routines : []
}

/** Create one. Body: { name, when_to_use, instructions, aliases, steps, run_mode, confirm }. */
export const createRoutine = (body) => request('/api/routines', { method: 'POST', body })

/** Change any subset of the same fields, plus { enabled }. */
export const updateRoutine = (id, body) => request(`/api/routines/${id}`, { method: 'PATCH', body })

export const deleteRoutine = (id) => request(`/api/routines/${id}`, { method: 'DELETE' })

/** Carry it out now. Resolves when it has finished: → { status, output, errors }. */
export const runRoutine = (id) => request(`/api/routines/${id}/run`, { method: 'POST' })

export async function routineRuns(id, limit = 10) {
  const data = await request(`/api/routines/${id}/runs?limit=${limit}`)
  return Array.isArray(data?.runs) ? data.runs : []
}
