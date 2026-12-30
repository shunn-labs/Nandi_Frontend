// ═══════════════════════════════════════════════════════════
//  store.js  –  day logs, labels, task records and notes (agent store.py)
//
//  In memory, like the Kotlin LiveStore's folders:
//
//    logs  YYYY-MM-DD   every heard line with its decision, plus {"type":"label"}
//                       records when you mark a decision right or wrong
//    tasks YYYY-MM-DD   brain mode: every task status change and what was told
//    wakes YYYY-MM-DD   every wake (word / button), whether it was used, every sleep
//    notes              dictated plans: { name: "<time>_<slug>.md", title, text }
//
//  With an injected key/value `storage` ({ getItem, setItem, removeItem? } –
//  the page passes localStorage) everything is also kept there under
//  nandi.live.* and read back by a new store, so a reload keeps today's lines,
//  marks and tasks. cleanup(keepDays) deletes old days. No audio is stored. A
//  full storage never stops Live: the record stays in memory and onError hears
//  about it.
//
//  restoredTasks() is the app's restore: every task at its last recorded state;
//  one that was still open when the page went away becomes "unknown".
// ═══════════════════════════════════════════════════════════

import { localDay } from './meter.js'

const OPEN = new Set(['waiting', 'running', 'needs_you'])
const pad = n => String(n).padStart(2, '0')

