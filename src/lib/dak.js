// ═══════════════════════════════════════════════════════════
//  dak.js  –  the owner's Dak on this screen (Brain: manager/dak.py, docs/dak.md)
//
//  Dak (the post) keeps what the brain has for him: reminders, scheduled
//  results, a reply he never heard, Bhringi's events, Nandi's proposals. This
//  screen shows it in two places:
//
//    the bell   beside the clock: a red dot and the count of new items
//               (dak_state frames on /ws/client-control); nothing opens by itself
//    the box    one window on the stage with every item as a card, opened by
//               the bell or by his "yes" to Live's offer (GET /api/dak)
//
//  Opening the box marks what it shows as seen (POST /api/dak/seen); Clear
//  takes an item out (POST /api/dak/done). Pure functions only: ChatView
//  keeps the state, DakBox draws it (dak.test.js).
// ═══════════════════════════════════════════════════════════

import { isReport } from './report.js'

const LEVELS = new Set(['info', 'success', 'warning', 'error'])
const KINDS = new Set(['note', 'result', 'reply', 'alert', 'relay', 'action'])

const text = (v, max = 8000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max)

export function dakInitial() {
  return { unseen: 0, latest: null, items: [], loaded: false, error: '' }
}

/** One item from the brain, checked: { id, kind, title, body, level, source, at, seen, files, action } | null. */
export function dakItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = text(raw.id, 80)
  if (!id) return null
  const at = Date.parse(text(raw.created_at, 40))
  const files = (Array.isArray(raw.files) ? raw.files
    : (Array.isArray(raw.file_ids) ? raw.file_ids.map(f => ({ file_id: f })) : []))
    .filter(f => f && typeof f === 'object' && f.file_id)
    .map(f => ({ id: text(f.file_id, 80), name: text(f.name, 200), mime: text(f.mime, 100), size: Number(f.size) || 0 }))
  const a = raw.action && typeof raw.action === 'object' ? raw.action : null
  const action = a && text(a.then).trim() ? { say: text(a.say, 300).trim(), then: text(a.then, 1000).trim() } : null
  return {
    id,
    kind: KINDS.has(raw.kind) ? raw.kind : 'note',
    title: text(raw.title, 300).trim() || 'Untitled',
    body: text(raw.body),
    level: LEVELS.has(raw.level) ? raw.level : 'info',
    source: text(raw.source, 40),
    at: Number.isFinite(at) ? at : 0,
    seen: !!raw.seen,
    files,
    action,
  }
}

/** A dak_state frame: the bell's count and the newest new item. */
export function dakFromState(s, f) {
  if (!f || typeof f !== 'object') return s
  const n = Math.max(0, Math.trunc(Number(f.unseen) || 0))
  const l = f.latest && typeof f.latest === 'object' && f.latest.id
    ? { id: text(f.latest.id, 80), title: text(f.latest.title, 300), kind: text(f.latest.kind, 20), level: text(f.latest.level, 20) }
    : null
  return { ...s, unseen: n, latest: n ? l : null }
}

/** GET /api/dak's answer: the box's items (new first, newest first) and the count. */
export function dakFromList(s, data) {
  const items = (Array.isArray(data?.items) ? data.items : []).map(dakItem).filter(Boolean)
  items.sort((a, b) => (a.seen === b.seen ? b.at - a.at : a.seen ? 1 : -1))
  const unseen = Number.isFinite(Number(data?.unseen)) ? Math.max(0, Math.trunc(Number(data.unseen))) : items.filter(i => !i.seen).length
  return { ...s, items, unseen, loaded: true, error: '' }
}

/** Marked seen here (ids, or every item without ids): the cards stay, muted. */
export function dakSeenHere(s, ids = null) {
  const pick = ids ? new Set(ids) : null
  const items = s.items.map(i => (!i.seen && (!pick || pick.has(i.id)) ? { ...i, seen: true } : i))
  return { ...s, items }
}

/** Cleared here (ids, or every item without ids): the cards go. */
export function dakDoneHere(s, ids = null) {
  const pick = ids ? new Set(ids) : null
  const gone = s.items.filter(i => !pick || pick.has(i.id))
  const items = pick ? s.items.filter(i => !pick.has(i.id)) : []
  const unseen = Math.max(0, s.unseen - gone.filter(i => !i.seen).length)
  return { ...s, items, unseen, latest: unseen ? s.latest : null }
}

/** The chime for a dak_state frame: '' (nothing new was posted), 'alert' (a warning or an error) or 'info'. */
export function dakChime(f) {
  if (!f || !f.posted) return ''
  const lv = f.latest && f.latest.level
  return lv === 'error' || lv === 'warning' ? 'alert' : 'info'
}

/** The bell's tooltip. */
export function bellTitle(unseen) {
  if (!unseen) return 'Dak: nothing new'
  return `Dak: ${unseen} new ${unseen === 1 ? 'item' : 'items'}`
}

/** The box window's second line. */
export function boxSource(s) {
  if (s.unseen) return `${s.unseen} new`
  if (!s.loaded) return 'opening…'
  return s.items.length ? `${s.items.length} kept` : 'empty'
}

const SOURCES = {
  scheduler: 'Scheduled', vault: 'Bhringi', chat: 'Reply', nandi: 'Nandi', memory: 'Memory', contacts: 'Contacts',
  watch: 'Watch', user_data: 'My data', job: 'Long job', interaction: 'Needs you', system: 'System',
}

/** Where an item came from, as a short chip. */
export function sourceLabel(item) {
  if (item.kind === 'reply') return 'Reply'
  if (item.kind === 'action') return 'Nandi asks'
  return SOURCES[item.source] || (item.source ? item.source[0].toUpperCase() + item.source.slice(1) : 'Nandi')
}

/** Today: 14:05 · yesterday: Yesterday 14:05 · before: 18 Dec. */
export function whenLabel(ms, now = Date.now()) {
  if (!ms) return ''
  const d = new Date(ms)
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const day = x => new Date(x).toDateString()
  if (day(ms) === day(now)) return t
  if (day(ms) === day(now - 86400000)) return `Yesterday ${t}`
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

/** A file's button: Open report for a long job's report, Play for sound and video, Show for the rest. */
export function fileVerb(mime, name = '') {
  if (isReport({ mime, name })) return 'Open report'
  return /^(audio|video)\//.test(mime || '') ? 'Play' : 'Show'
}

export function sizeText(bytes) {
  const n = Number(bytes) || 0
  if (n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** The box's two groups, empty ones left out: New (not seen when the box opened) and Seen (the last 7 days). */
export function dakGroups(items) {
  const fresh = items.filter(i => !i.seen)
  const seen = items.filter(i => i.seen)
  return [
    fresh.length ? { key: 'new', label: 'New', items: fresh } : null,
    seen.length ? { key: 'seen', label: 'Seen', items: seen } : null,
  ].filter(Boolean)
}
