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
//  takes an item out (POST /api/dak/done), Lock keeps it through "clear all"
//  (POST /api/dak/lock), Bring back undoes the last clearing for 10 minutes
//  (POST /api/dak/back). Pure functions only: ChatView keeps the state,
//  DakBox draws it (dak.test.js).
//
//  The board: a numbered box for each thing, filling the card in rows, with
//  pages instead of a scroll. The numbers are given when the board opens and
//  kept while it is open (a new thing gets the next one, one that comes back
//  its old one), so "clear the second one" is the box he sees as 2. This page
//  tells the brain (screen_state.dak), and does what it asks of the board
//  (card_do: dak_open, dak_list, dak_next, dak_prev). Clearing, locking and
//  bringing back the brain does itself; the board then loads again.
// ═══════════════════════════════════════════════════════════

import { roman } from './roman.js'
import { isReport } from './report.js'

const LEVELS = new Set(['info', 'success', 'warning', 'error'])
const KINDS = new Set(['note', 'result', 'reply', 'alert', 'relay', 'action'])

const text = (v, max = 8000) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max)

export const PER_MAX = 6                   // boxes on one page of the board
const BOX_MIN = { w: 240, h: 120 }          // px: a smaller box is no use
const BOX_ASPECT = 1.6                      // the shape a box reads best in
export const LAST = -1                      // "the last one"
const REPORTED = 60

const board = (per = PER_MAX) => ({ numbers: {}, item: '', page: 1, per, want: null })

export function dakInitial() {
  return { unseen: 0, latest: null, items: [], loaded: false, error: '', back: 0, board: board() }
}

/** One item from the brain, checked: { id, kind, title, body, level, source, at, seen, files, action, question } | null. */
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
  const action = a && text(a.then).trim() ? { say: roman(text(a.say, 300).trim()), then: text(a.then, 1000).trim() } : null
  return {
    id,
    kind: KINDS.has(raw.kind) ? raw.kind : 'note',
    title: roman(text(raw.title, 300).trim()) || 'Untitled',
    body: text(raw.body),
    level: LEVELS.has(raw.level) ? raw.level : 'info',
    source: text(raw.source, 40),
    at: Number.isFinite(at) ? at : 0,
    seen: !!raw.seen,
    locked: !!raw.locked,
    files,
    action,
    question: Math.max(0, Math.trunc(Number(raw.source_ref?.question) || 0)),        // the number of the question it asks; 0: none
  }
}

/** A dak_state frame: the bell's count and the newest new item. */
export function dakFromState(s, f) {
  if (!f || typeof f !== 'object') return s
  const n = Math.max(0, Math.trunc(Number(f.unseen) || 0))
  const l = f.latest && typeof f.latest === 'object' && f.latest.id
    ? { id: text(f.latest.id, 80), title: roman(text(f.latest.title, 300)), kind: text(f.latest.kind, 20), level: text(f.latest.level, 20) }
    : null
  return { ...s, unseen: n, latest: n ? l : null }
}

/** GET /api/dak's answer: the box's items (new first, newest first) and the count. */
export function dakFromList(s, data) {
  const items = (Array.isArray(data?.items) ? data.items : []).map(dakItem).filter(Boolean)
  items.sort((a, b) => (a.seen === b.seen ? b.at - a.at : a.seen ? 1 : -1))
  const unseen = Number.isFinite(Number(data?.unseen)) ? Math.max(0, Math.trunc(Number(data.unseen))) : items.filter(i => !i.seen).length
  const back = Math.max(0, Math.trunc(Number(data?.back) || 0))
  return dakNumbered({ ...s, items, unseen, back, loaded: true, error: '' })
}

/** Marked seen here (ids, or every item without ids): the cards stay, muted. */
export function dakSeenHere(s, ids = null) {
  const pick = ids ? new Set(ids) : null
  const items = s.items.map(i => (!i.seen && (!pick || pick.has(i.id)) ? { ...i, seen: true } : i))
  return { ...s, items }
}

