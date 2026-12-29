// ═══════════════════════════════════════════════════════════
//  journal.js  –  the Logs page's entries: the stream, cards, rows and filters (Brain: docs/journal.md)
//
//    entry  { id, request, part, state, title, note, detail: [{ label, text, mono? }], at, last_at, count, ms?, client? }
//    card   { head: entry, entries: [entry, …] }     newest card first, its entries in their order
//
//  An entry whose request is its own id heads a card; the entries with that request belong to it; one without
//  a request is a row of its own (a card without entries). A changed entry comes again with the same id.
//
//  "All" is the stream: every entry and every line the brain prints (part "line"), each on its own, in the order
//  they happened. The other buttons list the cards, where lines never are.
//
//  Plain logic, no network. The phone has the same (Journal.kt); both must pass journal/cases.json.
//  Tests: journal.test.js.
// ═══════════════════════════════════════════════════════════

export const CARDS_MAX = 400
export const STREAM_MAX = 1500

export const PART = {
  command: 'Command', chetana: 'Chetana', context: 'Context', tools: 'Tools', model: 'Model', tool: 'Tool', answer: 'Answer',
  memory: 'Memory', munshi: 'Munshi', screen: 'Screen', dak: 'Dak', bhringi: 'Bhringi', background: 'Background', problem: 'Problem',
  line: 'Line',
}

/** The buttons. `stream`: everything as it happens; `cards`: whole cards; the others list single entries, wherever they are. */
export const FILTERS = [
  { key: 'all', label: 'All', stream: true },
  { key: 'command', label: 'Commands', parts: ['command'], cards: true },
  { key: 'chetana', label: 'Chetana', parts: ['chetana'] },
  { key: 'tool', label: 'Tool calls', parts: ['tool'] },
  { key: 'memory', label: 'Memory', parts: ['memory'] },
  { key: 'munshi', label: 'Munshi', parts: ['munshi', 'screen'] },
  { key: 'dak', label: 'Dak', parts: ['dak'] },
  { key: 'bhringi', label: 'Bhringi', parts: ['bhringi'] },
  { key: 'background', label: 'Background', parts: ['background'] },
  { key: 'problem', label: 'Problems', failed: true },
]
export const filterOf = (key) => FILTERS.find(f => f.key === key) || FILTERS[0]

const isHead = (e) => Boolean(e.request) && e.request === e.id
const byTime = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const newestFirst = (a, b) => -byTime(a.head, b.head)

/** A frame from the brain as an entry, or null when it is none. */
export function readEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || typeof raw.title !== 'string') return null
  return {
    ...raw, request: String(raw.request || ''), part: PART[raw.part] ? raw.part : 'background', state: String(raw.state || 'ok'),
    note: String(raw.note || ''), at: Number(raw.at) || 0, last_at: Number(raw.last_at) || Number(raw.at) || 0, count: Number(raw.count) || 1,
    detail: (Array.isArray(raw.detail) ? raw.detail : []).filter(d => d && typeof d.text === 'string' && d.text),
  }
}

/** One new or changed entry into the cards; → new cards. */
export function merge(cards, entry) {
  const out = []
  const early = []                                                      // steps that came before the card they belong to
  let known = null
  for (const card of cards) {
    if (card.head.id === entry.id) { known = card; continue }           // the head changed, or a row moves into its card
    if (isHead(entry) && card.head.request === entry.id) { early.push(card.head); continue }
    out.push(card.entries.some(e => e.id === entry.id) ? { ...card, entries: card.entries.filter(e => e.id !== entry.id) } : card)
  }
  const home = !isHead(entry) && entry.request ? out.findIndex(c => c.head.id === entry.request) : -1
  if (home >= 0) out[home] = { ...out[home], entries: [...out[home].entries, entry].sort(byTime) }
  else out.push({ head: entry, entries: isHead(entry) ? [...(known?.entries || []), ...early].sort(byTime) : [] })
  return out.sort(newestFirst).slice(0, CARDS_MAX)
}

/** A page of the past (GET /api/journal) under what is shown; an entry that is here already stays as it is. */
export function append(cards, page) {
  const here = new Set(cards.flatMap(c => [c.head.id, ...c.entries.map(e => e.id)]))
  const more = (Array.isArray(page) ? page : []).map(c => ({
    head: readEntry(c?.head), entries: (Array.isArray(c?.entries) ? c.entries : []).map(readEntry).filter(e => e && !here.has(e.id)),
  })).filter(c => c.head && !here.has(c.head.id))
  return [...cards, ...more].sort(newestFirst)
}

/** The newest page read (again): it is right about its cards, and what arrived while it was on its way is newer. */
export function renew(cards, page, arrived = []) {
  const fresh = append([], page)
  const here = new Set(fresh.map(c => c.head.id))
  return arrived.reduce(merge, [...fresh, ...cards.filter(c => !here.has(c.head.id))].sort(newestFirst))
}

// ── the stream ──────────────────────────────────────────────

