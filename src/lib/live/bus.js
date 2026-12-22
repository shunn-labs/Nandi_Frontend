// ═══════════════════════════════════════════════════════════
//  bus.js  –  what happened, for the screen (Kotlin LiveBus, agent events.py)
//
//  Live emits events; the Live panel listens. An event is one flat object,
//  exactly as the agent's door sent it to the page:
//
//    { kind, seq, ts, ...data }      e.g. { kind: 'line', seq: 7, ts: 1765…, id, text, to, what, … }
//
//  so liveReduce() in ../live.js reads it unchanged. The last `keep` lines,
//  notices, tasks and decisions stay in `history` for a panel opened later;
//  level, meter, partial and state events are not kept.
//
//  Delivery is synchronous and in order: a listener that emits again (or
//  throws) never makes another listener see events out of order.
// ═══════════════════════════════════════════════════════════

import { liveData } from './types.js'

// 'dak' (spec L-016): an offer's outcome is for the page that drives Live now, never replayed to a page opened later
const TRANSIENT = new Set(['level', 'meter', 'partial', 'state', 'answer', 'speed', 'dak'])

export class LiveBus {
  constructor({ keep = 300, wallMs = () => Date.now(), onError = (e) => console.error('[live] bus listener failed:', e) } = {}) {
    this.keep = keep
    this.wallMs = wallMs
    this.onError = onError
    this.seq = 0
    this.past = []
    this.subs = new Set()
    this.outbox = []
    this.delivering = false
  }

  /** Emits one event: `data` is an object of fields (null values are left out). Returns the event. */
  emit(kind, data = {}) {
    const ev = { kind, seq: ++this.seq, ts: this.wallMs() / 1000, ...liveData(data) }
    if (!TRANSIENT.has(kind)) this.keepEvent(ev)
    this.outbox.push(ev)
    if (!this.delivering) {
      this.delivering = true
      try {
        while (this.outbox.length) {
          const e = this.outbox.shift()
          for (const fn of [...this.subs]) {
            try {
              fn(e)
            } catch (err) {
              this.onError(err)
            }
          }
        }
      } finally {
        this.delivering = false
      }
    }
    return ev
  }

  /** Calls fn(event) for every event from now on. Returns the unsubscribe function. */
  subscribe(fn) {
    this.subs.add(fn)
    return () => { this.subs.delete(fn) }
  }

  /** Lines, notices, said, commands, tasks … (not levels, meters, partials or states), oldest first. */
  get history() {
    return [...this.past]
  }

  /** Puts an earlier line back (today's lines from the log after a reload), so it can still be marked. */
  restore(kind, data) {
    this.keepEvent({ kind, seq: ++this.seq, ts: this.wallMs() / 1000, ...liveData(data) })
  }

  keepEvent(ev) {
    this.past.push(ev)
    if (this.past.length > this.keep) this.past.splice(0, this.past.length - this.keep)
  }
}