/** Cleared here (ids, or every item but the locked ones without ids): the cards go. */
export function dakDoneHere(s, ids = null) {
  const pick = ids ? new Set(ids) : null
  const goes = i => (pick ? pick.has(i.id) : !i.locked)
  const gone = s.items.filter(goes)
  const items = s.items.filter(i => !goes(i))
  const unseen = Math.max(0, s.unseen - gone.filter(i => !i.seen).length)
  return dakNumbered({ ...s, items, unseen, latest: unseen ? s.latest : null, back: gone.length ? gone.length : s.back })
}

/** Locked (on) or unlocked here. */
export function dakLockedHere(s, ids, on) {
  const pick = new Set(ids || [])
  return { ...s, items: s.items.map(i => (pick.has(i.id) ? { ...i, locked: !!on } : i)) }
}

// ── the board ──────────────────────────────────────────────

/** Numbers for what is in the box: kept while the board is open; a new thing gets the next number, one that comes
 *  back its old one. A thing he asked for before the list was there ("open the second one") opens now. */
export function dakNumbered(s) {
  const b = s.board || board()
  const numbers = { ...b.numbers }
  let top = Math.max(0, ...Object.values(numbers))
  for (const it of s.items) if (!numbers[it.id]) numbers[it.id] = ++top
  let next = { ...s, board: { ...b, numbers } }
  if (b.want && s.loaded) {
    const hit = picked(next, b.want)
    next = { ...next, board: { ...next.board, item: hit.things[0]?.id || '', want: null } }
  }
  if (next.board.item && !s.items.some(i => i.id === next.board.item)) next = { ...next, board: { ...next.board, item: '' } }
  return { ...next, board: { ...next.board, page: Math.min(Math.max(1, next.board.page), dakPages(next)) } }
}

/** The board closed: the next one numbers afresh. */
export function dakClosed(s) {
  return { ...s, board: board(s.board?.per) }
}

/** What is on the board, by its number: [{...item, n}]. */
export function dakThings(s) {
  const numbers = s.board?.numbers || {}
  return s.items.filter(i => numbers[i.id]).map(i => ({ ...i, n: numbers[i.id] })).sort((a, b) => a.n - b.n)
}

export function dakPages(s) {
  return Math.max(1, Math.ceil(dakThings(s).length / Math.max(1, s.board?.per || PER_MAX)))
}

/** The things on the page he sees. */
export function dakPageThings(s) {
  const per = Math.max(1, s.board?.per || PER_MAX)
  const page = Math.min(Math.max(1, s.board?.page || 1), dakPages(s))
  return dakThings(s).slice((page - 1) * per, page * per)
}

/** The board's own changes from this page: { item }, { page }, { per }. */
export function dakBoard(s, change) {
  const b = { ...s.board, ...change }
  if ('per' in change) b.per = Math.max(1, Math.trunc(change.per) || 1)
  const next = { ...s, board: b }
  if ('item' in change && change.item) {                     // the page that holds it
    const at = dakThings(next).findIndex(t => t.id === change.item)
    if (at >= 0) next.board.page = Math.floor(at / b.per) + 1
  }
  next.board.page = Math.min(Math.max(1, next.board.page), dakPages(next))
  return next
}

/** How many boxes stand in each row, so that n of them fill w × h in boxes of a good shape: [3, 2] for five. */
export function dakRows(n, w, h) {
  if (n <= 0) return []
  let best = null
  for (let r = 1; r <= n; r++) {
    const base = Math.floor(n / r), extra = n % r
    const rows = Array.from({ length: r }, (_, i) => base + (i < extra ? 1 : 0))
    const score = rows.reduce((t, c) => t + c * Math.abs(Math.log((w / c) / (h / r) / BOX_ASPECT)), 0)
    if (!best || score < best.score - 1e-9) best = { rows, score }
  }
  return best.rows
}

/** How many boxes one page holds in w × h: as many as fit at a useful size, at most PER_MAX. */
export function dakPer(w, h) {
  if (!(w > 0 && h > 0)) return PER_MAX
  for (let n = PER_MAX; n > 1; n--) {
    const rows = dakRows(n, w, h)
    if (h / rows.length >= BOX_MIN.h && rows.every(c => w / c >= BOX_MIN.w)) return n
  }
  return 1
}