/** yyyy-MM-dd'T'HH:mm:ss in local time. */
function timeText(d) {
  return `${localDay(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** `day` (YYYY-MM-DD) minus n calendar days, as YYYY-MM-DD (no time zone involved). */
function minusDays(day, n) {
  const [y, m, d] = day.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d) - n * 86400000)
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

export class LiveStore {
  constructor({ storage = null, prefix = 'nandi.live.', now = () => new Date(), onError = (e) => console.warn('[live] store:', e) } = {}) {
    this.storage = storage
    this.prefix = prefix
    this.now = now
    this.onError = onError
    this.days = { logs: new Map(), tasks: new Map(), wakes: new Map() }
    this.noteList = []
    this.loadIndex()
  }

  // ── persistence ─────────────────────────────────────────────────────
  key(kind, day) {
    return `${this.prefix}${kind}.${day}`
  }

  loadIndex() {
    if (!this.storage) return
    try {
      const idx = JSON.parse(this.storage.getItem(`${this.prefix}index`) || '{}')
      for (const kind of ['logs', 'tasks', 'wakes']) {
        for (const day of Array.isArray(idx[kind]) ? idx[kind] : []) {
          if (DAY.test(day) && !this.days[kind].has(day)) this.days[kind].set(day, null)     // read when first used
        }
      }
      const notes = JSON.parse(this.storage.getItem(`${this.prefix}notes`) || '[]')
      if (Array.isArray(notes)) this.noteList = notes.filter(n => n && typeof n.name === 'string')
    } catch (e) {
      this.onError(e)
    }
  }

  saveIndex() {
    if (!this.storage) return
    this.write(`${this.prefix}index`, JSON.stringify({ logs: [...this.days.logs.keys()], tasks: [...this.days.tasks.keys()],
      wakes: [...this.days.wakes.keys()] }))
  }

  write(key, value) {
    try {
      this.storage.setItem(key, value)
    } catch (e) {
      this.onError(e)
    }
  }

  /** The records of one day (loaded from storage the first time). */
  records(kind, day) {
    const map = this.days[kind]
    let recs = map.get(day)
    if (recs) return recs
    recs = []
    if (this.storage && map.has(day)) {
      try {
        const raw = this.storage.getItem(this.key(kind, day)) || ''
        for (const line of raw.split('\n')) {
          if (!line) continue
          try {
            const r = JSON.parse(line)
            if (r && typeof r === 'object' && !Array.isArray(r)) recs.push(r)
          } catch { /* a damaged line is skipped */ }
        }
      } catch (e) {
        this.onError(e)
      }
    }
    map.set(day, recs)
    return recs
  }

  append(kind, rec) {
    const day = localDay(this.now())
    const recs = this.records(kind, day)
    // the day's first record lists the day in the index (a day can be read, and so known in
    // memory, before anything is written to it: Live reads today's lines when it starts)
    const isNew = recs.length === 0
    recs.push(rec)
    if (this.storage) {
      this.write(this.key(kind, day), recs.map(r => JSON.stringify(r)).join('\n'))
      if (isNew) this.saveIndex()
    }
  }

  stamp() {
    return timeText(this.now())
  }

  // ── what Live writes ────────────────────────────────────────────────
  /** One heard line with its decision. */
  log(rec) {
    this.append('logs', { type: 'line', time: this.stamp(), ...rec })
  }

  /** Your mark of a decision: label = nandi | not_nandi. */
  label(lineId, label, how = 'page') {
    this.append('logs', { type: 'label', time: this.stamp(), id: lineId, label, how })
  }

  /** One line per task status change (brain mode) or report told (the agent's store.task). */
  task(rec) {
    this.append('tasks', { time: this.stamp(), ...rec })
  }

  /** Live sleeps: a wake, a sleep or a wake's outcome (the agent's store.wake). */
  wake(rec) {
    this.append('wakes', { time: this.stamp(), ...rec })
  }

  // ── what Live reads back ────────────────────────────────────────────
  /** The wake log of one day (YYYY-MM-DD, today by default), oldest first. */
  wakesOn(day = localDay(this.now())) {
    return [...this.records('wakes', day)]
  }

  /** Every task record kept, oldest first. */
  taskRecords() {
    return [...this.days.tasks.keys()].sort().flatMap(day => this.records('tasks', day))
  }

  /** Today's last n heard lines. */
  recent(n = 100) {
    return this.records('logs', localDay(this.now())).filter(r => r.type === 'line').slice(-n)
  }

  /** The day log's records (lines and marks) of the days since `ms` (wall time), oldest first. */
  linesSince(ms) {
    const from = localDay(new Date(ms))
    return [...this.days.logs.keys()].filter(day => day >= from).sort().flatMap(day => this.records('logs', day))
  }

  /** [decided, marked]: line id → who it was judged for, line id → your last mark (today, as Maps). */
  todayMarks() {
    const decided = new Map()
    const marked = new Map()
    for (const rec of this.records('logs', localDay(this.now()))) {
      const id = typeof rec.id === 'string' ? rec.id : rec.id == null ? '' : String(rec.id)
      if (!id) continue
      if (rec.type === 'line') decided.set(id, rec.to == null ? '' : String(rec.to))
      else if (rec.type === 'label') marked.set(id, rec.label == null ? '' : String(rec.label))
    }
    return [decided, marked]
  }

  /**
   * Today's tasks (and older kept days), each at its last recorded state; one that was still
   * open when the page went away is "unknown": it may have run. At most `keep`, oldest first.
   */
  restoredTasks(keep = 50) {
    const tasks = new Map()
    for (const rec of this.taskRecords()) {
      if (rec.type !== 'task' || !rec.id) continue
      tasks.set(String(rec.id), {                            // a task keeps its first place, with its latest state
        id: String(rec.id), text: str(rec.text), words: str(rec.words), status: str(rec.status), step: str(rec.step),
        answer: str(rec.answer), shown: str(rec.shown), error: str(rec.error), told: rec.told === true,
      })
    }
    return [...tasks.values()].map(t => (OPEN.has(t.status)
      ? { ...t, status: 'unknown', error: 'the app stopped while it ran; it may have run' } : t)).slice(-keep)
  }

  /** Deletes day logs, task records and wake logs older than keepDays. Returns how many days went. */
  cleanup(keepDays, today = localDay(this.now())) {
    const cutoff = minusDays(today, keepDays)
    let gone = 0
    for (const kind of ['logs', 'tasks', 'wakes']) {
      for (const day of [...this.days[kind].keys()]) {
        if (day < cutoff) {
          this.days[kind].delete(day)
          if (this.storage) {
            try {
              if (typeof this.storage.removeItem === 'function') this.storage.removeItem(this.key(kind, day))
              else this.storage.setItem(this.key(kind, day), '')
            } catch (e) {
              this.onError(e)
            }
          }
          gone++
        }
      }
    }
    if (gone) this.saveIndex()
    return gone
  }

  // ── notes ───────────────────────────────────────────────────────────
  /** A dictated plan as a Markdown note. Returns { name, title, text, time }. */
  saveNote(title, points, raw) {
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'plan'
    const t = this.now()
    const stamp = `${localDay(t)} ${pad(t.getHours())}:${pad(t.getMinutes())}`
    const name = `${localDay(t)}_${pad(t.getHours())}${pad(t.getMinutes())}_${slug}.md`
    const body = [`# ${title}`, '', `_Dictated to Nandi (Live), ${stamp}_`, '']
    points.forEach((p, i) => body.push(`${i + 1}. ${p}`))
    body.push('', '<details><summary>What was heard</summary>', '')
    for (const r of raw) body.push(`- ${r}`)
    body.push('', '</details>', '')
    const note = { name, title, text: body.join('\n'), time: timeText(t) }
    const i = this.noteList.findIndex(n => n.name === name)      // the same minute and title: replaced, like the file
    if (i >= 0) this.noteList[i] = note
    else this.noteList.push(note)
    if (this.storage) this.write(`${this.prefix}notes`, JSON.stringify(this.noteList))
    return note
  }

  /** Every saved note, oldest first. */
  notes() {
    return [...this.noteList]
  }
}

function str(v) {
  return v == null ? '' : typeof v === 'string' ? v : String(v)
}