/** Where an entry stands: one that counts the same small thing again, where that last happened. */
export const when = (e) => (e.count > 1 ? e.last_at : e.at)
const latestFirst = (a, b) => when(b) - when(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** One new or changed entry into the stream, newest first; → a new list. The oldest gives way when it is full. */
export function flow(list, entry) {
  const out = list.filter(e => e.id !== entry.id)
  let i = 0
  while (i < out.length && latestFirst(out[i], entry) < 0) i++
  out.splice(i, 0, entry)
  if (out.length > Math.max(STREAM_MAX, list.length)) out.pop()
  return out
}

const pageOf = (page) => (Array.isArray(page) ? page : []).map(readEntry).filter(Boolean)

/** A page of the past (GET /api/journal/stream) under what is shown; an entry that is here already stays as it is. */
export function flowBack(list, page) {
  const here = new Set(list.map(e => e.id))
  return [...list, ...pageOf(page).filter(e => !here.has(e.id))].sort(latestFirst)
}

/**
 * The newest page read (again). What is shown stays only when the page reaches it: else there is a hole between them.
 * arrived: what came while the page was on its way; it is newer.
 */
export function flowRenew(list, page, arrived = []) {
  const fresh = pageOf(page)
  const here = new Set(fresh.map(e => e.id))
  const kept = list.some(e => here.has(e.id)) ? list.filter(e => !here.has(e.id)) : []
  return arrived.reduce(flow, [...fresh, ...kept].sort(latestFirst))
}

/** What to ask the past from: before the oldest shown. A millisecond more, as the brain's times are finer; flowBack drops what comes twice. */
export const flowEnd = (list) => (list.length ? new Date(when(list.at(-1)) + 1).toISOString() : '')

/** A stream row's label and text: "[Memory] blocks for …" → Memory, blocks for …; an entry has the name of its part. */
export function told(entry) {
  if (entry.part !== 'line') return { tag: PART[entry.part], text: entry.title }
  const m = /^\s*\[([^\]\n]{1,24})\]\s*([^]*)$/.exec(entry.title)
  return m ? { tag: m[1], text: m[2] } : { tag: '', text: entry.title }
}

/** What a stream row shows of its content without being opened: what a tool was sent and gave back, his own words … */
export function peek(entry) {
  const line = (text) => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300)
  const of = (label) => line(entry.detail.find(d => d.label === label)?.text)
  if (entry.count > 1) return line(entry.detail.at(-1)?.text)
  if (entry.part === 'tool') return [of('Sent'), of('Came back') && `→ ${of('Came back')}`].filter(Boolean).join(' ')
  if (entry.part === 'command') {
    const words = of('You said') || of('You wrote')
    return words === entry.title ? '' : words
  }
  return ''
}

// ── the cards ───────────────────────────────────────────────

/** Does this entry pass the filter and hold the words? */
export function hits(entry, filter, words = '') {
  const f = filterOf(filter)
  if (f.parts && !f.parts.includes(entry.part)) return false
  if (f.failed && entry.state !== 'failed' && entry.part !== 'problem') return false
  const wanted = words.trim().toLowerCase()
  return !wanted || [entry.title, entry.note, ...entry.detail.map(d => d.text)].some(t => t.toLowerCase().includes(wanted))
}

/**
 * What a button lists: whole cards, or single entries with the command they belong to (a scheduled run with its
 * steps). → [{ entry, entries, of }]
 */
export function rows(cards, filter = 'command', words = '') {
  const all = (c) => [c.head, ...c.entries]
  if (filterOf(filter).cards) {
    return cards.filter(c => all(c).some(e => hits(e, filter, words))).map(c => ({ entry: c.head, entries: c.entries, of: '' }))
  }
  return cards.flatMap(c => all(c).filter(e => hits(e, filter, words)).reverse()
    .map(e => (e === c.head ? { entry: e, entries: c.entries, of: '' } : { entry: e, entries: [], of: c.head.title })))
}

/** The small line of a closed card: what Nandi answered, else what is going on. */
export function under(row) {
  const { entry, entries } = row
  if (row.of) return row.of
  const last = (part) => [...entries].reverse().find(e => e.part === part)
  if (entry.state === 'running') return entries.length ? `${PART[entries.at(-1).part]}: ${entries.at(-1).title}` : 'Working on it'
  return last('answer')?.title || ''
}

/** The few words at the right: calls, time. */
export function facts(row) {
  const { entry, entries } = row
  const calls = entries.filter(e => e.part === 'tool')
  const failed = calls.filter(e => e.state === 'failed').length
  return [entry.count > 1 ? `×${entry.count}` : '', entry.note, calls.length ? `${calls.length} ${calls.length === 1 ? 'call' : 'calls'}` : '',
    failed ? `${failed} failed` : '', took(entry.ms)].filter(Boolean).join(' · ')
}

export function took(ms) {
  if (!Number.isFinite(ms) || ms < 1) return ''
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)} min ${s % 60} s`
}

export const MARK = { ok: '✓', partial: '!', failed: '✗', running: '…', waiting: '?', stopped: '–' }

/** The folded console's line. */
export const headline = (e) => `${MARK[e.state] || '·'} ${PART[e.part]}: ${e.title}`