/** The things an act names: { things, missing } (numbers the board does not have). */
function picked(s, a) {
  const things = dakThings(s)
  const out = [], missing = []
  if (a.question) out.push(...things.filter(x => x.question === a.question))
  for (const id of a.ids || []) { const t = things.find(x => x.id === id); if (t) out.push(t) }
  for (const n of a.numbers || []) {
    const t = n === LAST ? things.at(-1) : things.find(x => x.n === n)
    if (t) out.push(t)
    else missing.push(n)
  }
  return { things: out, missing }
}

/**
 * What a link of the brain's asks for (it stands in the WhatsApp message): /open?q=14, question 14; /open?dak=<id>, that
 * thing. public/open goes on to this page with the same words; on the phone the Nandi app opens the link itself.
 * → { question } | { ids } | null
 */
export function dakLink(search) {
  const q = new URLSearchParams(search || '')
  const n = Number(q.get('q'))
  if (Number.isInteger(n) && n > 0) return { question: n }
  const id = text(q.get('dak'), 80).trim()
  return id ? { ids: [id] } : null
}

/** The board opens at this thing, as soon as the list is there. */
export function dakWanted(s, want) {
  return { ...s, board: { ...board(s.board?.per), want } }
}

const DAK = { id: 'dak', kind: 'dak', title: 'Dak' }

/**
 * What the brain asks of the board (card_do: dak_open, dak_list, dak_next, dak_prev), on this page's state.
 *   open    the Dak card is on the stage now
 * → { s, done, left, opens }   opens: the card must open first (the list then loads, and a thing he named opens)
 */
export function dakActs(s, acts, open) {
  const done = [], left = []
  let opens = false
  const ok = (a, t = null) => done.push({ do: a.do, ...DAK, ...(t ? { id: t.id, title: t.title } : {}), n: t ? t.n : 0 })
  const no = (a, why, n = 0) => left.push({ do: a.do, ...DAK, id: '', title: '', n, why })
  for (const a of acts) {
    const names = !!((a.ids && a.ids.length) || (a.numbers && a.numbers.length))
    if (a.do === 'dak_open' || a.do === 'dak_list') {
      const shut = !open && !opens
      if (a.do === 'dak_open' && names && (shut || !s.loaded)) {
        s = { ...s, board: { ...(shut ? board(s.board?.per) : s.board), want: { ids: a.ids, numbers: a.numbers }, item: '' } }
        opens = opens || shut
        ok(a)
        continue
      }
      if (shut) { s = dakClosed(s); opens = true }
      if (a.do === 'dak_open' && names) {
        const hit = picked(s, a)
        hit.missing.forEach(n => no(a, 'no thing', n))
        if (hit.things.length) { s = dakBoard(s, { item: hit.things[0].id }); ok(a, hit.things[0]) }
        continue
      }
      s = { ...s, board: { ...s.board, item: '' } }
      ok(a)
      continue
    }
    if (!open) { no(a, 'none'); continue }                   // dak_next, dak_prev: there is no board
    const step = a.do === 'dak_next' ? 1 : -1
    if (s.board.item) {
      const things = dakThings(s)
      const t = things[things.findIndex(x => x.id === s.board.item) + step]
      if (t) { s = dakBoard(s, { item: t.id }); ok(a, t) } else no(a, 'none')
      continue
    }
    const page = s.board.page + step
    if (page >= 1 && page <= dakPages(s)) { s = dakBoard(s, { page }); ok(a) } else no(a, 'none')
  }
  return { s, done, left, opens }
}

/** What this screen tells the brain of its board (screen_state.dak), while it is open. */
export function dakReport(s) {
  return {
    item: s.board?.item || '', page: Math.min(s.board?.page || 1, dakPages(s)), pages: dakPages(s),
    items: dakThings(s).slice(0, REPORTED).map(t => ({ id: t.id, n: t.n, title: t.title.slice(0, 120), locked: t.locked })),
  }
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
