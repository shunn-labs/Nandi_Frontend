// ═══════════════════════════════════════════════════════════
//  journal.js  –  the Logs page's entries: cards, rows and filters (Brain: docs/journal.md)
//
//    entry  { id, request, part, state, title, note, detail: [{ label, text, mono? }], at, last_at, count, ms?, client? }
//    card   { head: entry, entries: [entry, …] }     newest card first, its entries in their order
//
//  An entry whose request is its own id heads a card; the entries with that request belong to it; one without
//  a request is a row of its own (a card without entries). A changed entry comes again with the same id.
//
//  Plain logic, no network. The phone has the same (Journal.kt); both must pass journal/cases.json.
//  Tests: journal.test.js.
// ═══════════════════════════════════════════════════════════

export const CARDS_MAX = 400

export const PART = {
  command: 'Command', chetana: 'Chetana', context: 'Context', tools: 'Tools', model: 'Model', tool: 'Tool', answer: 'Answer',
  memory: 'Memory', munshi: 'Munshi', screen: 'Screen', dak: 'Dak', bhringi: 'Bhringi', background: 'Background', problem: 'Problem',
}

/** The buttons. `cards`: whole cards; the others list single entries, wherever they are. */
export const FILTERS = [
  { key: 'all', label: 'All', cards: true },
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

/** Does this entry pass the filter and hold the words? */
export function hits(entry, filter, words = '') {
  const f = filterOf(filter)
  if (f.parts && !f.parts.includes(entry.part)) return false
  if (f.failed && entry.state !== 'failed' && entry.part !== 'problem') return false
  const wanted = words.trim().toLowerCase()
  return !wanted || [entry.title, entry.note, ...entry.detail.map(d => d.text)].some(t => t.toLowerCase().includes(wanted))
}

/** What the page lists: whole cards, or single entries with the command they belong to. → [{ entry, entries, of }] */
export function rows(cards, filter = 'all', words = '') {
  const all = (c) => [c.head, ...c.entries]
  if (filterOf(filter).cards) {
    return cards.filter(c => (filter === 'all' && !words.trim()) || all(c).some(e => hits(e, filter, words)))
      .map(c => ({ entry: c.head, entries: c.entries, of: '' }))
  }
  return cards.flatMap(c => all(c).filter(e => hits(e, filter, words)).reverse()
    .map(e => ({ entry: e, entries: [], of: e.id === c.head.id ? '' : c.head.title })))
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
